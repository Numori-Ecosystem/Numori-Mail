/**
 * Sending over SMTP (nodemailer), shared by the IMAP and POP3 transports.
 *
 * One pooled connection, opened on first use and closed after a minute
 * without sends, so a burst of messages shares it. Certificates are verified
 * as everywhere else (tls.js), including a pinned one.
 */
import nodemailer from 'nodemailer'
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'
import { toMailError } from './errors.js'
import { tlsOptions } from './tls.js'

const IDLE_CLOSE = 60_000

/**
 * @param {object} outgoing Server config (host, port, security, username, trustedCertificate).
 * @param {{ method: 'password', password: string } | { method: 'oauth2', token: (options?: { renew?: boolean }) => Promise<string> }} auth
 *   For OAuth, nodemailer asks for a token through its provisioning callback
 *   whenever it signs in, and again (renew) when the server refused one.
 */
export function createSmtpSender(outgoing, auth) {
  let smtp = null
  let timer = null

  function get() {
    if (!outgoing) throw new MailError(E.UNSUPPORTED, 'No outgoing server')
    clearTimeout(timer)
    timer = setTimeout(close, IDLE_CLOSE)
    if (!smtp) {
      smtp = nodemailer.createTransport({
        host: outgoing.host,
        port: outgoing.port,
        secure: outgoing.security === 'tls',
        requireTLS: outgoing.security === 'starttls',
        ignoreTLS: outgoing.security === 'none',
        auth:
          auth.method === 'oauth2'
            ? { type: 'OAuth2', user: outgoing.username }
            : { user: outgoing.username, pass: auth.password },
        tls: tlsOptions(outgoing),
        pool: true,
        maxConnections: 1,
        connectionTimeout: 30_000,
        greetingTimeout: 16_000,
        socketTimeout: 60_000,
        logger: false,
      })
      if (auth.method === 'oauth2') {
        smtp.set('oauth2_provision_cb', (_user, renew, callback) => {
          auth.token({ renew: !!renew }).then(
            (token) => callback(null, token),
            (error) => callback(error),
          )
        })
      }
    }
    return smtp
  }

  function close() {
    clearTimeout(timer)
    smtp?.close()
    smtp = null
  }

  return {
    /** Send raw bytes to the envelope recipients (Bcc included, never in the header). */
    async send(raw, envelope) {
      if (!envelope.to?.length)
        throw new MailError(E.SEND_REJECTED, 'No recipients', { rejected: [] })
      try {
        const info = await get().sendMail({ envelope, raw: Buffer.from(raw) })
        const accepted = (info.accepted ?? []).map(String)
        const rejected = (info.rejected ?? []).map(String)
        if (accepted.length === 0)
          throw new MailError(E.SEND_REJECTED, 'All recipients rejected', { rejected })
        return { accepted, rejected, response: info.response }
      } catch (error) {
        throw toMailError(error, 'smtp')
      }
    },

    /** Check the server accepts the credentials, sending nothing. */
    async verify() {
      try {
        await get().verify()
      } catch (error) {
        throw toMailError(error, 'smtp')
      }
    },

    close,
  }
}
