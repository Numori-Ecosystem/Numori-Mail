/**
 * Transport factory: which MailTransport an account uses, on this platform.
 *
 *   protocol   Electron            Android / iOS         Development
 *   ─────────  ──────────────────  ────────────────────  ───────────
 *   imap       IPC → imapflow      Rust core (plugin)    —
 *   pop3       IPC → POP3 client   Rust core (plugin)    —
 *   jmap       IPC → jmap.js       next                  —
 *   ews        IPC → ews/ews.js    next                  —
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
import { storeCredentials } from '../credentials.js'
import { Capacitor } from '@capacitor/core'
import { createPhoneMail, PHONE_PROTOCOLS } from './capacitor.js'

/** Protocol → async (account) => MailTransport | null. Platforms register here. */
const factories = new Map()

factories.set('mock', createSampleTransport)

// Electron: every protocol runs in the main process, behind the preload
// bridge. JMAP and EWS are the shared JavaScript there too, because only the
// main process can reach another server (the page's CSP allows the app alone).
const electronMail = typeof window !== 'undefined' ? window.electronAPI?.mail : null
if (electronMail) {
  for (const protocol of ['imap', 'pop3', 'jmap', 'ews'])
    factories.set(protocol, async (account) =>
      createIpcTransport(electronMail, account, {
        onCredentials: (auth) => storeCredentials(account.id, auth),
      }),
    )
}

// Android and iOS: IMAP and POP3 in the Rust mail core, behind the MailCore
// plugin. Signing in with a provider needs the phones' own OAuth flow, which
// is not there yet, so those accounts say so instead of failing to sign in.
const phoneMail = !electronMail && Capacitor.isNativePlatform() ? createPhoneMail() : null
if (phoneMail) {
  for (const protocol of PHONE_PROTOCOLS)
    factories.set(protocol, async (account) => {
      if (account.auth?.method === 'oauth2')
        throw new MailError(E.UNSUPPORTED, 'Signing in with the provider is not on phones yet')
      return createIpcTransport(phoneMail, account)
    })
}

/** The platform's mail bridge, for things beyond transports (certificate probes). */
export const platformMail = () => electronMail ?? phoneMail ?? null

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
