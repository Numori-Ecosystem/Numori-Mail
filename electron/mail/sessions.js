/**
 * Mail sessions in the Electron main process, driven from the renderer over IPC.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * TRUST BOUNDARY
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The renderer shows untrusted content — HTML mail — so it gets no sockets and
 * no Node. It can only ask this module to run one of the MailTransport methods
 * below, on a session it opened itself. Everything arriving here is
 * validated: method names against an allowlist, every argument by shape, and
 * the account configuration field by field. A session belongs to the
 * webContents that opened it; another window cannot use it, and closing the
 * window closes its sessions.
 *
 * Credentials arrive with `open` and stay in memory in this process; nothing
 * here writes them to disk.
 *
 * Results return as `{ ok: true, value }` or `{ ok: false, error: { code,
 * message, details } }` rather than as thrown errors, because Electron flattens
 * a thrown error into a message string and the MailError code would be lost.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { randomUUID } from 'node:crypto'
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'
import { toMailError } from './errors.js'

/** Transport methods the renderer may call, with an argument validator each. */
const isPath = (v) => typeof v === 'string' && v.length > 0 && v.length <= 1024
const isUid = (v) =>
  (typeof v === 'number' && Number.isInteger(v) && v >= 0) ||
  (typeof v === 'string' && v.length <= 1024)
const isUids = (v) => Array.isArray(v) && v.length <= 100_000 && v.every(isUid)
const isBytes = (v) => v instanceof Uint8Array && v.byteLength <= 150 * 1024 * 1024
const isFlags = (v) =>
  Array.isArray(v) && v.length <= 64 && v.every((f) => typeof f === 'string' && f.length <= 128)
const isPlain = (v) => v === undefined || (v !== null && typeof v === 'object' && !Array.isArray(v))
const isAddressList = (v) =>
  Array.isArray(v) && v.length <= 1000 && v.every((a) => typeof a === 'string' && a.length <= 320)

// A null prototype, and an own-property check where it is used: a name such as
// "constructor" or "__proto__" must not reach Object.prototype.
const METHODS = Object.assign(Object.create(null), {
  connect: () => true,
  listFolders: () => true,
  status: ([path]) => isPath(path),
  fetchEnvelopes: ([path, query]) =>
    isPath(path) &&
    isPlain(query) &&
    (query?.uids === undefined || isUids(query.uids)) &&
    (query?.last === undefined || Number.isInteger(query.last)) &&
    (query?.skip === undefined || Number.isInteger(query.skip)) &&
    (query?.after === undefined || isUid(query.after)),
  fetchFlags: ([path, query]) =>
    isPath(path) && isPlain(query) && (query?.uids === undefined || isUids(query.uids)),
  fetchRaw: ([path, uid]) => isPath(path) && isUid(uid),
  setFlags: ([path, uids, change]) =>
    isPath(path) &&
    isUids(uids) &&
    isPlain(change) &&
    (change.add === undefined || isFlags(change.add)) &&
    (change.remove === undefined || isFlags(change.remove)),
  move: ([path, uids, destination]) => isPath(path) && isUids(uids) && isPath(destination),
  copy: ([path, uids, destination]) => isPath(path) && isUids(uids) && isPath(destination),
  remove: ([path, uids]) => isPath(path) && isUids(uids),
  append: ([path, raw, options]) =>
    isPath(path) &&
    isBytes(raw) &&
    isPlain(options) &&
    (options?.flags === undefined || isFlags(options.flags)),
  search: ([path, query]) => isPath(path) && isPlain(query),
  send: ([raw, envelope]) =>
    isBytes(raw) &&
    isPlain(envelope) &&
    typeof envelope.from === 'string' &&
    isAddressList(envelope.to),
  createFolder: ([path]) => isPath(path),
  renameFolder: ([path, newPath]) => isPath(path) && isPath(newPath),
  deleteFolder: ([path]) => isPath(path),
})

const SECURITY = new Set(['tls', 'starttls', 'none'])
const HOST = /^[A-Za-z0-9.:[\]-]{1,253}$/
const isCertificate = (v) =>
  v === undefined || v === null || (typeof v === 'string' && v.length < 20_000)

