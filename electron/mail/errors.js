/**
 * Map Node, TLS, imapflow and nodemailer errors onto MailError codes.
 *
 * Every library reports failure differently: Node sets `code` (ECONNREFUSED,
 * CERT_HAS_EXPIRED), imapflow sets `authenticationFailed`, `serverResponseCode`
 * and its own `code`s, nodemailer sets `code` (EAUTH, EENVELOPE) and
 * `responseCode`. This turns all of them into one vocabulary before anything
 * crosses to the renderer.
 */
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'

const NETWORK = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'EADDRNOTAVAIL',
])
const DROPPED = new Set([
  'ECONNRESET',
  'EPIPE',
  'NoConnection',
  'EConnectionClosed',
  'StateLogout',
  'ClosedAfterConnectText',
  'ClosedAfterConnectTLS',
])
const TIMEOUTS = new Set([
  'ETIMEDOUT',
  'ETIMEOUT',
  'CONNECT_TIMEOUT',
  'GREETING_TIMEOUT',
  'UPGRADE_TIMEOUT',
  'ESOCKET_TIMEOUT',
])

const isTlsCode = (code) =>
  typeof code === 'string' &&
  (code.startsWith('ERR_TLS') ||
    code.startsWith('ERR_SSL') ||
    code.startsWith('CERT_') ||
    code.includes('SELF_SIGNED') ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
    code === 'STARTTLS_INJECTION' ||
    code === 'HOSTNAME_MISMATCH')

/**
 * @param {unknown} error
 * @param {'imap' | 'smtp' | 'pop3'} [protocol]
 * @returns {MailError}
 */
export function toMailError(error, protocol = 'imap') {
  if (error instanceof MailError) return error
  const err = /** @type {any} */ (error) ?? {}
  const code = err.code
  const message = err.message || String(error)
  const details = {}
  if (err.cert?.fingerprint256) details.fingerprint = err.cert.fingerprint256

  if (
    err.authenticationFailed ||
    code === 'EAUTH' ||
    err.serverResponseCode === 'AUTHENTICATIONFAILED'
  ) {
    return new MailError(E.AUTH_FAILED, message)
  }
  if (
    isTlsCode(code) ||
    isTlsCode(err.reason) ||
    err.tlsFailed ||
    /certificate|tls|ssl/i.test(err.reason ?? '') ||
    // nodemailer wraps certificate failures as socket errors.
    ((code === 'ESOCKET' || code === 'ECONNECTION') && /certificate|self[- ]signed/i.test(message))
  ) {
    return new MailError(E.TLS_ERROR, message, details)
  }
  if (NETWORK.has(code)) return new MailError(E.CONNECT_FAILED, message)
  if (DROPPED.has(code)) return new MailError(E.CONNECTION_LOST, message)
  if (TIMEOUTS.has(code)) return new MailError(E.TIMEOUT, message)

  const response = String(err.serverResponseCode ?? '').toUpperCase()
  if (
    code === 'NotFound' ||
    err.mailboxMissing ||
    response === 'NONEXISTENT' ||
    response === 'TRYCREATE'
  ) {
    return new MailError(E.FOLDER_NOT_FOUND, message)
  }
  if (response === 'OVERQUOTA' || err.responseCode === 552)
    return new MailError(E.QUOTA_EXCEEDED, message)

  if (protocol === 'smtp') {
    if (code === 'EENVELOPE' || (err.responseCode >= 500 && err.responseCode < 600)) {
      return new MailError(E.SEND_REJECTED, message, { rejected: err.rejected ?? [] })
    }
    if (code === 'ECONNECTION' || code === 'ESOCKET')
      return new MailError(E.CONNECT_FAILED, message)
  }

  if (err.responseStatus === 'NO' || err.responseStatus === 'BAD' || err.responseCode) {
    return new MailError(E.SERVER_ERROR, message)
  }
  return new MailError(E.PROTOCOL_ERROR, message)
}
