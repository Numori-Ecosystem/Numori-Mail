/**
 * Read a server's TLS certificate without trusting it, so the user can decide
 * whether to.
 *
 * When a connection fails with TLS_ERROR (typically a self-hosted server with
 * a self-signed certificate), the app shows what the server presented — who it
 * says it is, who issued it, when it expires, its SHA-256 fingerprint — and
 * lets the user trust that one certificate for that account. This probe is
 * the only place the app ever completes a handshake without verification, and
 * it sends nothing over the connection before closing it.
 */
import net from 'node:net'
import tls from 'node:tls'
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'
import { toMailError } from './errors.js'

const toPem = (raw) =>
  `-----BEGIN CERTIFICATE-----\n${raw.toString('base64').replace(/.{1,64}/g, '$&\n')}-----END CERTIFICATE-----\n`

/** Read lines from a plain socket until `done(line)` says the reply is complete. */
function readReply(socket, done, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(
      () => finish(new MailError(E.TIMEOUT, 'No reply before STARTTLS')),
      timeoutMs,
    )
    const onData = (chunk) => {
      buffer += chunk.toString('latin1')
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, '')
        buffer = buffer.slice(index + 1)
        const verdict = done(line)
        if (verdict === true) return finish(null)
        if (verdict instanceof Error) return finish(verdict)
      }
      if (buffer.length > 16_384) finish(new MailError(E.PROTOCOL_ERROR, 'Reply too long'))
    }
    const onError = (error) => finish(toMailError(error))
    function finish(error) {
      clearTimeout(timer)
      socket.off('data', onData)
      socket.off('error', onError)
      if (error) reject(error)
      else resolve()
    }
    socket.on('data', onData)
    socket.once('error', onError)
  })
}

const refused = (what) => new MailError(E.PROTOCOL_ERROR, `The server did not offer ${what}`)

/**
 * Bring a plain connection to the point where TLS starts: the IMAP
 * `STARTTLS` command, POP3's `STLS`, or SMTP's `EHLO` then `STARTTLS`.
 * Nothing else is sent.
 */
async function startTls(socket, kind) {
  if (kind === 'pop3') {
    await readReply(socket, (l) =>
      /^\+OK/.test(l) ? true : /^-ERR/.test(l) ? refused('POP3') : false,
    )
    socket.write('STLS\r\n')
    await readReply(socket, (l) =>
      /^\+OK/.test(l) ? true : /^-ERR/.test(l) ? refused('STLS') : false,
    )
    return
  }
  if (kind === 'imap') {
    await readReply(socket, (l) =>
      /^\* (OK|PREAUTH)/i.test(l) ? true : /^\* BYE/i.test(l) ? refused('IMAP') : false,
    )
    socket.write('a1 STARTTLS\r\n')
    await readReply(socket, (l) =>
      /^a1 OK/i.test(l) ? true : /^a1 (NO|BAD)/i.test(l) ? refused('STARTTLS') : false,
    )
    return
  }
  await readReply(socket, (l) =>
    /^220 /.test(l) ? true : /^[45]\d\d /.test(l) ? refused('SMTP') : false,
  )
  socket.write('EHLO numori.invalid\r\n')
  await readReply(socket, (l) =>
    /^250 /.test(l) ? true : /^[45]\d\d /.test(l) ? refused('EHLO') : false,
  )
  socket.write('STARTTLS\r\n')
  await readReply(socket, (l) =>
    /^220 /.test(l) ? true : /^[45]\d\d /.test(l) ? refused('STARTTLS') : false,
  )
}

const servernameFor = (host) => (/^[\d.]+$/.test(host) || host.includes(':') ? undefined : host)

/**
 * @param {{ host: string, port: number, starttls?: 'imap' | 'pop3' | 'smtp' }} server
 *   An implicit-TLS endpoint, or a plain one that upgrades with STARTTLS.
 * @returns {Promise<{ pem: string, fingerprint: string, subject: string, issuer: string, validFrom: string, validTo: string, altNames: string, trusted: boolean, problem: string | null }>}
 */
export async function probeCertificate({ host, port, starttls }) {
  let plain = null
  if (starttls) {
    plain = await new Promise((resolve, reject) => {
      const s = net.connect({ host, port, timeout: 10_000 })
      s.once('connect', () => resolve(s))
      s.once('timeout', () => {
        s.destroy()
        reject(new MailError(E.TIMEOUT, 'No connection'))
      })
      s.once('error', (error) => reject(toMailError(error)))
    })
    try {
      await startTls(plain, starttls)
    } catch (error) {
      plain.destroy()
      throw error
    }
  }
  return handshake({ host, port, socket: plain })
}

function handshake({ host, port, socket: plain }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      // `host` with the socket too, so the name check runs for `trusted`.
      ...(plain ? { socket: plain, host } : { host, port }),
      servername: servernameFor(host),
      rejectUnauthorized: false,
      timeout: 10_000,
    })
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate(false)
      const trusted = socket.authorized
      const problem = trusted ? null : String(socket.authorizationError ?? 'UNKNOWN')
      socket.destroy()
      if (!cert?.raw) {
        reject(new MailError(E.TLS_ERROR, 'The server presented no certificate'))
        return
      }
      resolve({
        pem: toPem(cert.raw),
        fingerprint: cert.fingerprint256,
        subject: cert.subject?.CN ?? '',
        issuer: cert.issuer?.CN ?? cert.issuer?.O ?? '',
        validFrom: cert.valid_from,
        validTo: cert.valid_to,
        altNames: cert.subjectaltname ?? '',
        trusted,
        problem,
      })
    })
    socket.once('timeout', () => {
      socket.destroy()
      reject(new MailError(E.TIMEOUT, 'No TLS handshake'))
    })
    socket.once('error', (error) => reject(toMailError(error)))
  })
}