function validServer(s) {
  return (
    s &&
    typeof s.host === 'string' &&
    HOST.test(s.host) &&
    Number.isInteger(s.port) &&
    s.port > 0 &&
    s.port < 65536 &&
    SECURITY.has(s.security) &&
    typeof s.username === 'string' &&
    s.username.length <= 320 &&
    isCertificate(s.trustedCertificate)
  )
}

/**
 * An HTTP-based server (JMAP session URL, EWS URL): https only, no
 * credentials in the URL. The host and port the certificate probe and the
 * account list show are taken from it.
 */
function httpServer(s, field) {
  if (!s || typeof s[field] !== 'string' || s[field].length > 2048) return null
  let url
  try {
    url = new URL(s[field])
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!HOST.test(host)) return null
  if (typeof s.username !== 'string' || s.username.length > 320) return null
  if (!isCertificate(s.trustedCertificate)) return null
  return {
    [field]: url.href,
    host,
    port: Number(url.port || 443),
    security: 'tls',
    username: s.username,
    trustedCertificate: s.trustedCertificate || undefined,
  }
}

/** Protocols with one HTTPS endpoint for everything, sending included. */
const HTTP_PROTOCOLS = { jmap: 'sessionUrl', ews: 'ewsUrl' }

/** Only the fields a transport needs survive into the main process. */
export function sanitiseConfig(config) {
  if (!config || typeof config !== 'object') return null
  const { protocol, incoming, outgoing, auth } = config
  if (typeof protocol !== 'string') return null
  if (!auth || (auth.method !== 'password' && auth.method !== 'oauth2')) return null
  // OAuth: the provider and the refresh token; access tokens are made here
  // (oauth/tokens.js). IMAP and SMTP only, which is where providers offer it.
  if (
    auth.method === 'oauth2' &&
    (protocol !== 'imap' ||
      typeof auth.provider !== 'string' ||
      !/^[a-z]{2,20}$/.test(auth.provider) ||
      typeof auth.refreshToken !== 'string' ||
      !auth.refreshToken ||
      auth.refreshToken.length > 8192 ||
      (auth.clientId !== undefined &&
        (typeof auth.clientId !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(auth.clientId))))
  )
    return null
  // The client the refresh token was issued to: another platform's, for an
  // account signed in there and synced here.
  const cleanAuth =
    auth.method === 'oauth2'
      ? {
          method: 'oauth2',
          provider: auth.provider,
          refreshToken: auth.refreshToken,
          ...(auth.clientId ? { clientId: auth.clientId } : {}),
        }
      : { method: 'password', password: String(auth.password ?? '') }
  if (Object.hasOwn(HTTP_PROTOCOLS, protocol)) {
    const server = httpServer(incoming, HTTP_PROTOCOLS[protocol])
    return server ? { protocol, incoming: server, outgoing: null, auth: cleanAuth } : null
  }
  if (!validServer(incoming)) return null
  if (outgoing && !validServer(outgoing)) return null
  const pick = (s) =>
    s && {
      host: s.host,
      port: s.port,
      security: s.security,
      username: s.username,
      trustedCertificate: s.trustedCertificate || undefined,
    }
  return { protocol, incoming: pick(incoming), outgoing: pick(outgoing), auth: cleanAuth }
}

/**
 * The config a transport gets: for OAuth, `auth.token()` in place of the
 * refresh token, giving a valid access token (renewed on request).
 *
 * @param {object} config From sanitiseConfig.
 * @param {ReturnType<import('./oauth/tokens.js').createTokenStore> | undefined} tokens
 * @param {(refreshToken: string) => void} [onRotate]
 */
export function withTokens(config, tokens, onRotate) {
  if (config.auth.method !== 'oauth2') return config
  if (!tokens) throw new MailError(E.UNSUPPORTED, 'Sign-in with a provider is not available')
  const { provider, refreshToken, clientId } = config.auth
  return {
    ...config,
    auth: {
      method: 'oauth2',
      provider,
      token: ({ renew = false } = {}) =>
        tokens.accessToken(provider, refreshToken, { onRotate, renew, clientId }),
    },
  }
}

