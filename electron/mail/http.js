/**
 * HTTPS for HTTP-based mail protocols (JMAP), in the main process.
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
 */
import https from 'node:https'
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'
import { toMailError } from './errors.js'
import { tlsOptions } from './tls.js'

const TIMEOUT = 60_000
const MAX_BODY = 150 * 1024 * 1024

/**
 * @param {object} server The account's incoming server (trustedCertificate).
 * @returns {import('../../app/mail/transports/jmap.js').JmapHttp}
 */
export function createHttp(server) {
  function target(url, via) {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:')
      throw new MailError(E.TLS_ERROR, 'Only https:// addresses are used')
    const [host, port] = via ? splitHostPort(via) : [parsed.hostname, Number(parsed.port || 443)]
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
        ...tlsOptions({ host: parsed.hostname, trustedCertificate: server.trustedCertificate }),
      },
    }
  }

  return {
    request({ method, url, headers = {}, body, via }) {
      return new Promise((resolve, reject) => {
        let req
        try {
          const { parsed, options } = target(url, via)
          req = https.request(
            { ...options, method, headers: { ...headers, Host: parsed.host }, timeout: TIMEOUT },
            (res) => {
              const chunks = []
              let size = 0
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

    stream({ url, headers = {}, onData, onEnd, via }) {
      let ended = false
      const end = (error) => {
        if (ended) return
        ended = true
        onEnd(error)
      }
      let req
      try {
        const { parsed, options } = target(url, via)
        req = https.request(
          { ...options, method: 'GET', headers: { ...headers, Host: parsed.host } },
          (res) => {
            if (res.statusCode !== 200) {
              res.resume()
              end(new MailError(E.SERVER_ERROR, `Event stream refused (${res.statusCode})`))
              return
            }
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
      req.end()
      return () => {
        ended = true
        req.destroy()
      }
    },
  }
}

function splitHostPort(value) {
  const m = String(value).match(/^\[?([^\]]+?)\]?:(\d+)$/)
  if (!m) return [value, 443]
  return [m[1], Number(m[2])]
}
