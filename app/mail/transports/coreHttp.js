/**
 * HTTPS for the JMAP and EWS transports on the phones: the Rust mail core's
 * (mail-core/src/http.rs), with the interface electron/mail/http.js gives
 * them on the desktop: `request`, `stream` and `close`, with `via`,
 * `channel` and `tlsServerEndPoint` meaning the same.
 *
 * The page cannot reach mail servers itself (its CSP allows the app alone,
 * and mail servers send no CORS headers); the core connects, verifies or
 * pins the certificate, and keeps a channel on one connection for NTLM.
 */
import { MailError, MAIL_ERROR_CODES as E } from '../errors.js'

/** Bridge → (httpId → streamId → handlers), so one event listener serves all. */
const routes = new WeakMap()

function routerFor(bridge) {
  if (!routes.has(bridge)) {
    const clients = new Map()
    bridge.onEvent((payload) => {
      if (!['http', 'httpStart', 'httpEnd'].includes(payload?.type)) return
      const stream = clients.get(payload.httpId)?.get(payload.streamId)
      if (!stream) return
      if (payload.type === 'http') stream.data(payload.data)
      else if (payload.type === 'httpStart') stream.open()
      else stream.end(payload.error)
    })
    routes.set(bridge, clients)
  }
  return routes.get(bridge)
}

const unwrap = (reply) => {
  if (reply?.ok) return reply.value
  const error = reply?.error ?? { code: E.PROTOCOL_ERROR, message: 'No reply' }
  return Promise.reject(new MailError(error.code, error.message, error.details))
}

const streamId = () =>
  globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`

/** A request as the core takes it: only what it needs, bytes as bytes. */
const plain = ({ method = 'GET', url, headers = {}, body, via, channel }) => ({
  method,
  url,
  headers,
  ...(body !== undefined ? { body } : {}),
  ...(via ? { via } : {}),
  ...(channel ? { channel } : {}),
})

/**
 * @param {object} bridge createNativeBridge(…), with the http* methods.
 * @param {{ trustedCertificate?: string }} server
 * @returns {import('./jmap.js').JmapHttp}
 */
export function createCoreHttp(bridge, server = {}) {
  const clients = routerFor(bridge)
  // The core's client, opened on first use and again after close(), as the
  // desktop's makes new connections after close.
  let opening = null
  let streams = new Map()

  const client = () => {
    opening ??= bridge
      .httpOpen({ trustedCertificate: server.trustedCertificate || undefined })
      .then(unwrap)
      .then((id) => {
        clients.set(id, streams)
        return id
      })
    // A failed open (a malformed pinned certificate) is tried again next time.
    opening.catch(() => (opening = null))
    return opening
  }

  return {
    async request(request) {
      const id = await client()
      const response = await unwrap(await bridge.httpRequest(id, plain(request)))
      return {
        status: response.status,
        headers: response.headers ?? {},
        body: response.body ?? new Uint8Array(),
        tlsServerEndPoint: response.tlsServerEndPoint,
      }
    },

    stream({ onData, onEnd, onOpen, ...request }) {
      const sid = streamId()
      const decoder = new TextDecoder()
      let ended = false
      let started = null
      const end = (error) => {
        if (ended) return
        ended = true
        streams.delete(sid)
        onEnd(error)
      }
      streams.set(sid, {
        open: () => {
          if (!ended) onOpen?.()
        },
        data: (bytes) => {
          if (!ended) onData(decoder.decode(bytes, { stream: true }))
        },
        end: (error) => {
          const tail = decoder.decode()
          if (tail && !ended) onData(tail)
          end(error ? new MailError(error.code, error.message, error.details) : undefined)
        },
      })
      started = client()
        .then(async (id) => {
          const reply = await bridge.httpStream(id, sid, plain({ method: 'GET', ...request }))
          if (!reply?.ok) await unwrap(reply)
          return id
        })
        .catch((error) => {
          end(error instanceof MailError ? error : new MailError(E.PROTOCOL_ERROR, error?.message))
          return null
        })
      return () => {
        if (ended) return
        ended = true
        streams.delete(sid)
        started.then((id) => id && bridge.httpUnstream(id, sid)).catch(() => {})
      }
    },

    close() {
      const pending = opening
      opening = null
      streams = new Map()
      pending
        ?.then((id) => {
          clients.delete(id)
          return bridge.httpClose(id)
        })
        .catch(() => {})
    },
  }
}
