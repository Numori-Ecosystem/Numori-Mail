/**
 * HTTPS for HTTP-based mail protocols (JMAP, EWS), in the main process.
 *
 * Node's `https` rather than `fetch`, so the same TLS rules as IMAP and SMTP
 * apply (tls.js): certificates always verified, or one certificate pinned for
 * the account. Only https:// URLs are followed.
 *
 * A request may name `via`, an address to connect to instead of the URL's
 * host (like curl's `--resolve`): a self-hosted server reached by its LAN
 * address may hand out URLs with a public name that does not resolve here.
 * The Host header, SNI and the certificate check keep using the URL's name,
 * so nothing about the server's identity is relaxed.
 *
 * A request may also name a `channel`: all requests on one channel share a
 * single kept-alive connection, one at a time. NTLM signs in a connection
 * rather than a request, so EWS keeps its requests on a channel; a
 * long-lived push stream gets a channel of its own.
 *
 * Each response carries `tlsServerEndPoint`, the RFC 5929 hash of the
 * server's certificate, which NTLM uses to bind its sign-in to this TLS
 * connection (Exchange's Extended Protection).
 */
import https from 'node:https'
import { createHash, X509Certificate } from 'node:crypto'
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'
import { toMailError } from './errors.js'
import { tlsOptions } from './tls.js'

const TIMEOUT = 60_000
const MAX_BODY = 150 * 1024 * 1024

/**
 * RFC 5929 tls-server-end-point: the certificate hashed with its signature's
 * hash algorithm, SHA-256 when that is MD5 or SHA-1.
 */
export function tlsServerEndPoint(raw) {
  if (!raw?.length) return undefined
  let algorithm = 'sha256'
  try {
    const signature = String(new X509Certificate(raw).signatureAlgorithm ?? '').toLowerCase()
    if (signature.includes('384')) algorithm = 'sha384'
    else if (signature.includes('512')) algorithm = 'sha512'
  } catch {
    // Older Node has no signatureAlgorithm: look for the OIDs of the
    // SHA-384 and SHA-512 signature algorithms (RSA and ECDSA) instead.
    const hex = raw.toString('hex')
    if (/2a864886f70d01010c|2a8648ce3d040303/.test(hex)) algorithm = 'sha384'
    else if (/2a864886f70d01010d|2a8648ce3d040304/.test(hex)) algorithm = 'sha512'
  }
  return new Uint8Array(createHash(algorithm).update(raw).digest())
}

/**
 * @param {object} server The account's incoming server (trustedCertificate).
 * @returns {import('../../app/mail/transports/jmap.js').JmapHttp}
 */
export function createHttp(server) {
  /** channel → agent with one kept-alive socket */
  const agents = new Map()
  // No TLS session resumption on a channel: a resumed session has no peer
  // certificate to read, and NTLM's channel binding needs it, so a channel
  // that reconnected would sign in unbound and Exchange would refuse it.
  //
  // A pinned certificate's checkServerIdentity goes on the channel's agent:
  // given per request, Node 26 keeps those requests off each other's sockets,
  // and every request on the channel would sign in again.
  const agentFor = (channel, checkServerIdentity) => {
    if (!channel) return undefined
    if (!agents.has(channel))
      agents.set(
        channel,
        new https.Agent({
          keepAlive: true,
          maxSockets: 1,
          maxFreeSockets: 1,
          maxCachedSessions: 0,
          ...(checkServerIdentity && { checkServerIdentity }),
        }),
      )
    return agents.get(channel)
  }

  function target(url, via, channel) {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:')
      throw new MailError(E.TLS_ERROR, 'Only https:// addresses are used')
    const [host, port] = via ? splitHostPort(via) : [parsed.hostname, Number(parsed.port || 443)]
    const { checkServerIdentity, ...tls } = tlsOptions({
      host: parsed.hostname,
      trustedCertificate: server.trustedCertificate,
    })
    const agent = agentFor(channel, checkServerIdentity)
    return {
      parsed,
      options: {
        host,
        port,
        path: `${parsed.pathname}${parsed.search}`,
        servername:
          /^[\d.]+$/.test(parsed.hostname) || parsed.hostname.includes(':')
            ? undefined
            : parsed.hostname,
        agent,
        ...tls,
        ...(!agent && checkServerIdentity && { checkServerIdentity }),
      },
    }
  }

  const peerHash = (res) => {
    try {
      return tlsServerEndPoint(res.socket?.getPeerCertificate?.(false)?.raw)
    } catch {
      return undefined
    }
  }

  return {
    request({ method, url, headers = {}, body, via, channel }) {
      return new Promise((resolve, reject) => {
        let req
        try {
          const { parsed, options } = target(url, via, channel)
          req = https.request(
            { ...options, method, headers: { ...headers, Host: parsed.host }, timeout: TIMEOUT },
            (res) => {
              const chunks = []
              let size = 0
              const endPoint = peerHash(res)
              res.on('data', (chunk) => {
                size += chunk.length
                if (size > MAX_BODY) {
                  req.destroy(new MailError(E.PROTOCOL_ERROR, 'Response too large'))
                  return
                }
                chunks.push(chunk)
              })
              res.on('end', () =>
                resolve({
                  status: res.statusCode,
                  headers: res.headers,
                  body: new Uint8Array(Buffer.concat(chunks)),
                  tlsServerEndPoint: endPoint,
                }),
              )
              res.on('error', (error) => reject(toMailError(error)))
            },
          )
        } catch (error) {
          reject(error instanceof MailError ? error : toMailError(error))
          return
        }
        req.on('timeout', () => req.destroy(new MailError(E.TIMEOUT, 'The server took too long')))
        req.on('error', (error) => reject(error instanceof MailError ? error : toMailError(error)))
        if (body !== undefined) req.write(typeof body === 'string' ? body : Buffer.from(body))
        req.end()
      })
    },

    /**
     * A long-lived response read as it arrives (server-sent events, EWS
     * streaming notifications). `onOpen()` when the server accepts it;
     * `onEnd(error)` gets a MailError with `details.status` when the server
     * refused it.
     */
    stream({ method = 'GET', url, headers = {}, body, onData, onEnd, onOpen, via, channel }) {
      let ended = false
      const end = (error) => {
        if (ended) return
        ended = true
        onEnd(error)
      }
      let req
      try {
        const { parsed, options } = target(url, via, channel)
        req = https.request(
          { ...options, method, headers: { ...headers, Host: parsed.host } },
          (res) => {
            if (res.statusCode !== 200) {
              res.resume()
              end(
                new MailError(
                  res.statusCode === 401 ? E.AUTH_FAILED : E.SERVER_ERROR,
                  `Stream refused (${res.statusCode})`,
                  { status: res.statusCode },
                ),
              )
              return
            }
            onOpen?.()
            res.setEncoding('utf8')
            res.on('data', onData)
            res.on('end', () => end())
            res.on('error', (error) => end(error))
          },
        )
      } catch (error) {
        queueMicrotask(() => end(error))
        return () => {}
      }
      req.on('error', (error) => end(error))
      if (body !== undefined) req.write(typeof body === 'string' ? body : Buffer.from(body))
      req.end()
      return () => {
        ended = true
        req.destroy()
      }
    },

    /** Close the kept-alive connections. */
    close() {
      for (const agent of agents.values()) agent.destroy()
      agents.clear()
    },
  }
}

function splitHostPort(value) {
  const m = String(value).match(/^\[?([^\]]+?)\]?:(\d+)$/)
  if (!m) return [value, 443]
  return [m[1], Number(m[2])]
}
