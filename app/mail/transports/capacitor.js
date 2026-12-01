/**
 * The phone apps' mail platform: the Rust mail core in the MailCore
 * Capacitor plugin (native/), presented as the same bridge the desktop's
 * preload gives (electron/preload.cjs `electronAPI.mail`), so ipc.js, the
 * account setup and settings use it unchanged.
 *
 * Account discovery runs the shared discover.js with the phone's own
 * network: the plugin for DNS and port probes, Capacitor's native HTTP for
 * the public autoconfig documents (system trust, no cookies).
 *
 * IMAP and POP3 only, for now: JMAP and Exchange (HTTP with pinned
 * certificates and NTLM) and signing in with a provider come next.
 */
import { CapacitorHttp, registerPlugin } from '@capacitor/core'
import { createNativeBridge } from './native.js'
import { discover, splitAddress } from '../setup/discover.js'
import { mxHosts, srvRecords } from '../setup/dnsMessage.js'
import { MAIL_ERROR_CODES as E } from '../errors.js'

/** The protocols the phone apps can use. */
export const PHONE_PROTOCOLS = ['imap', 'pop3']

const FETCH_TIMEOUT = 6_000
const MAX_BODY = 256 * 1024
const FAILED = JSON.stringify({
  ok: false,
  error: { code: E.PROTOCOL_ERROR, message: 'The mail core did not answer' },
})

/**
 * The plugin as the core's JSON API (native.js `MailCore`).
 * @param {object} plugin The registered MailCore plugin.
 * @returns {import('./native.js').MailCore}
 */
export function corePlugin(plugin) {
  const reply = (promise) => promise.then((r) => r?.reply ?? FAILED).catch(() => FAILED)
  return {
    open: (config) => reply(plugin.open({ config })),
    call: (sessionId, method, args) => reply(plugin.call({ sessionId, method, args })),
    idle: (sessionId, path) => reply(plugin.idle({ sessionId, path })),
    unidle: (sessionId, idleId) => reply(plugin.unidle({ sessionId, idleId })),
    close: (sessionId) => reply(plugin.close({ sessionId })),
    probeCertificate: (server) => reply(plugin.probeCertificate({ server })),
    test: (config) => reply(plugin.test({ config })),
    reachable: (server) => reply(plugin.reachable({ server })),
    onEvent: (listener) => {
      plugin.addListener('event', (event) => listener(event?.payload))
    },
  }
}

/**
 * HTTPS GET of a small public document over the platform's native HTTP:
 * null on any failure, a redirect away from https, or an oversized answer.
 * @param {typeof CapacitorHttp} http
 */
export function phoneFetchText(http) {
  return async (url) => {
    if (!String(url).startsWith('https://')) return null
    try {
      const response = await http.get({
        url,
        headers: { accept: 'application/xml, text/xml;q=0.9, */*;q=0.1' },
        responseType: 'text',
        connectTimeout: FETCH_TIMEOUT,
        readTimeout: FETCH_TIMEOUT,
      })
      if (response.status < 200 || response.status >= 300) return null
      if (response.url && !String(response.url).startsWith('https://')) return null
      const text = typeof response.data === 'string' ? response.data : null
      return text && text.length <= MAX_BODY ? text : null
    } catch {
      return null
    }
  }
}

/**
 * @param {object} [options]
 * @param {object} [options.plugin] The MailCore plugin (tests pass a fake).
 * @param {typeof CapacitorHttp} [options.http]
 */
export function createPhoneMail({
  plugin = registerPlugin('MailCore'),
  http = CapacitorHttp,
} = {}) {
  const bridge = createNativeBridge(corePlugin(plugin))
  const resolve = (name, type) => plugin.resolve({ name, type }).catch(() => null)
  const net = {
    fetchText: phoneFetchText(http),
    reachable: async (server) => (await bridge.reachable(server))?.value === true,
    resolveSrv: async (name) => srvRecords(await resolve(name, 'SRV')),
    resolveMx: async (domain) => mxHosts(await resolve(domain, 'MX')),
  }
  const unsupported = (what) => ({ ok: false, error: { code: E.UNSUPPORTED, message: what } })

  return {
    ...bridge,
    protocols: PHONE_PROTOCOLS,

    /** Sign in to both servers and out again (IMAP and POP3 here). */
    test: (config) =>
      PHONE_PROTOCOLS.includes(config?.protocol)
        ? bridge.test(config)
        : Promise.resolve(unsupported(`${config?.protocol} is not on phones yet`)),

    /** Find an address's servers, as the desktop's mail:discover does. */
    async discover(email) {
      if (typeof email !== 'string' || email.length > 320 || !splitAddress(email))
        return { ok: false, error: { code: E.PROTOCOL_ERROR, message: 'Not an email address' } }
      try {
        return { ok: true, value: await discover(email, net) }
      } catch (error) {
        return {
          ok: false,
          error: { code: error?.code ?? E.PROTOCOL_ERROR, message: String(error?.message ?? '') },
        }
      }
    },
  }
}
