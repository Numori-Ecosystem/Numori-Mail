/**
 * MailTransport over POP3 (receiving) and SMTP (sending), for the Electron
 * main process.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT POP3 CAN AND CANNOT DO
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * POP3 offers one mailbox and four verbs: list, read headers, read a
 * message, delete. So this transport:
 *
 *   • shows one folder, the inbox;
 *   • keeps read and flagged state on the device only (`serverFlags: false`):
 *     the server has nowhere to store them, and sync must not overwrite them;
 *   • identifies messages by UIDL, which survives between sessions (message
 *     numbers do not);
 *   • has no push: the sync engine checks every few minutes;
 *   • leaves mail on the server, removing a message only when the user
 *     deletes it, as the rest of the app treats the server as the authority.
 *
 * A POP3 session sees the mailbox as it was when it signed in, and deletions
 * take effect only when it ends (QUIT). So every question about what is in
 * the mailbox now (`status`, `fetchFlags` without ids, `fetchEnvelopes` by
 * position) starts a fresh session; a message asked for by id that the
 * session does not know triggers one fresh session before it is reported
 * missing; and deleting ends the session. A sync costs a few sign-ins, which
 * every five minutes is nothing a POP3 server minds.
 *
 * Sessions are short on purpose: one opens when an operation needs it and
 * ends ten seconds after the last. A server closing an idle session is just
 * the end of a session, not a dropped connection, so the sync engine is not
 * told (it would reconnect with backoff and hold up queued deletions and
 * sends); the next operation opens a new session. Failing to open one is the
 * error the engine hears about.
 *
 * Message headers come from TOP n 20, which also gives the first lines of
 * the body for the list preview, without downloading attachments.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'
import { envelopeFromRaw } from '../../app/mail/mime/envelope.js'
import { createPop3Client } from './pop3client.js'
import { toMailError } from './errors.js'
import { tlsOptions } from './tls.js'
import { createSmtpSender } from './smtp.js'

const INBOX = 'INBOX'
/** Body lines fetched with the headers, for the preview. */
const PREVIEW_LINES = 20
/** There is no UIDVALIDITY in POP3; UIDLs are stable for as long as the messages exist. */
const UID_VALIDITY = 'pop3-uidl'

const NO_FLAGS = { seen: false, flagged: false, answered: false, draft: false, keywords: [] }
/** End a session this long after its last use. */
const SESSION_IDLE = 10_000

/**
 * @param {{ incoming: object, outgoing: object, auth: object }} config
 * @returns {import('../../app/mail/transport.js').MailTransport}
 */