const serialise = (error) => {
  const e = error instanceof MailError ? error : toMailError(error)
  return { code: e.code, message: e.message, details: e.details ?? {} }
}

/**
 * @param {object} options
 * @param {Record<string, (config: object) => import('../../app/mail/transport.js').MailTransport>} options.factories
 *   Protocol → transport factory.
 * @param {(ownerId: number | string, payload: object) => void} options.emit
 *   Deliver an event to the renderer that owns a session.
 * @param {ReturnType<import('./oauth/tokens.js').createTokenStore>} [options.tokens]
 *   Access tokens for OAuth accounts.
 */
export function createMailSessions({ factories, emit, tokens }) {
  /** id → { owner, transport, idles: Map<idleId, stop>, unsubscribe } */
  const sessions = new Map()

  const own = (owner, id) => {
    const session = sessions.get(id)
    if (!session || session.owner !== owner)
      throw new MailError(E.PROTOCOL_ERROR, 'Unknown session')
    return session
  }

  const guard = async (fn) => {
    try {
      return { ok: true, value: await fn() }
    } catch (error) {
      return { ok: false, error: serialise(error) }
    }
  }

  return {
    open(owner, rawConfig) {
      return guard(async () => {
        const config = sanitiseConfig(rawConfig)
        if (!config) throw new MailError(E.PROTOCOL_ERROR, 'Invalid account configuration')
        const factory = Object.hasOwn(factories, config.protocol)
          ? factories[config.protocol]
          : null
        if (!factory) throw new MailError(E.UNSUPPORTED, `No ${config.protocol} support`)
        const id = randomUUID()
        // A rotated refresh token goes back to the app, which stores it.
        const transport = factory(
          withTokens(config, tokens, (refreshToken) =>
            emit(owner, {
              sessionId: id,
              type: 'credentials',
              auth: { ...config.auth, refreshToken },
            }),
          ),
        )
        const unsubscribe = transport.onClose((error) =>
          emit(owner, { sessionId: id, type: 'close', error: serialise(error) }),
        )
        sessions.set(id, { owner, transport, idles: new Map(), unsubscribe })
        return id
      })
    },

    call(owner, id, method, args) {
      return guard(async () => {
        const session = own(owner, id)
        const validate =
          typeof method === 'string' && Object.hasOwn(METHODS, method) ? METHODS[method] : null
        if (!validate || !Array.isArray(args) || !validate(args)) {
          throw new MailError(E.PROTOCOL_ERROR, `Refused ${String(method).slice(0, 40)}`)
        }
        const value = await session.transport[method](...args)
        if (method === 'connect') return { capabilities: { ...session.transport.capabilities } }
        return value
      })
    },

    idle(owner, id, path) {
      return guard(async () => {
        const session = own(owner, id)
        if (!isPath(path)) throw new MailError(E.PROTOCOL_ERROR, 'Invalid path')
        const idleId = randomUUID()
        const stop = await session.transport.idle(path, (event) =>
          emit(owner, { sessionId: id, type: 'idle', idleId, event }),
        )
        session.idles.set(idleId, stop)
        return idleId
      })
    },

    unidle(owner, id, idleId) {
      return guard(async () => {
        const session = own(owner, id)
        const stop = session.idles.get(idleId)
        session.idles.delete(idleId)
        await stop?.()
      })
    },

    close(owner, id) {
      return guard(async () => {
        const session = sessions.get(id)
        if (!session || session.owner !== owner) return
        sessions.delete(id)
        session.unsubscribe()
        await session.transport.close()
      })
    },

    /** Close every session a renderer owns (its window closed or reloaded). */
    async closeOwner(owner) {
      for (const [id, session] of [...sessions]) {
        if (session.owner !== owner) continue
        sessions.delete(id)
        session.unsubscribe()
        await session.transport.close().catch(() => {})
      }
    },

    get size() {
      return sessions.size
    },
  }
}
