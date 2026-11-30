/**
 * An in-memory mail server and a MailTransport that talks to it.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT IT IS FOR
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * • The contract test suite runs against it, which keeps the suite itself
 *   honest: if a contract test cannot pass on the simplest possible server,
 *   the test is wrong, not the transports.
 * • Development: the sample mailboxes are mock accounts, so the sync engine,
 *   IDLE and every action run for real against a server that needs no setup.
 *
 * It models the IMAP semantics the rest of the app depends on — per-folder
 * UIDVALIDITY and ascending UIDs, \Seen-style flags, a global mod-sequence for
 * CONDSTORE, push events to every connected session — and nothing else. Two
 * transports on one server behave like two clients on one account, which is
 * how the tests check that changes made "elsewhere" arrive.
 *
 * Several mock servers can exist at once (one per sample account). A server
 * can be snapshotted to a structured-cloneable object and restored, so the
 * development mailboxes survive a reload.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import PostalMime from 'postal-mime'
import { MailError, MAIL_ERROR_CODES as E } from '../errors.js'
import { envelopeFromRaw } from '../mime/envelope.js'
import { flagsFromList } from '../transport.js'

const encoder = new TextEncoder()
const toBytes = (raw) => (typeof raw === 'string' ? encoder.encode(raw) : new Uint8Array(raw))

// ── Server ───────────────────────────────────────────────────────────────

/**
 * @param {object} [options]
 * @param {Record<string, string>} [options.users] username → password.
 * @param {Array<{ path: string, specialUse?: string[] }>} [options.folders]
 * @param {string} [options.delimiter]
 */
export function createMockServer({
  users = { user: 'password' },
  folders = [
    { path: 'INBOX', specialUse: [] },
    { path: 'Drafts', specialUse: ['\\Drafts'] },
    { path: 'Sent', specialUse: ['\\Sent'] },
    { path: 'Archive', specialUse: ['\\Archive'] },
    { path: 'Junk', specialUse: ['\\Junk'] },
    { path: 'Trash', specialUse: ['\\Trash'] },
  ],
  delimiter = '/',
} = {}) {
  const state = {
    users: { ...users },
    delimiter,
    modseq: 1,
    nextValidity: 1000,
    folders: new Map(),
    sent: [],
    offline: false,
  }
  const sessions = new Set()

  const makeFolder = (path, specialUse = []) => {
    state.folders.set(path, {
      path,
      specialUse,
      uidValidity: state.nextValidity++,
      uidNext: 1,
      messages: new Map(),
    })
  }
  for (const f of folders) makeFolder(f.path, f.specialUse)

  const folder = (path) => {
    const f = state.folders.get(path)
    if (!f) throw new MailError(E.FOLDER_NOT_FOUND, `No folder ${path}`)
    return f
  }

  /** Tell every session listening on `path` (except `origin`) what changed. */
  const emit = (path, event, origin = null) => {
    for (const session of sessions) {
      if (session !== origin) session.notify(path, event)
    }
  }

  const server = {
    state,
    get delimiter() {
      return state.delimiter
    },

    /** @internal Sessions register so they receive push events. */
    _attach(session) {
      sessions.add(session)
    },
    _detach(session) {
      sessions.delete(session)
    },
    _folder: folder,
    _emit: emit,
    _bumpModseq: () => ++state.modseq,
    _makeFolder: makeFolder,

    /**
     * Deliver a message as if it arrived from outside (another client, or the
     * network). Returns its UID.
     *
     * @param {string} path
     * @param {Uint8Array | string} raw
     * @param {object} [options]
     * @param {string[]} [options.flags]
     * @param {number} [options.date] Internal date.
     */
    deliver(path, raw, { flags = [], date = Date.now() } = {}, origin = null) {
      const f = folder(path)
      const uid = f.uidNext++
      f.messages.set(uid, {
        raw: toBytes(raw),
        flags: new Set(flags),
        internalDate: date,
        modseq: ++state.modseq,
      })
      emit(path, { type: 'exists', path, uids: [uid] }, origin)
      return uid
    },

    /** Simulate the server resetting a folder: new UIDVALIDITY, UIDs renumbered. */
    resetUidValidity(path) {
      const f = folder(path)
      const messages = [...f.messages.values()]
      f.messages = new Map()
      f.uidValidity = state.nextValidity++
      f.uidNext = 1
      for (const m of messages) f.messages.set(f.uidNext++, m)
    },

    /** Drop every connection, as a network blip would. */
    disconnectAll() {
      for (const session of [...sessions]) session.drop()
    },

    /** Refuse connections until set back to false. */
    set offline(value) {
      state.offline = !!value
      if (value) server.disconnectAll()
    },
    get offline() {
      return state.offline
    },

    /** Messages accepted for sending, newest last. */
    get sent() {
      return state.sent
    },

    /** A structured-cloneable copy of the whole server. */
    snapshot() {
      return {
        users: state.users,
        delimiter: state.delimiter,
        modseq: state.modseq,
        nextValidity: state.nextValidity,
        folders: [...state.folders.values()].map((f) => ({
          path: f.path,
          specialUse: f.specialUse,
          uidValidity: f.uidValidity,
          uidNext: f.uidNext,
          messages: [...f.messages].map(([uid, m]) => ({
            uid,
            raw: m.raw,
            flags: [...m.flags],
            internalDate: m.internalDate,
            modseq: m.modseq,
          })),
        })),
      }
    },
  }
  return server
}

