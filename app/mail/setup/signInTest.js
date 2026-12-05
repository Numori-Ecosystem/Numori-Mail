/**
 * Sign in to an account's servers and out again, before it is saved. Each
 * side is reported on its own, so the user knows which one to fix. Used by
 * the desktop's main process (electron/mail/setup.js) and, for the
 * protocols that run in the page, by the phones (transports/capacitor.js).
 */
import { MailError, MAIL_ERROR_CODES as E } from '../errors.js'

const TEST_TIMEOUT = 25_000

const withTimeout = (promise, ms, what) => {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new MailError(E.TIMEOUT, `${what} took too long`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

/**
 * @param {import('../transport.js').MailTransport & { verifyOutgoing: () => Promise<void> }} transport
 * @param {(error: unknown) => MailError} [toMailError]
 * @returns {Promise<{ incoming: { ok: boolean, error?: object }, outgoing: { ok: boolean, error?: object } }>}
 */
export async function signInTest(transport, toMailError = (e) => e) {
  const serialise = (error) => {
    const e = error instanceof MailError ? error : toMailError(error)
    return { code: e?.code ?? E.PROTOCOL_ERROR, message: e?.message ?? String(error) }
  }
  const result = { incoming: { ok: false }, outgoing: { ok: false } }
  try {
    await withTimeout(transport.connect(), TEST_TIMEOUT, 'Signing in')
    result.incoming = { ok: true }
  } catch (error) {
    result.incoming = { ok: false, error: serialise(error) }
  }
  try {
    await withTimeout(transport.verifyOutgoing(), TEST_TIMEOUT, 'Signing in to the outgoing server')
    result.outgoing = { ok: true }
  } catch (error) {
    result.outgoing = { ok: false, error: serialise(error) }
  }
  await transport.close().catch(() => {})
  return result
}
