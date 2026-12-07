/**
 * The phone apps' mail platform, presented as the same bridge the desktop's
 * preload gives (electron/preload.cjs `electronAPI.mail`), so ipc.js, the
 * account setup and settings use it unchanged.
 *
 *   IMAP, POP3    the Rust mail core, behind the MailCore plugin (native/)
 *   JMAP, EWS     the shared JavaScript transports, here in the page, with
 *                 the core's HTTPS (coreHttp.js) as the desktop gives them
 *                 its main process's
 *   OAuth         the system browser and the core's token store (phoneOAuth.js)
 *
 * Account discovery runs the shared discover.js with the phone's network:
 * the plugin for DNS, the core for port probes and HTTPS, and Capacitor's
 * native HTTP for the public autoconfig documents (system trust, no cookies).
 */
import { CapacitorHttp, registerPlugin } from '@capacitor/core'
import { createNativeBridge } from './native.js'
import { createCoreHttp } from './coreHttp.js'
import { createJmapTransport } from './jmap.js'
import { createEwsTransport } from './ews/ews.js'
import { autodiscover } from './ews/autodiscover.js'
import { createPhoneOAuth } from './phoneOAuth.js'
import { discover, splitAddress } from '../setup/discover.js'
import { signInTest } from '../setup/signInTest.js'
import { mxHosts, srvRecords } from '../setup/dnsMessage.js'
import { stalwartDevDiscovery } from '../oauth/providers.js'
import { MAIL_ERROR_CODES as E } from '../errors.js'
import { fetchKey, MAX_KEY_SIZE } from '../pgp/wkd.js'
import { bytesToBase64 as toBase64 } from '../mime/build.js'

let registered = null
/** The MailCore plugin, registered once for the app. */
export const mailCorePlugin = () => (registered ??= registerPlugin('MailCore'))

/** The protocols the phone apps can use. */
export const PHONE_PROTOCOLS = ['imap', 'pop3', 'jmap', 'ews']
/** Those the Rust core speaks; JMAP and EWS run here, over its HTTPS. */
export const CORE_PROTOCOLS = ['imap', 'pop3']
/** One HTTPS endpoint for everything: the account field holding it. */
const HTTP_PROTOCOLS = { jmap: 'sessionUrl', ews: 'ewsUrl' }

const FETCH_TIMEOUT = 6_000
const MAX_BODY = 256 * 1024
const FAILED = JSON.stringify({
  ok: false,
  error: { code: E.PROTOCOL_ERROR, message: 'The mail core did not answer' },
})
const HOST = /^[A-Za-z0-9.:[\]-]{1,253}$/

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
    httpOpen: (options) => reply(plugin.httpOpen({ options })),
    httpRequest: (httpId, request) => reply(plugin.httpRequest({ httpId, request })),
    httpStream: (httpId, streamId, request) =>
      reply(plugin.httpStream({ httpId, streamId, request })),
    httpUnstream: (httpId, streamId) => reply(plugin.httpUnstream({ httpId, streamId })),
    httpClose: (httpId) => reply(plugin.httpClose({ httpId })),
    oauthExchange: (request) => reply(plugin.oauthExchange({ request })),
    checkInbox: (config, state) => reply(plugin.checkInbox({ config, state })),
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
 * HTTPS GET of a small binary document (an OpenPGP key) over the platform's
 * native HTTP, as base64; null on any failure or an oversized answer.
 * @param {typeof CapacitorHttp} http
 */
export function phoneFetchBytes(http) {
  return async (url) => {
    if (!String(url).startsWith('https://')) return null
    try {
      const response = await http.get({
        url,
        headers: { accept: 'application/octet-stream, application/pgp-keys;q=0.9, */*;q=0.1' },
        // Native platforms hand array buffers back as base64.
        responseType: 'arraybuffer',
        connectTimeout: FETCH_TIMEOUT,
        readTimeout: FETCH_TIMEOUT,
      })
      if (response.status < 200 || response.status >= 300) return null
      if (response.url && !String(response.url).startsWith('https://')) return null
      const data = response.data
      const bytes =
        typeof data === 'string'
          ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
          : data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : null
      return bytes && bytes.length <= MAX_KEY_SIZE ? bytes : null
    } catch {
      return null
    }
  }
}
/**
 * A JMAP or EWS account's settings as the transports take them, validated as
 * the desktop's main process does (sessions.js httpServer): https only, no
 * credentials in the URL, host and port from it. Null if invalid.
 */
export function httpConfig(config) {
  const field = HTTP_PROTOCOLS[config?.protocol]
  const s = config?.incoming
  if (!field || !s || typeof s[field] !== 'string' || s[field].length > 2048) return null
  let url
  try {
    url = new URL(s[field])
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!HOST.test(host) || String(s.username ?? '').length > 320) return null
  if (s.trustedCertificate != null && String(s.trustedCertificate).length >= 20_000) return null
  return {
    protocol: config.protocol,
    incoming: {
      [field]: url.href,
      host,
      port: Number(url.port || 443),
      security: 'tls',
      username: String(s.username ?? ''),
      trustedCertificate: s.trustedCertificate || undefined,
    },
    outgoing: null,
    // Providers offer OAuth for IMAP only.
    auth: { method: 'password', password: String(config.auth?.password ?? '') },
  }
}

/**
 * @param {object} [options]
 * @param {object} [options.plugin] The MailCore plugin (tests pass a fake).
 * @param {typeof CapacitorHttp} [options.http]
 * @param {string} [options.platform] 'android' | 'ios'
 * @param {() => object} [options.oauthClients] Client IDs baked into the build.
 * @param {() => boolean} [options.devOAuth] Development sign-in asked for.
 */
