/**
 * MailTransport over IMAP and SMTP, for the Electron main process.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * CONNECTIONS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * One IMAP connection serves commands. It never idles on its own
 * (`disableAutoIdle`), so a command never has to wait for IDLE to break.
 * Push uses one extra connection per watched folder — usually the inbox plus
 * whichever folder is open — because an IMAP connection can only watch the
 * folder it has selected. Servers commonly allow ten or more connections per
 * account; this uses at most three.
 *
 * SMTP is a separate nodemailer transport (smtp.js, shared with POP3),
 * opened per send and pooled for a minute so a burst of sends shares it.
 *
 * Every operation takes imapflow's mailbox lock for the folder it touches,
 * so concurrent calls on the command connection cannot interleave SELECTs.
 * Every error leaves through toMailError().
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * PREVIEWS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * IMAP's ENVELOPE has no body text, and the list needs a snippet. For each
 * batch the transport reads BODYSTRUCTURE, picks each message's first
 * text/plain part (or text/html), and fetches only its first 2 KB — as
 * BINARY when the server can decode the transfer encoding itself. Messages
 * sharing a part number are fetched together, so a batch of 500 is usually
 * two or three extra round trips, not 500.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { ImapFlow } from 'imapflow'
import { MailError, MAIL_ERROR_CODES as E } from '../../app/mail/errors.js'
import { flagsFromList } from '../../app/mail/transport.js'
import { makePreview } from '../../app/mail/mime/envelope.js'
import { toMailError } from './errors.js'
import { tlsOptions } from './tls.js'
import { createSmtpSender } from './smtp.js'

const PREVIEW_BYTES = 2048
const FETCH_BATCH = 200

/**
 * @typedef {object} ServerConfig
 * @property {string} host
 * @property {number} port
 * @property {'tls' | 'starttls' | 'none'} security
 * @property {string} username
 * @property {string} [trustedCertificate]
 */

/**
 * @typedef {object} ImapAccountConfig
 * @property {ServerConfig} incoming
 * @property {ServerConfig} outgoing
 * @property {{ method: 'password', password: string } | { method: 'oauth2', token: (options?: { renew?: boolean }) => Promise<string> }} auth
 *   OAuth accounts get a fresh access token for each new connection.
 */

/** imapflow connection options for a server; `credentials` is imapflow's `auth`. */
function imapOptions(server, credentials, extra = {}) {
  return {
    host: server.host,
    port: server.port,
    secure: server.security === 'tls',
    // STARTTLS is required, never optional: a stripped capability would
    // otherwise send the password in clear text.
    doSTARTTLS:
      server.security === 'starttls' ? true : server.security === 'none' ? false : undefined,
    auth: credentials,
    tls: tlsOptions(server),
    logger: false,
    qresync: true,
    disableAutoIdle: true,
    clientInfo: { name: 'Numori Mail' },
    connectionTimeout: 30_000,
    greetingTimeout: 16_000,
    socketTimeout: 5 * 60_000,
    ...extra,
  }
}

const toDate = (value) => {
  const ms = value ? new Date(value).getTime() : NaN
  return Number.isFinite(ms) ? ms : null
}

const address = (a) => (a ? { name: a.name || '', address: (a.address || '').toLowerCase() } : null)
const addresses = (list) => (list ?? []).map(address).filter((a) => a && a.address)

/** `<a@x> <b@y>` → ['<a@x>', '<b@y>'] */
const idList = (value) => String(value ?? '').match(/<[^<>]+>/g) ?? []

/** Walk a BODYSTRUCTURE tree. */
function* parts(node) {
  if (!node) return
  yield node
  for (const child of node.childNodes ?? []) yield* parts(child)
}

/** An S/MIME encrypted (or opaque signed) message's part: the message itself. */
const ENVELOPES = new Set(['application/pkcs7-mime', 'application/x-pkcs7-mime'])
/** Signature parts (OpenPGP, S/MIME), which are not attachments. */
const SIGNATURES = new Set([
  'application/pgp-signature',
  'application/pkcs7-signature',
  'application/x-pkcs7-signature',
])
/**
 * Whether any leaf part is an attachment. An encrypted message's parts and
 * a signature are its envelope, not attachments; what is inside is only
 * known once it is opened.
 */
