/**
 * Typed mail errors.
 *
 * Every transport — imapflow in Electron, the Rust core on mobile, the JMAP
 * and EWS clients, the mock — throws MailError with one of these codes, so the
 * UI and the sync engine can decide what to do without parsing messages that
 * differ by server, library and language.
 *
 * `retryable` says whether trying again later may succeed (a dropped
 * connection) or not (a wrong password).
 */

export const MAIL_ERROR_CODES = {
  /** Credentials rejected. Ask the user; do not retry. */
  AUTH_FAILED: 'AUTH_FAILED',
  /** An OAuth token expired and could not be refreshed. Ask to sign in again. */
  AUTH_EXPIRED: 'AUTH_EXPIRED',
  /** Certificate invalid, expired, wrong host, or the handshake failed. */
  TLS_ERROR: 'TLS_ERROR',
  /** Could not reach the server: DNS, refused, unreachable. */
  CONNECT_FAILED: 'CONNECT_FAILED',
  /** No network on this device. */
  OFFLINE: 'OFFLINE',
  /** The connection dropped or timed out mid-operation. */
  CONNECTION_LOST: 'CONNECTION_LOST',
  TIMEOUT: 'TIMEOUT',
  /** The folder does not exist (deleted elsewhere, or a typo). */
  FOLDER_NOT_FOUND: 'FOLDER_NOT_FOUND',
  /** The message is gone (expunged elsewhere). */
  MESSAGE_NOT_FOUND: 'MESSAGE_NOT_FOUND',
  /** The server lacks something this operation needs. */
  UNSUPPORTED: 'UNSUPPORTED',
  /** Over quota: the server refused to store or send. */
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  /** SMTP refused one or more recipients, or the whole message. */
  SEND_REJECTED: 'SEND_REJECTED',
  /** The server said no for a reason we do not classify further. */
  SERVER_ERROR: 'SERVER_ERROR',
  /** Our own bug, or a response we could not understand. */
  PROTOCOL_ERROR: 'PROTOCOL_ERROR',
  /** The user stopped a sign-in (closed the browser page, or declined). */
  CANCELLED: 'CANCELLED',
}

const RETRYABLE = new Set([
  MAIL_ERROR_CODES.CONNECT_FAILED,
  MAIL_ERROR_CODES.OFFLINE,
  MAIL_ERROR_CODES.CONNECTION_LOST,
  MAIL_ERROR_CODES.TIMEOUT,
  MAIL_ERROR_CODES.SERVER_ERROR,
])

export class MailError extends Error {
  /**
   * @param {string} code One of MAIL_ERROR_CODES.
   * @param {string} [message] Technical detail for logs. Not shown to users,
   *   who see a translated message chosen by `code`.
   * @param {object} [details] Extra context, e.g. `{ rejected: [...] }`.
   */
  constructor(code, message = code, details = {}) {
    super(message)
    this.name = 'MailError'
    this.code = MAIL_ERROR_CODES[code] ? code : MAIL_ERROR_CODES.PROTOCOL_ERROR
    this.details = details
  }

  get retryable() {
    return RETRYABLE.has(this.code)
  }
}

/**
 * Wrap anything thrown into a MailError, keeping MailErrors as they are.
 *
 * Native bridges reject with `{ code, message }` objects; those keep their
 * code when it is one of ours.
 *
 * @param {unknown} error
 * @returns {MailError}
 */
export function toMailError(error) {
  if (error instanceof MailError) return error
  const code =
    error && typeof error === 'object' && MAIL_ERROR_CODES[error.code] ? error.code : null
  const message = error instanceof Error ? error.message : String(error?.message ?? error)
  return new MailError(code ?? MAIL_ERROR_CODES.PROTOCOL_ERROR, message, error?.details ?? {})
}