export function createPhoneMail({
  plugin = mailCorePlugin(),
  http = CapacitorHttp,
  platform = 'android',
  oauthClients = () => ({}),
  devOAuth = () => false,
} = {}) {
  const bridge = createNativeBridge(corePlugin(plugin))
  const oauth = createPhoneOAuth({
    plugin,
    bridge,
    platform,
    clients: oauthClients,
    devRequested: devOAuth,
  })
  const resolve = (name, type) => plugin.resolve({ name, type }).catch(() => null)
  const resolveSrv = async (name) => srvRecords(await resolve(name, 'SRV'))
  const publicHttp = createCoreHttp(bridge)
  const net = {
    fetchText: phoneFetchText(http),
    reachable: async (server) => (await bridge.reachable(server))?.value === true,
    resolveSrv,
    resolveMx: async (domain) => mxHosts(await resolve(domain, 'MX')),
    // An HTTPS endpoint exists (answers with anything but 404).
    exists: async (url) => {
      try {
        const response = await publicHttp.request({ method: 'GET', url })
        return response.status !== 404 && response.status < 500
      } catch {
        return false
      } finally {
        publicHttp.close()
      }
    },
  }
  const fail = (code, message) => ({ ok: false, error: { code, message } })

  /** A JMAP or EWS transport, in the page, over the core's HTTPS. */
  function createHttpTransport(config) {
    const clean = httpConfig(config)
    if (!clean) return null
    const transportHttp = createCoreHttp(bridge, clean.incoming)
    return clean.protocol === 'jmap'
      ? createJmapTransport(clean, { http: transportHttp })
      : createEwsTransport(clean, { http: transportHttp })
  }

  return {
    ...bridge,
    protocols: PHONE_PROTOCOLS,
    createHttpTransport,

    /** IMAP and POP3 sessions in the core; an OAuth account's provider settings added. */
    open: async (config) => bridge.open({ ...config, auth: await oauth.complete(config?.auth) }),

    /** Sign in to both servers and out again, as the desktop's mail:test does. */
    async test(config) {
      if (CORE_PROTOCOLS.includes(config?.protocol)) {
        const reply = await bridge.test({ ...config, auth: await oauth.complete(config.auth) })
        // A refresh token rotated during the test: keep the rest of the sign-in.
        if (reply?.ok && reply.value?.credentials)
          reply.value.credentials = {
            ...config.auth,
            refreshToken: reply.value.credentials.refreshToken,
          }
        return reply
      }
      const transport = createHttpTransport(config)
      if (!transport) return fail(E.PROTOCOL_ERROR, 'Invalid account configuration')
      return { ok: true, value: await signInTest(transport) }
    },

    /** A recipient's OpenPGP key, as the desktop's mail:lookupKey finds it. */
    async lookupKey(request) {
      const email = request?.email
      if (typeof email !== 'string' || email.length > 320 || !splitAddress(email))
        return fail(E.PROTOCOL_ERROR, 'Not an email address')
      const found = await fetchKey(email, {
        fetchBytes: phoneFetchBytes(http),
        keyserver: request.keyserver === true,
      })
      return {
        ok: true,
        value: found ? { source: found.source, data: toBase64(found.data) } : null,
      }
    },
    /** Find an address's servers, as the desktop's mail:discover does. */
    async discover(email) {
      if (typeof email !== 'string' || email.length > 320 || !splitAddress(email))
        return fail(E.PROTOCOL_ERROR, 'Not an email address')
      try {
        if (/@example\.org$/i.test(email) && (await oauth.devEnabled()))
          return { ok: true, value: stalwartDevDiscovery(email.toLowerCase(), oauth.devHost) }
        return { ok: true, value: await discover(email, net) }
      } catch (error) {
        return fail(error?.code ?? E.PROTOCOL_ERROR, String(error?.message ?? ''))
      }
    },

    /** Exchange Autodiscover, as the desktop's mail:autodiscover does. */
    async autodiscover(request) {
      const { email, username, password, trustedCertificate } = request ?? {}
      if (
        typeof email !== 'string' ||
        email.length > 320 ||
        !/^[^@\s]+@[A-Za-z0-9.-]+$/.test(email) ||
        typeof username !== 'string' ||
        username.length > 320 ||
        typeof password !== 'string' ||
        password.length > 1024 ||
        (trustedCertificate != null &&
          (typeof trustedCertificate !== 'string' || trustedCertificate.length > 20_000))
      )
        return fail(E.PROTOCOL_ERROR, 'Invalid request')
      const autodiscoverHttp = createCoreHttp(bridge, { trustedCertificate })
      try {
        return {
          ok: true,
          value: await autodiscover(
            { email, username, password },
            { http: autodiscoverHttp, resolveSrv },
          ),
        }
      } catch (error) {
        return fail(error?.code ?? E.PROTOCOL_ERROR, String(error?.message ?? ''))
      } finally {
        autodiscoverHttp.close()
      }
    },

    /** An account's sign-in as the core needs it (provider settings added). */
    completeAuth: (auth) => oauth.complete(auth),

    /** Which providers this build can sign in with. */
    async oauthProviders() {
      const list = await oauth.providers()
      return { ok: true, value: Object.values(list).map(({ id, name }) => ({ id, name })) }
    },

    oauthSignIn: (request) => oauth.signIn(request),
  }
}