/**
 * Rebuild a server from `snapshot()`.
 * @param {object} snapshot
 */
export function restoreMockServer(snapshot) {
  const server = createMockServer({
    users: snapshot.users,
    folders: [],
    delimiter: snapshot.delimiter,
  })
  server.state.modseq = snapshot.modseq
  server.state.nextValidity = snapshot.nextValidity
  for (const f of snapshot.folders) {
    server.state.folders.set(f.path, {
      path: f.path,
      specialUse: f.specialUse,
      uidValidity: f.uidValidity,
      uidNext: f.uidNext,
      messages: new Map(
        f.messages.map((m) => [
          m.uid,
          {
            raw: toBytes(m.raw),
            flags: new Set(m.flags),
            internalDate: m.internalDate,
            modseq: m.modseq,
          },
        ]),
      ),
    })
  }
  return server
}

// ── Transport ────────────────────────────────────────────────────────────

/**
 * A MailTransport session on a mock server.
 *
 * @param {ReturnType<typeof createMockServer>} server
 * @param {object} credentials
 * @param {string} credentials.username
 * @param {string} credentials.password
 * @param {object} [options]
 * @param {number} [options.latency] Milliseconds added to every call, to make
 *   loading states visible in development.
 * @returns {import('../transport.js').MailTransport}
 */