function hasAttachments(structure) {
  if (structure?.type === 'multipart/encrypted') return false
  for (const node of parts(structure)) {
    if (node.type === 'multipart/encrypted') return false
    if (node.childNodes?.length) continue
    if (SIGNATURES.has(node.type) || ENVELOPES.has(node.type)) continue
    if (node.disposition === 'attachment') return true
    const [major] = (node.type || '').split('/')
    if (major !== 'text' && major !== 'multipart' && node.disposition !== 'inline') return true
  }
  return false
}

/** The part to build a preview from: first text/plain, else first text/html. */
function previewPart(structure) {
  let html = null
  for (const node of parts(structure)) {
    if (node.disposition === 'attachment') continue
    if (node.type === 'text/plain') return node
    if (node.type === 'text/html' && !html) html = node
  }
  return html
}

/** Decode a (possibly truncated) body part for a preview. */
function decodePreview(buffer, node, alreadyDecoded) {
  let bytes = buffer
  const encoding = String(node.encoding || '').toLowerCase()
  if (!alreadyDecoded && encoding === 'base64') {
    const text = buffer.toString('ascii').replace(/[^A-Za-z0-9+/]/g, '')
    bytes = Buffer.from(text.slice(0, text.length - (text.length % 4)), 'base64')
  } else if (!alreadyDecoded && encoding === 'quoted-printable') {
    const text = buffer
      .toString('latin1')
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    bytes = Buffer.from(text, 'latin1')
  }
  let decoded
  try {
    decoded = new TextDecoder(node.parameters?.charset || 'utf-8', { fatal: false }).decode(bytes)
  } catch {
    decoded = bytes.toString('utf8')
  }
  return node.type === 'text/html' ? makePreview('', decoded) : makePreview(decoded, '')
}

/**
 * @param {ImapAccountConfig} config
 * @returns {import('../../app/mail/transport.js').MailTransport}
 */