export function createPop3Transport({ incoming, outgoing, auth }) {
  const smtp = createSmtpSender(outgoing, auth)
  const closeHandlers = new Set()
  /** The current POP3 session, or null between sessions. */
  let client = null
  /** Between connect() and close(). */
  let connected = false
  let idleTimer = null
  /** uid → { number, size } for the current session. */
  let index = new Map()
  /** uids in mailbox order (oldest first). */
  let order = []
  let queue = Promise.resolve()

  const capabilities = {
    folders: false,
    idle: false,
    orderedUids: false,
    condstore: false,
    move: false,
    search: false,
    append: false,
    send: !!outgoing,
    manageFolders: false,
    serverFlags: false,
  }

  /**
   * One operation at a time (a POP3 session cannot interleave commands); the
   * session ends a little after the last one.
   */
  const serial = (fn) => {
    clearTimeout(idleTimer)
    const run = queue.then(fn)
    queue = run.catch(() => {})
    run.then(scheduleEnd, scheduleEnd)
    return run
  }

  function scheduleEnd() {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => serial(endSession), SESSION_IDLE)
  }

  async function endSession() {
    clearTimeout(idleTimer)
    const c = client
    client = null
    if (c) await c.quit().catch(() => c.destroy())
  }

  const pop3Error = (error) => {
    if (error instanceof MailError) return error
    if (error?.name === 'Pop3Error') return new MailError(E.SERVER_ERROR, error.message)
    return toMailError(error, 'pop3')
  }

  async function startSession() {
    if (auth.method !== 'password')
      throw new MailError(E.UNSUPPORTED, 'POP3 accounts sign in with a password')
    const next = createPop3Client({
      host: incoming.host,
      port: incoming.port,
      security: incoming.security,
      tlsOptions: tlsOptions(incoming),
    })
    try {
      await next.login(incoming.username, auth.password)
    } catch (error) {
      next.destroy()
      throw pop3Error(error)
    }
    // The server ending the session (an idle timeout) is normal for POP3:
    // forget it, and open another when one is needed.
    next.onClose(() => {
      if (client === next) client = null
    })
    client = next
    await reindex()
  }

  /** End the session (committing deletions) and start a new one. */
  async function restartSession() {
    await endSession()
    await startSession()
  }

  /** The current session, opening one when there is none. */
  async function session() {
    if (!connected) throw new MailError(E.CONNECTION_LOST, 'Not connected')
    if (!client) await startSession()
    return client
  }

  async function reindex() {
    try {
      const [uidl, sizes] = await Promise.all([client.uidl(), client.list()])
      index = new Map(
        uidl.map(({ number, uid }) => [uid, { number, size: sizes.get(number) ?? 0 }]),
      )
      order = uidl.sort((a, b) => a.number - b.number).map((e) => e.uid)
    } catch (error) {
      throw pop3Error(error)
    }
  }

  const inboxOnly = (path) => {
    if (String(path).toUpperCase() !== INBOX)
      throw new MailError(E.FOLDER_NOT_FOUND, `POP3 has no folder ${path}`)
  }

  /** The message number for a uid, looking again in a fresh session if this one predates it. */
  const numberOf = async (uid) => {
    await session()
    if (!index.has(String(uid))) await restartSession()
    const entry = index.get(String(uid))
    if (!entry) throw new MailError(E.MESSAGE_NOT_FOUND, `No message ${uid}`)
    return entry.number
  }

  /** Make sure the session knows these uids, starting a fresh one if it does not. */
  const knowAll = async (uids) => {
    await session()
    if (uids.some((u) => !index.has(String(u)))) await restartSession()
  }

  async function envelopeOf(uid) {
    const { number, size } = index.get(uid)
    const head = await client.top(number, PREVIEW_LINES)
    const env = await envelopeFromRaw(new Uint8Array(head), { uid, flags: NO_FLAGS })
    // TOP returns part of the message; the size is the whole message's.
    return {
      ...env,
      size,
      hasAttachments:
        env.hasAttachments || /^content-type:\s*multipart\/mixed/im.test(head.toString('latin1')),
    }
  }

  return {
    capabilities,

    /** Sign in once, to check the account works; later sessions open as needed. */
    connect: () =>
      serial(async () => {
        if (connected) return
        await startSession()
        connected = true
      }),

    close: () =>
      serial(async () => {
        connected = false
        smtp.close()
        await endSession()
      }),

    onClose(callback) {
      closeHandlers.add(callback)
      return () => closeHandlers.delete(callback)
    },

    verifyOutgoing: () => smtp.verify(),

    async listFolders() {
      if (!connected) throw new MailError(E.CONNECTION_LOST, 'Not connected')
      return [
        { path: INBOX, name: 'Inbox', delimiter: '', specialUse: ['\\Inbox'], selectable: true },
      ]
    },

    /** Starts a fresh session, so mail delivered since the last one is seen. */
    status: (path) =>
      serial(async () => {
        inboxOnly(path)
        await session()
        await restartSession()
        return {
          uidValidity: UID_VALIDITY,
          uidNext: null,
          messages: order.length,
          unseen: 0,
          highestModseq: null,
        }
      }),

    fetchEnvelopes: (path, query = {}) =>
      serial(async () => {
        inboxOnly(path)
        await session()
        let uids
        if (query.uids) {
          await knowAll(query.uids)
          uids = query.uids.map(String).filter((u) => index.has(u))
        } else {
          // By position: what is in the mailbox now.
          await restartSession()
          if (query.last === undefined) uids = [...order]
          else {
            const end = order.length - (query.skip ?? 0)
            uids = end > 0 ? order.slice(Math.max(0, end - query.last), end) : []
          }
        }
        const out = []
        try {
          for (const uid of uids) out.push(await envelopeOf(uid))
        } catch (error) {
          throw pop3Error(error)
        }
        return out
      }),

    /** Which messages exist. POP3 has no flags; every state is "no flags". */
    fetchFlags: (path, query = {}) =>
      serial(async () => {
        inboxOnly(path)
        await session()
        if (!query.uids) await restartSession()
        const uids = query.uids ? query.uids.map(String).filter((u) => index.has(u)) : [...order]
        return uids.map((uid) => ({ uid, flags: NO_FLAGS, modseq: null }))
      }),

    fetchRaw: (path, uid) =>
      serial(async () => {
        inboxOnly(path)
        const number = await numberOf(uid)
        try {
          return new Uint8Array(await client.retr(number))
        } catch (error) {
          throw pop3Error(error)
        }
      }),

    /** Read and flagged state lives on the device; there is nothing to tell the server. */
    async setFlags(path) {
      inboxOnly(path)
    },

    async move() {
      throw new MailError(E.UNSUPPORTED, 'POP3 has only one folder')
    },

    async copy() {
      throw new MailError(E.UNSUPPORTED, 'POP3 has only one folder')
    },

    /** Delete, then end the session so the server applies it. */
    remove: (path, uids) =>
      serial(async () => {
        inboxOnly(path)
        await knowAll(uids)
        const numbers = uids
          .map(String)
          .filter((u) => index.has(u))
          .map((u) => index.get(u).number)
        if (!numbers.length) return
        try {
          for (const n of numbers) await client.dele(n)
          await restartSession()
        } catch (error) {
          throw pop3Error(error)
        }
      }),

    async append() {
      throw new MailError(E.UNSUPPORTED, 'POP3 cannot store messages')
    },

    async search() {
      throw new MailError(E.UNSUPPORTED, 'POP3 cannot search')
    },

    async idle() {
      throw new MailError(E.UNSUPPORTED, 'POP3 has no push')
    },

    send: (raw, envelope) => smtp.send(raw, envelope),
  }
}
