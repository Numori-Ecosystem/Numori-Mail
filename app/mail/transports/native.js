/**
 * The mail bridge for the phone apps: the Rust mail core (mail-core/),
 * reached through a Capacitor plugin, presented with the same interface as
 * the desktop's IPC bridge (electron/preload.cjs `electronAPI.mail`), so
 * ipc.js drives both the same way.
 *
 * The core speaks JSON strings: requests in, replies out as
 * `{ ok, value | error }`, events as `{ sessionId, type, … }`. Message bytes
 * cannot travel in JSON, so they go as `{ $bytes: "<base64>" }` both ways;
 * this module converts them.
 */

/** @param {Uint8Array} bytes */
function toBase64(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

/** Uint8Arrays → `{ $bytes }`, anywhere in a value. */
export function encodeBytes(value) {
  if (value instanceof Uint8Array) return { $bytes: toBase64(value) }
  if (Array.isArray(value)) return value.map(encodeBytes)
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encodeBytes(v)]))
  return value
}

/** `{ $bytes }` → Uint8Arrays, anywhere in a value. */
export function decodeBytes(value) {
  if (Array.isArray(value)) return value.map(decodeBytes)
  if (value && typeof value === 'object') {
    if (typeof value.$bytes === 'string' && Object.keys(value).length === 1)
      return fromBase64(value.$bytes)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decodeBytes(v)]))
  }
  return value
}

const parse = (text) => {
  try {
    const reply = decodeBytes(JSON.parse(text))
    // JSON has no undefined: a method that returns nothing replies null.
    if (reply?.ok && reply.value === null) delete reply.value
    return reply
  } catch {
    return {
      ok: false,
      error: { code: 'PROTOCOL_ERROR', message: 'The mail core sent an unreadable reply' },
    }
  }
}

/**
 * @typedef {object} MailCore The core's JSON API (the UniFFI `MailCore`, or the test harness).
 * @property {(config: string) => Promise<string>} open
 * @property {(sessionId: string, method: string, args: string) => Promise<string>} call
 * @property {(sessionId: string, path: string) => Promise<string>} idle
 * @property {(sessionId: string, idleId: string) => Promise<string>} unidle
 * @property {(sessionId: string) => Promise<string>} close
 * @property {(server: string) => Promise<string>} probeCertificate
 * @property {(config: string) => Promise<string>} test
 * @property {(server: string) => Promise<string>} reachable
 * @property {(options: string) => Promise<string>} httpOpen
 * @property {(httpId: string, request: string) => Promise<string>} httpRequest
 * @property {(httpId: string, streamId: string, request: string) => Promise<string>} httpStream
 * @property {(httpId: string, streamId: string) => Promise<string>} httpUnstream
 * @property {(httpId: string) => Promise<string>} httpClose
 * @property {(request: string) => Promise<string>} oauthExchange
 * @property {(config: string, state: string) => Promise<string>} checkInbox
 * @property {(listener: (payload: string) => void) => void} onEvent
 */

/**
 * @param {MailCore} core
 * @returns The bridge interface ipc.js and account setup use.
 */
export function createNativeBridge(core) {
  return {
    open: async (config) => parse(await core.open(JSON.stringify(config))),
    call: async (sessionId, method, args) =>
      parse(await core.call(sessionId, method, JSON.stringify(encodeBytes(args)))),
    idle: async (sessionId, path) => parse(await core.idle(sessionId, path)),
    unidle: async (sessionId, idleId) => parse(await core.unidle(sessionId, idleId)),
    close: async (sessionId) => parse(await core.close(sessionId)),
    probeCertificate: async (server) => parse(await core.probeCertificate(JSON.stringify(server))),
    test: async (config) => parse(await core.test(JSON.stringify(config))),
    reachable: async (server) => parse(await core.reachable(JSON.stringify(server))),
    // HTTPS for JMAP and EWS (coreHttp.js).
    httpOpen: async (options) => parse(await core.httpOpen(JSON.stringify(options))),
    httpRequest: async (httpId, request) =>
      parse(await core.httpRequest(httpId, JSON.stringify(encodeBytes(request)))),
    httpStream: async (httpId, streamId, request) =>
      parse(await core.httpStream(httpId, streamId, JSON.stringify(encodeBytes(request)))),
    httpUnstream: async (httpId, streamId) => parse(await core.httpUnstream(httpId, streamId)),
    httpClose: async (httpId) => parse(await core.httpClose(httpId)),
    // The code from the browser, exchanged for tokens the core keeps.
    oauthExchange: async (request) => parse(await core.oauthExchange(JSON.stringify(request))),
    // The background check for new mail (mail-core/src/check.rs).
    checkInbox: async (config, state) =>
      parse(await core.checkInbox(JSON.stringify(config), JSON.stringify(state))),
    onEvent: (listener) =>
      core.onEvent((payload) => {
        try {
          listener(decodeBytes(JSON.parse(payload)))
        } catch {
          // An unreadable event is dropped; the sync engine's refresh covers it.
        }
      }),
  }
}
