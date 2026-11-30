/**
 * Transport factory: which MailTransport an account uses, on this platform.
 *
 *   protocol   Electron            Android / iOS         Development
 *   ─────────  ──────────────────  ────────────────────  ───────────
 *   imap       IPC → imapflow      Rust core (plugin)    —
 *   pop3       IPC → POP3 client   Rust core (plugin)    —
 *   jmap       JS over HTTP        JS over HTTP          —
 *   ews        JS over HTTP        JS over HTTP          —
 *   mock       —                   —                     sample servers
 *
 * Platforms add their implementation here as they land. Until then an
 * account whose protocol has no transport on this platform fails with
 * UNSUPPORTED, which the sync engine treats as "needs attention" rather than
 * retrying forever.
 */
import { MailError, MAIL_ERROR_CODES as E } from '../errors.js'
import { createSampleTransport } from './samples.js'
import { createIpcTransport } from './ipc.js'

/** Protocol → async (account) => MailTransport | null. Platforms register here. */
const factories = new Map()

factories.set('mock', createSampleTransport)

// Electron: IMAP and SMTP run in the main process, behind the preload bridge.
const electronMail = typeof window !== 'undefined' ? window.electronAPI?.mail : null
if (electronMail) {
  factories.set('imap', async (account) => createIpcTransport(electronMail, account))
  factories.set('pop3', async (account) => createIpcTransport(electronMail, account))
}

/** The platform's mail bridge, for things beyond transports (certificate probes). */
export const platformMail = () => electronMail ?? null

/**
 * Register a transport factory for a protocol on this platform.
 * @param {string} protocol
 * @param {(account: object) => Promise<import('../transport.js').MailTransport | null>} factory
 */
export function registerTransport(protocol, factory) {
  factories.set(protocol, factory)
}

/**
 * @param {object} account
 * @returns {Promise<import('../transport.js').MailTransport>}
 */
export async function createTransport(account) {
  const factory = factories.get(account.protocol)
  const transport = factory ? await factory(account) : null
  if (!transport) {
    throw new MailError(E.UNSUPPORTED, `No ${account.protocol} transport on this platform`)
  }
  return transport
}