export function createMockTransport(server, { username, password }, { latency = 0 } = {}) {
  let connected = false
  /** path → Set of callbacks */
  const listeners = new Map()
  const parsed = new Map()
  const closeHandlers = new Set()

  const session = {
    notify(path, event) {
      // Folder-list changes concern every listener, whichever folder it watches.
      const targets =
        event.type === 'folders'
          ? [...listeners.values()].flatMap((set) => [...set])
          : (listeners.get(path) ?? [])
      for (const cb of targets) cb(event)
    },
    /** The server ended the session. */
    drop() {
      const wasConnected = connected
      connected = false
      listeners.clear()
      server._detach(session)
      if (wasConnected) {
        const error = new MailError(E.CONNECTION_LOST, 'Connection closed by server')
        for (const cb of [...closeHandlers]) cb(error)
      }
    },
  }

  const wait = () => (latency ? new Promise((r) => setTimeout(r, latency)) : Promise.resolve())

  const ready = async () => {
    await wait()
    if (!connected) throw new MailError(E.CONNECTION_LOST, 'Not connected')
  }

  const uidsIn = (f, uids) => uids.map(Number).filter((uid) => f.messages.has(uid))

  const envelopeOf = async (f, uid) => {
    const m = f.messages.get(uid)
    const key = `${f.path}:${f.uidValidity}:${uid}`
    if (!parsed.has(key)) {
      parsed.set(key, await envelopeFromRaw(m.raw, { uid, internalDate: m.internalDate }))
    }
    return { ...parsed.get(key), flags: flagsFromList(m.flags), modseq: String(m.modseq) }
  }

  const transport = {
    capabilities: {
      folders: true,
      idle: true,
      orderedUids: true,
      condstore: true,
      move: true,
      search: true,
      append: true,
      send: true,
      manageFolders: true,
    },

    async connect() {
      await wait()
      if (connected) return
      if (server.offline) throw new MailError(E.CONNECT_FAILED, 'Server unreachable')
      if (server.state.users[username] === undefined || server.state.users[username] !== password) {
        throw new MailError(E.AUTH_FAILED, 'Invalid credentials')
      }
      connected = true
      server._attach(session)
    },

    async close() {
      // A deliberate close is not a drop: no onClose callbacks.
      connected = false
      listeners.clear()
      server._detach(session)
    },

    onClose(callback) {
      closeHandlers.add(callback)
      return () => closeHandlers.delete(callback)
    },

    async listFolders() {
      await ready()
      const d = server.delimiter
      return [...server.state.folders.values()].map((f) => ({
        path: f.path,
        name: d ? f.path.split(d).pop() : f.path,
        delimiter: d,
        specialUse: f.specialUse,
        selectable: true,
      }))
    },

    async status(path) {
      await ready()
      const f = server._folder(path)
      let unseen = 0
      let highest = 0
      for (const m of f.messages.values()) {
        if (!m.flags.has('\\Seen')) unseen++
        highest = Math.max(highest, m.modseq)
      }
      return {
        uidValidity: f.uidValidity,
        uidNext: f.uidNext,
        messages: f.messages.size,
        unseen,
        highestModseq: String(highest),
      }
    },

    async fetchEnvelopes(path, query = {}) {
      await ready()
      const f = server._folder(path)
      let uids = [...f.messages.keys()].sort((a, b) => a - b)
      if (query.uids) uids = uidsIn(f, query.uids)
      else if (query.after !== undefined) uids = uids.filter((uid) => uid > Number(query.after))
      else if (query.last !== undefined) {
        const end = uids.length - (query.skip ?? 0)
        uids = end > 0 ? uids.slice(Math.max(0, end - query.last), end) : []
      }
      return Promise.all(uids.map((uid) => envelopeOf(f, uid)))
    },

    async fetchFlags(path, { uids, changedSince } = {}) {
      await ready()
      const f = server._folder(path)
      let list = uids ? uidsIn(f, uids) : [...f.messages.keys()]
      if (changedSince !== undefined && changedSince !== null) {
        list = list.filter((uid) => f.messages.get(uid).modseq > Number(changedSince))
      }
      return list.map((uid) => {
        const m = f.messages.get(uid)
        return { uid, flags: flagsFromList(m.flags), modseq: String(m.modseq) }
      })
    },

    async fetchRaw(path, uid) {
      await ready()
      const m = server._folder(path).messages.get(Number(uid))
      if (!m) throw new MailError(E.MESSAGE_NOT_FOUND, `No message ${uid} in ${path}`)
      return new Uint8Array(m.raw)
    },

    async setFlags(path, uids, { add = [], remove = [] } = {}) {
      await ready()
      const f = server._folder(path)
      const changed = []
      for (const uid of uidsIn(f, uids)) {
        const m = f.messages.get(uid)
        const before = m.flags.size + [...m.flags].join()
        for (const flag of add) m.flags.add(flag)
        for (const flag of remove) m.flags.delete(flag)
        if (m.flags.size + [...m.flags].join() !== before) {
          m.modseq = server._bumpModseq()
          changed.push(uid)
        }
      }
      if (changed.length) server._emit(path, { type: 'flags', path, uids: changed }, session)
    },

    async copy(path, uids, destination) {
      await ready()
      const f = server._folder(path)
      server._folder(destination)
      for (const uid of uidsIn(f, uids)) {
        const m = f.messages.get(uid)
        server.deliver(destination, m.raw, { flags: [...m.flags], date: m.internalDate }, session)
      }
    },

    async move(path, uids, destination) {
      await ready()
      const f = server._folder(path)
      const present = uidsIn(f, uids)
      await transport.copy(path, present, destination)
      for (const uid of present) f.messages.delete(uid)
      if (present.length) server._emit(path, { type: 'expunge', path, uids: present }, session)
    },

    async remove(path, uids) {
      await ready()
      const f = server._folder(path)
      const present = uidsIn(f, uids)
      for (const uid of present) f.messages.delete(uid)
      if (present.length) server._emit(path, { type: 'expunge', path, uids: present }, session)
    },

    async append(path, raw, { flags = [], date = Date.now() } = {}) {
      await ready()
      const uid = server.deliver(path, raw, { flags, date }, session)
      return { uid }
    },

    async search(path, query = {}) {
      await ready()
      const f = server._folder(path)
      const matches = []
      for (const [uid, m] of f.messages) {
        if (query.unseen && m.flags.has('\\Seen')) continue
        if (query.flagged && !m.flags.has('\\Flagged')) continue
        const env = await envelopeOf(f, uid)
        if (query.since !== undefined && env.date < query.since) continue
        if (query.before !== undefined && env.date >= query.before) continue
        const has = (haystack, needle) => haystack.toLowerCase().includes(needle.toLowerCase())
        const addresses = (list) => list.map((a) => `${a.name} ${a.address}`).join(' ')
        if (query.from && !has(addresses([env.from].filter(Boolean)), query.from)) continue
        if (query.to && !has(addresses([...env.to, ...env.cc]), query.to)) continue
        if (query.subject && !has(env.subject, query.subject)) continue
        if (query.text) {
          const mail = await PostalMime.parse(m.raw)
          const all = [
            env.subject,
            addresses([env.from, ...env.to].filter(Boolean)),
            mail.text ?? '',
            mail.html ?? '',
          ].join(' ')
          if (!has(all, query.text)) continue
        }
        matches.push(uid)
      }
      return matches.sort((a, b) => a - b)
    },

    async idle(path, onEvent) {
      await ready()
      server._folder(path)
      if (!listeners.has(path)) listeners.set(path, new Set())
      listeners.get(path).add(onEvent)
      return async () => {
        listeners.get(path)?.delete(onEvent)
      }
    },

    async send(raw, { from, to }) {
      await ready()
      if (!to?.length) throw new MailError(E.SEND_REJECTED, 'No recipients', { rejected: [] })
      const rejected = to.filter((address) => !/^[^@\s]+@[^@\s]+$/.test(address))
      const accepted = to.filter((address) => !rejected.includes(address))
      if (accepted.length === 0) {
        throw new MailError(E.SEND_REJECTED, 'All recipients rejected', { rejected })
      }
      server.state.sent.push({ raw: new Uint8Array(raw), from, to: accepted, date: Date.now() })
      return { accepted, rejected, response: '250 OK queued' }
    },

    async createFolder(path) {
      await ready()
      if (server.state.folders.has(path)) throw new MailError(E.SERVER_ERROR, 'Folder exists')
      server._makeFolder(path)
      server._emit(path, { type: 'folders' }, session)
    },

    async renameFolder(path, newPath) {
      await ready()
      const f = server._folder(path)
      server.state.folders.delete(path)
      f.path = newPath
      server.state.folders.set(newPath, f)
      server._emit(path, { type: 'folders' }, session)
    },

    async deleteFolder(path) {
      await ready()
      server._folder(path)
      server.state.folders.delete(path)
      server._emit(path, { type: 'folders' }, session)
    },
  }
  return transport
}
