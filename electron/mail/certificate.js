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
import tls from 'node:tls'
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'
import { toMailError } from './errors.js'

const toPem = (raw) =>
  `-----BEGIN CERTIFICATE-----\n${raw.toString('base64').replace(/.{1,64}/g, '$&\n')}-----END CERTIFICATE-----\n`

/**
 * @param {{ host: string, port: number }} server Implicit-TLS endpoint.
 * @returns {Promise<{ pem: string, fingerprint: string, subject: string, issuer: string, validFrom: string, validTo: string, altNames: string, trusted: boolean, problem: string | null }>}
 */
export function probeCertificate({ host, port }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port,
      servername: /^[\d.]+$/.test(host) || host.includes(':') ? undefined : host,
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
