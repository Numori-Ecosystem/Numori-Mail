/**
 * MailTransport over the Electron IPC bridge (renderer side).
 *
 * The real transport (imapflow, nodemailer) runs in the main process; this
 * forwards each contract method to it through `window.electronAPI.mail`
 * (electron/preload.cjs) and turns `{ ok, value | error }` replies back into
 * values and MailErrors. Push events and connection drops come back on one
 * event channel and are routed to the right session here.
 */
import { MailError, MAIL_ERROR_CODES as E } from '../errors.js'

/** Bridge → { sessions: Map<sessionId, handlers> }, so one listener serves all sessions. */
const routes = new WeakMap()

function routerFor(bridge) {
  if (!routes.has(bridge)) {
    const sessions = new Map()
    bridge.onEvent((payload) => {
      const handlers = sessions.get(payload?.sessionId)
      if (!handlers) return
      if (payload.type === 'idle') handlers.idle(payload.idleId, payload.event)
      else if (payload.type === 'close') handlers.close(payload.error)
      else if (payload.type === 'credentials') handlers.credentials?.(payload.auth)
    })
    routes.set(bridge, sessions)
  }
  return routes.get(bridge)
}

const unwrap = (reply) => {
  if (reply?.ok) return reply.value
  const error = reply?.error ?? { code: E.PROTOCOL_ERROR, message: 'No reply' }
  throw new MailError(error.code, error.message, error.details)
}

/** The fields of an account the main process needs, as a plain object. */
function configOf(account) {
  const server = (s) =>
    s && {
      host: s.host,
      port: Number(s.port),
      security: s.security,
      username: s.username,
      trustedCertificate: s.trustedCertificate || undefined,
      // JMAP
      ...(s.sessionUrl ? { sessionUrl: s.sessionUrl } : {}),
      // EWS
      ...(s.ewsUrl ? { ewsUrl: s.ewsUrl } : {}),
    }
  return {
    protocol: account.protocol,
    incoming: server(account.incoming),
    outgoing: server(account.outgoing),
    auth:
      account.auth?.method === 'oauth2'
        ? {
            method: 'oauth2',
            provider: account.auth.provider,
            refreshToken: account.auth.refreshToken,
            ...(account.auth.clientId ? { clientId: account.auth.clientId } : {}),
          }
        : { method: 'password', password: account.auth?.password ?? '' },
  }
}

/**
 * @param {{ open: Function, call: Function, idle: Function, unidle: Function, close: Function, onEvent: Function }} bridge
 * @param {object} account
 * @param {object} [options]
 * @param {(auth: object) => void} [options.onCredentials] The provider rotated the
 *   account's refresh token: store the new one.
 * @returns {import('../transport.js').MailTransport}
 */
export function createIpcTransport(bridge, account, { onCredentials } = {}) {
  const sessions = routerFor(bridge)
  let sessionId = null
  const idleHandlers = new Map()
  const closeHandlers = new Set()

  const capabilities = {
    folders: true,
    idle: true,
    orderedUids: true,
    condstore: false,
    move: false,
    search: true,
    append: true,
    send: true,
    manageFolders: true,
  }

  const call = async (method, ...args) => {
    if (!sessionId) throw new MailError(E.CONNECTION_LOST, 'Not connected')
    return unwrap(await bridge.call(sessionId, method, args))
  }

  const transport = {
    capabilities,

    async connect() {
      if (!sessionId) {
        sessionId = unwrap(await bridge.open(configOf(account)))
        sessions.set(sessionId, {
          idle: (idleId, event) => idleHandlers.get(idleId)?.(event),
          close: (error) => {
            const mailError = new MailError(
              error?.code ?? E.CONNECTION_LOST,
              error?.message,
              error?.details,
            )
            for (const cb of [...closeHandlers]) cb(mailError)
          },
          credentials: (auth) => onCredentials?.(auth),
        })
      }
      const { capabilities: remote } = await call('connect')
      Object.assign(capabilities, remote)
    },

    async close() {
      const id = sessionId
      sessionId = null
      idleHandlers.clear()
      if (!id) return
      sessions.delete(id)
      await bridge.close(id).catch(() => {})
    },

    onClose(callback) {
      closeHandlers.add(callback)
      return () => closeHandlers.delete(callback)
    },

    listFolders: () => call('listFolders'),
    status: (path) => call('status', path),
    fetchEnvelopes: (path, query = {}) => call('fetchEnvelopes', path, query),
    fetchFlags: (path, query = {}) => call('fetchFlags', path, query),
    fetchRaw: (path, uid) => call('fetchRaw', path, uid),
    setFlags: (path, uids, change) => call('setFlags', path, uids, change),
    move: (path, uids, destination) => call('move', path, uids, destination),
    copy: (path, uids, destination) => call('copy', path, uids, destination),
    remove: (path, uids) => call('remove', path, uids),
    append: (path, raw, options = {}) => call('append', path, raw, options),
    search: (path, query = {}) => call('search', path, query),
    send: (raw, envelope) => call('send', raw, envelope),
    createFolder: (path) => call('createFolder', path),
    renameFolder: (path, newPath) => call('renameFolder', path, newPath),
    deleteFolder: (path) => call('deleteFolder', path),

    async idle(path, onEvent) {
      if (!sessionId) throw new MailError(E.CONNECTION_LOST, 'Not connected')
      const id = sessionId
      const idleId = unwrap(await bridge.idle(id, path))
      idleHandlers.set(idleId, onEvent)
      return async () => {
        idleHandlers.delete(idleId)
        if (sessionId === id) unwrap(await bridge.unidle(id, idleId))
      }
    },
  }
  return transport
}