export function createImapTransport(config) {
  const { incoming, outgoing, auth } = config
  let client = null
  let closing = false
  const closeHandlers = new Set()
  /** path → { client, listeners: Set } */
  const watchers = new Map()
  const smtp = createSmtpSender(outgoing, auth)

  /**
   * A connected imapflow client. An OAuth access token the server refuses
   * is renewed once (it may have been revoked early) before giving up.
   */
  async function openClient(extra) {
    for (let attempt = 0; ; attempt++) {
      const credentials =
        auth.method === 'oauth2'
          ? { user: incoming.username, accessToken: await auth.token({ renew: attempt > 0 }) }
          : { user: incoming.username, pass: auth.password }
      const next = new ImapFlow(imapOptions(incoming, credentials, extra))
      next.on('error', () => {}) // reported through 'close' and the failed command
      try {
        await next.connect()
        return next
      } catch (error) {
        next.close()
        const mailError = toMailError(error)
        if (mailError.code === E.AUTH_FAILED && auth.method === 'oauth2' && attempt === 0) continue
        throw mailError
      }
    }
  }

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

  const announceDrop = (error) => {
    if (closing) return
    const mailError = toMailError(
      error ?? { code: 'EConnectionClosed', message: 'Connection closed' },
    )
    for (const cb of [...closeHandlers]) cb(mailError)
  }

  const live = () => {
    if (!client || !client.usable) throw new MailError(E.CONNECTION_LOST, 'Not connected')
    return client
  }

  /** Run `fn` with `path` selected on the command connection. */
  async function withFolder(path, fn) {
    const c = live()
    let lock
    try {
      lock = await c.getMailboxLock(path)
    } catch (error) {
      throw toMailError(error)
    }
    try {
      return await fn(c)
    } catch (error) {
      throw toMailError(error)
    } finally {
      lock.release()
    }
  }

  /**
   * The first bytes of part `key` of each message. Previews are optional, so
   * a server refusal never fails the sync. The server can refuse BINARY when
   * it cannot decode one message's part: RFC 3516 UNKNOWN-CTE, or Dovecot's
   * "Invalid data in MIME part" for a whole batch. Then the raw part is
   * fetched and decoded here, and failing that, the batch has no previews
   * (opening a message fills its preview in). A dropped connection is still
   * an error.
   */
  async function fetchPreviewParts(c, uids, key) {
    const range = uids.join(',')
    const query = { uid: true, bodyParts: [{ key, maxLength: PREVIEW_BYTES }] }
    for (const options of [
      { uid: true, binary: true },
      { uid: true, binary: false },
    ]) {
      try {
        return await c.fetchAll(range, query, options)
      } catch (error) {
        if (!c.usable) throw error
      }
    }
    return []
  }

  async function addPreviews(c, messages) {
    const groups = new Map()
    for (const m of messages) {
      const node = previewPart(m.bodyStructure)
      if (!node) continue
      const key = node.part || '1'
      if (!groups.has(key)) groups.set(key, { node, uids: [] })
      groups.get(key).uids.push(m.uid)
    }
    const previews = new Map()
    for (const [key, { uids }] of groups) {
      const fetched = await fetchPreviewParts(c, uids, key)
      for (const f of fetched) {
        const message = messages.find((m) => m.uid === f.uid)
        const node = previewPart(message?.bodyStructure)
        const buffer = f.bodyParts?.get(key)
        if (node && buffer)
          previews.set(f.uid, decodePreview(buffer, node, f.binaryParts?.has(key)))
      }
    }
    return previews
  }

  async function fetchEnvelopeBatch(c, range, useUid) {
    const messages = await c.fetchAll(
      range,
      {
        uid: true,
        flags: true,
        envelope: true,
        internalDate: true,
        size: true,
        bodyStructure: true,
        headers: ['references'],
      },
      { uid: useUid },
    )
    const previews = messages.length ? await addPreviews(c, messages) : new Map()
    return messages.map((m) => {
      const env = m.envelope ?? {}
      const references = idList(m.headers?.toString('utf8').replace(/^references:\s*/i, ''))
      return {
        uid: m.uid,
        messageId: env.messageId || null,
        inReplyTo: env.inReplyTo || null,
        references,
        subject: env.subject || '',
        from: address(env.from?.[0]) ?? null,
        to: addresses(env.to),
        cc: addresses(env.cc),
        replyTo: addresses(env.replyTo),
        date: toDate(env.date) ?? toDate(m.internalDate) ?? Date.now(),
        size: m.size ?? 0,
        flags: flagsFromList(m.flags ?? []),
        hasAttachments: hasAttachments(m.bodyStructure),
        preview: previews.get(m.uid) ?? '',
        modseq: m.modseq !== undefined ? String(m.modseq) : null,
      }
    })
  }

  const transport = {
    capabilities,

    async connect() {
      if (client?.usable) return
      closing = false
      const next = await openClient()
      next.on('close', () => {
        if (client === next) announceDrop()
      })
      client = next
      const caps = next.capabilities
      capabilities.condstore = caps.has('CONDSTORE') || caps.has('QRESYNC')
      capabilities.move = caps.has('MOVE')
      capabilities.idle = true // imapflow falls back to polling when IDLE is missing
    },

    async close() {
      closing = true
      smtp.close()
      for (const { client: watcher } of watchers.values())
        await watcher.logout().catch(() => watcher.close())
      watchers.clear()
      const c = client
      client = null
      if (c) await c.logout().catch(() => c.close())
    },

    onClose(callback) {
      closeHandlers.add(callback)
      return () => closeHandlers.delete(callback)
    },

    /**
     * Check the outgoing server accepts the credentials, without sending
     * anything. Used by account setup; not part of the transport contract
     * and not reachable from the renderer's session API.
     */
    verifyOutgoing: () => smtp.verify(),

    async listFolders() {
      const c = live()
      try {
        const list = await c.list()
        return list.map((f) => ({
          path: f.path,
          name: f.name,
          delimiter: f.delimiter ?? '',
          specialUse: [f.specialUse, f.path.toUpperCase() === 'INBOX' ? '\\Inbox' : null].filter(
            Boolean,
          ),
          selectable: !f.flags.has('\\Noselect') && !f.flags.has('\\NonExistent'),
        }))
      } catch (error) {
        throw toMailError(error)
      }
    },

    async status(path) {
      const c = live()
      let result
      try {
        // RFC 9051 §6.3.11: STATUS on the selected mailbox may be answered
        // from stale state (servers need not count messages that arrived
        // since SELECT). Unselect it first so the answer is current.
        if (c.mailbox && c.mailbox.path === path) {
          const lock = await c.getMailboxLock(path)
          try {
            await c.mailboxClose()
          } finally {
            lock.release()
          }
        }
        result = await c.status(path, {
          messages: true,
          uidNext: true,
          uidValidity: true,
          unseen: true,
          highestModseq: capabilities.condstore,
        })
      } catch (error) {
        const mapped = toMailError(error)
        if (mapped.code === E.SERVER_ERROR) throw new MailError(E.FOLDER_NOT_FOUND, mapped.message)
        throw mapped
      }
      if (!result) throw new MailError(E.FOLDER_NOT_FOUND, `No folder ${path}`)
      return {
        uidValidity: String(result.uidValidity ?? ''),
        uidNext: result.uidNext ?? null,
        messages: result.messages ?? 0,
        unseen: result.unseen ?? 0,
        highestModseq: result.highestModseq !== undefined ? String(result.highestModseq) : null,
      }
    },

    async fetchEnvelopes(path, query = {}) {
      return withFolder(path, async (c) => {
        const exists = c.mailbox.exists
        if (exists === 0) return []
        if (query.uids) {
          const out = []
          for (let i = 0; i < query.uids.length; i += FETCH_BATCH) {
            out.push(
              ...(await fetchEnvelopeBatch(
                c,
                query.uids.slice(i, i + FETCH_BATCH).join(','),
                true,
              )),
            )
          }
          return out
        }
        if (query.after !== undefined) {
          const after = Number(query.after)
          // `n:*` always includes the highest UID, even when it is below n.
          const list = await fetchEnvelopeBatch(c, `${after + 1}:*`, true)
          return list.filter((m) => m.uid > after)
        }
        // Sequence numbers are positions: 1 is the oldest, `exists` the newest.
        const end = exists - (query.skip ?? 0)
        if (end < 1) return []
        const start = Math.max(1, end - (query.last ?? exists) + 1)
        return fetchEnvelopeBatch(c, `${start}:${end}`, false)
      })
    },

    async fetchFlags(path, { uids, changedSince } = {}) {
      return withFolder(path, async (c) => {
        if (c.mailbox.exists === 0) return []
        const range = uids ? uids.join(',') : '1:*'
        if (uids && uids.length === 0) return []
        const options = { uid: true }
        if (changedSince) options.changedSince = BigInt(changedSince)
        const list = await c.fetchAll(range, { uid: true, flags: true }, options)
        return list.map((m) => ({
          uid: m.uid,
          flags: flagsFromList(m.flags ?? []),
          modseq: m.modseq !== undefined ? String(m.modseq) : null,
        }))
      })
    },

    async fetchRaw(path, uid) {
      return withFolder(path, async (c) => {
        const message = c.mailbox.exists
          ? await c.fetchOne(String(uid), { source: true }, { uid: true })
          : false
        if (!message?.source)
          throw new MailError(E.MESSAGE_NOT_FOUND, `No message ${uid} in ${path}`)
        return new Uint8Array(message.source)
      })
    },

    async setFlags(path, uids, { add = [], remove = [] } = {}) {
      if (!uids.length) return
      await withFolder(path, async (c) => {
        if (add.length) await c.messageFlagsAdd(uids.join(','), add, { uid: true, silent: true })
        if (remove.length)
          await c.messageFlagsRemove(uids.join(','), remove, { uid: true, silent: true })
      })
    },

    async move(path, uids, destination) {
      if (!uids.length) return
      await withFolder(path, async (c) => {
        const result = await c.messageMove(uids.join(','), destination, { uid: true })
        if (result === false)
          throw new MailError(E.FOLDER_NOT_FOUND, `Cannot move to ${destination}`)
      })
    },

    async copy(path, uids, destination) {
      if (!uids.length) return
      await withFolder(path, async (c) => {
        const result = await c.messageCopy(uids.join(','), destination, { uid: true })
        if (result === false)
          throw new MailError(E.FOLDER_NOT_FOUND, `Cannot copy to ${destination}`)
      })
    },

    async remove(path, uids) {
      if (!uids.length) return
      await withFolder(path, (c) => c.messageDelete(uids.join(','), { uid: true }))
    },

    async append(path, raw, { flags = [], date } = {}) {
      const c = live()
      try {
        const result = await c.append(
          path,
          Buffer.from(raw),
          flags,
          date ? new Date(date) : undefined,
        )
        if (!result) throw new MailError(E.SERVER_ERROR, `Append to ${path} failed`)
        return { uid: result.uid ?? null }
      } catch (error) {
        throw toMailError(error)
      }
    },

    async search(path, query = {}) {
      return withFolder(path, async (c) => {
        const criteria = {}
        if (query.text) criteria.text = query.text
        if (query.from) criteria.from = query.from
        if (query.to) criteria.to = query.to
        if (query.subject) criteria.subject = query.subject
        if (query.since !== undefined) criteria.since = new Date(query.since)
        if (query.before !== undefined) criteria.before = new Date(query.before)
        if (query.unseen) criteria.seen = false
        if (query.flagged) criteria.flagged = true
        if (Object.keys(criteria).length === 0) criteria.all = true
        const uids = await c.search(criteria, { uid: true })
        return (uids || []).sort((a, b) => a - b)
      })
    },

    async idle(path, onEvent) {
      let watcher = watchers.get(path)
      if (!watcher) {
        const c = await openClient({
          disableAutoIdle: false,
          autoIdleDelay: 500,
          maxIdleTime: 25 * 60_000,
        })
        try {
          await c.mailboxOpen(path, { readOnly: true })
        } catch (error) {
          c.close()
          throw toMailError(error)
        }
        watcher = { client: c, listeners: new Set() }
        const emit = (event) => {
          for (const cb of watcher.listeners) cb({ path, ...event })
        }
        c.on('exists', (e) => {
          if (e.count > e.prevCount) emit({ type: 'exists' })
        })
        c.on('expunge', (e) => emit({ type: 'expunge', uids: e.uid !== undefined ? [e.uid] : [] }))
        c.on('flags', (e) => emit({ type: 'flags', uids: e.uid !== undefined ? [e.uid] : [] }))
        c.on('highestModseq', () => emit({ type: 'flags' }))
        c.on('close', () => {
          if (watchers.get(path) === watcher) {
            watchers.delete(path)
            announceDrop()
          }
        })
        watchers.set(path, watcher)
      }
      watcher.listeners.add(onEvent)
      return async () => {
        watcher.listeners.delete(onEvent)
        if (watcher.listeners.size === 0 && watchers.get(path) === watcher) {
          watchers.delete(path)
          await watcher.client.logout().catch(() => watcher.client.close())
        }
      }
    },

    send: (raw, envelope) => smtp.send(raw, envelope),

    async createFolder(path) {
      try {
        await live().mailboxCreate(path)
      } catch (error) {
        throw toMailError(error)
      }
    },

    async renameFolder(path, newPath) {
      try {
        await live().mailboxRename(path, newPath)
      } catch (error) {
        throw toMailError(error)
      }
    },

    async deleteFolder(path) {
      try {
        await live().mailboxDelete(path)
      } catch (error) {
        throw toMailError(error)
      }
    },
  }
  return transport
}
