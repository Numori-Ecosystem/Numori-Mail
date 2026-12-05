/**
 * Account sync: from a MailTransport into the local cache.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * MODEL
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The server is the authority; the cache in IndexedDB is a window onto it
 * that the UI reads through live queries. This module only ever writes the
 * cache — it never touches Vue — so the UI follows along by itself.
 *
 * Per folder, the cache remembers what the server told it last time:
 *
 *   uidValidity    if it changes, every cached UID is meaningless: drop them.
 *   uidNext        new mail is "UIDs from here on" (ordered-UID servers).
 *   highestModseq  flag changes are "changed since this" (CONDSTORE servers).
 *   serverCount    a drop that new mail cannot explain means something was
 *                  expunged elsewhere, so check which cached messages remain.
 *
 * A folder sync is therefore, in order:
 *   1. STATUS, and reset the folder if UIDVALIDITY moved.
 *   2. Fetch envelopes of new messages (or the newest INITIAL_WINDOW on first
 *      sync), and store them.
 *   3. Refresh flags: everything changed since `highestModseq` when the server
 *      supports it, otherwise the flags of every cached message.
 *   4. Find vanished messages when the count says some went missing (or
 *      always, without CONDSTORE, since step 3 already reveals them).
 *   5. Record the new counters.
 *
 * Bodies are not synced. They are fetched when a message is opened (and, in a
 * later step, prefetched for the newest unread messages).
 *
 * Servers without ordered UIDs (POP3, JMAP, EWS) take the "compare the full
 * UID list" path for both new and vanished messages; their transports keep
 * that list cheap.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import PostalMime from 'postal-mime'
import { folderKey, messageKey } from '~/db.js'
import { detectRole, parentOf } from '~/utils/folders.js'
import { MailError, MAIL_ERROR_CODES as E } from './errors.js'
import { makePreview } from './mime/envelope.js'
import { pendingFor } from './actions.js'

/** Envelopes fetched for a folder the first time it is synced. */
export const INITIAL_WINDOW = 500

// ── Rows ─────────────────────────────────────────────────────────────────

/**
 * Convert an Envelope into a `messages` row.
 *
 * @param {object} folder The cached folder row.
 * @param {import('./transport.js').Envelope} env
 */
export function envelopeToRow(folder, env) {
  const subject = env.subject || ''
  return {
    id: messageKey(folder.id, env.uid),
    accountId: folder.accountId,
    folderId: folder.id,
    uid: env.uid,
    messageId: env.messageId,
    inReplyTo: env.inReplyTo,
    references: env.references ?? [],
    threadId: threadIdOf(folder.accountId, env),
    subject,
    from: env.from,
    to: env.to ?? [],
    cc: env.cc ?? [],
    replyTo: env.replyTo ?? [],
    date: env.date,
    snippet: env.preview ?? '',
    size: env.size ?? 0,
    keywords: env.flags.keywords ?? [],
    ...flagColumns(env.flags),
    hasAttachments: env.hasAttachments ? 1 : 0,
    modseq: env.modseq ?? null,
  }
}

/** The indexed 0/1 columns for a MessageFlags object. */
export function flagColumns(flags) {
  return {
    unread: flags.seen ? 0 : 1,
    flagged: flags.flagged ? 1 : 0,
    answered: flags.answered ? 1 : 0,
    draft: flags.draft ? 1 : 0,
  }
}

/**
 * A conversation id: the first id in References (the thread root), or the
 * message's own id when it starts a thread. Subject-based grouping is left to
 * the view, because unrelated messages often share subjects like "Hello".
 */
function threadIdOf(accountId, env) {
  const root = env.references?.[0] ?? env.inReplyTo ?? env.messageId
  return root ? `${accountId}:${root}` : `${accountId}:uid:${env.uid}`
}

/**
 * Convert a RemoteFolder into a `folders` row, keeping cached counters.
 * @param {object} account
 * @param {import('./transport.js').RemoteFolder} remote
 * @param {object | undefined} existing
 */
export function folderToRow(account, remote, existing) {
  return {
    uidValidity: null,
    uidNext: null,
    highestModseq: null,
    serverCount: 0,
    unread: 0,
    total: 0,
    lastSyncedAt: null,
    ...existing,
    id: folderKey(account.id, remote.path),
    accountId: account.id,
    path: remote.path,
    name: remote.name,
    delimiter: remote.delimiter,
    parentPath:
      remote.parentPath !== undefined ? remote.parentPath : parentOf(remote.path, remote.delimiter),
    role: detectRole(remote),
    specialUse: remote.specialUse,
    selectable: remote.selectable,
  }
}

// ── Sync ─────────────────────────────────────────────────────────────────

/**
 * Sync logic for one account over one transport.
 *
 * @param {object} options
 * @param {import('dexie').Dexie} options.db
 * @param {object} options.account
 * @param {import('./transport.js').MailTransport} options.transport Connected.
 */
export function createAccountSync({ db, account, transport }) {
  const caps = transport.capabilities
  /** POP3: read and flagged state exists only here; the server has none to report. */
  const localFlags = caps.serverFlags === false

  /** Refresh the folder list; returns the cached folder rows. */
  async function syncFolders() {
    const remote = await transport.listFolders()
    const existing = new Map(
      (await db.folders.where('accountId').equals(account.id).toArray()).map((f) => [f.path, f]),
    )
    const rows = remote.map((r) => folderToRow(account, r, existing.get(r.path)))
    const keep = new Set(rows.map((r) => r.id))
    const gone = [...existing.values()].filter((f) => !keep.has(f.id))

    await db.transaction('rw', db.folders, db.messages, db.bodies, async () => {
      await db.folders.bulkPut(rows)
      for (const folder of gone) await dropFolderContents(folder.id, true)
    })
    return rows
  }

  async function dropFolderContents(folderId, andFolder = false) {
    const ids = await db.messages.where('folderId').equals(folderId).primaryKeys()
    await db.bodies.bulkDelete(ids)
    await db.messages.bulkDelete(ids)
    if (andFolder) await db.folders.delete(folderId)
  }

  /**
   * Bring one folder up to date.
   *
   * @param {string} path
   * @returns {Promise<{ added: number, updated: number, removed: number, newIds: string[], firstSync: boolean }>}
   *   `newIds`: the messages this sync added. `firstSync`: the folder had
   *   never been synced (its messages are not news).
   */
  async function syncFolder(path) {
    const id = folderKey(account.id, path)
    let folder = await db.folders.get(id)
    if (!folder) throw new MailError(E.FOLDER_NOT_FOUND, `Folder ${path} is not cached`)
    if (folder.selectable === false)
      return { added: 0, updated: 0, removed: 0, newIds: [], firstSync: false }

    const status = await transport.status(path)
    const result = { added: 0, updated: 0, removed: 0, newIds: [], firstSync: false }

    // 1. UIDVALIDITY changed: the cached UIDs no longer name these messages.
    if (folder.uidValidity !== null && String(folder.uidValidity) !== String(status.uidValidity)) {
      await db.transaction('rw', db.messages, db.bodies, () => dropFolderContents(id))
      folder = { ...folder, uidValidity: null, uidNext: null, highestModseq: null, serverCount: 0 }
    }
    const firstSync = folder.uidValidity === null

    const cachedUids = await db.messages
      .where('[folderId+uid]')
      .between([id, -Infinity], [id, []])
      .keys()
      .then((keys) => keys.map(([, uid]) => uid))
    const cached = new Set(cachedUids.map(String))

    // 2. New messages.
    let envelopes = []
    /** The whole folder's flags, when step 2 had to list it anyway. */
    let listing = null
    if (firstSync) {
      envelopes = await transport.fetchEnvelopes(path, { last: INITIAL_WINDOW })
    } else if (caps.orderedUids && folder.uidNext !== null) {
      if (status.uidNext === null || status.uidNext > folder.uidNext) {
        envelopes = await transport.fetchEnvelopes(path, { after: folder.uidNext - 1 })
      }
    } else {
      // No ordering: compare full lists. `fetchFlags` with no uids lists all.
      listing = await transport.fetchFlags(path, {})
      const fresh = listing.filter((s) => !cached.has(String(s.uid))).map((s) => s.uid)
      if (fresh.length) {
        envelopes = await transport.fetchEnvelopes(path, { uids: fresh.slice(-INITIAL_WINDOW) })
      }
    }
    // Changes the user made that the server has not heard about yet.
    const pending = await pendingFor(db, id)
    const newRows = envelopes
      .filter((e) => !cached.has(String(e.uid)) && !pending.removed.has(String(e.uid)))
      .map((e) => envelopeToRow(folder, e))
    result.added = newRows.length
    result.newIds = newRows.map((r) => r.id)
    result.firstSync = firstSync

    // 3 & 4. Flags, and vanished messages.
    let flagStates = []
    let vanished = []
    const expected = folder.serverCount + newRows.length
    const countDropped = !firstSync && status.messages < expected

    if (!firstSync && cachedUids.length) {
      if (caps.condstore && folder.highestModseq && !countDropped) {
        flagStates = await transport.fetchFlags(path, { changedSince: folder.highestModseq })
      } else {
        // The listing from step 2 already holds every cached message's flags.
        flagStates = listing
          ? listing.filter((s) => cached.has(String(s.uid)))
          : await transport.fetchFlags(path, { uids: cachedUids })
        const present = new Set(flagStates.map((s) => String(s.uid)))
        vanished = cachedUids.filter((uid) => !present.has(String(uid)))
      }
    }

    // Messages fetched just now already carry their current flags; CONDSTORE
    // reports them as changed too, which would count them twice.
    const fresh = new Set(newRows.map((r) => String(r.uid)))
    flagStates = localFlags
      ? []
      : flagStates.filter((s) => !fresh.has(String(s.uid)) && !pending.flagged.has(String(s.uid)))
    vanished = vanished.filter((uid) => !pending.removed.has(String(uid)))

    await db.transaction('rw', db.messages, db.bodies, db.folders, async () => {
      if (newRows.length) await db.messages.bulkPut(newRows)
      for (const state of flagStates) {
        const changed = await db.messages
          .where('id')
          .equals(messageKey(id, state.uid))
          .modify((row) => {
            Object.assign(row, flagColumns(state.flags), {
              keywords: state.flags.keywords ?? [],
              modseq: state.modseq ?? row.modseq,
            })
          })
        result.updated += changed
      }
      if (vanished.length) {
        const ids = vanished.map((uid) => messageKey(id, uid))
        await db.bodies.bulkDelete(ids)
        await db.messages.bulkDelete(ids)
        result.removed = vanished.length
      }
      // 5. Counters, straight from the server (unread from the cache when the
      // server keeps no flags).
      const unseen = localFlags
        ? await db.messages.where('[folderId+unread]').equals([id, 1]).count()
        : status.unseen + pending.unread
      await db.folders.update(id, {
        uidValidity: status.uidValidity,
        uidNext: status.uidNext,
        highestModseq: status.highestModseq,
        serverCount: status.messages,
        unread: Math.max(0, unseen),
        total: Math.max(0, status.messages + pending.total),
        lastSyncedAt: Date.now(),
      })
    })
    return result
  }

  /**
   * Fetch the next page of older messages beyond those cached.
   *
   * The cache holds the newest N of a folder (the initial window plus all new
   * mail since), so the next page is "skip the newest N, take `count`".
   *
   * @param {string} path
   * @param {number} [count]
   * @returns {Promise<number>} Messages added.
   */
  async function loadOlder(path, count = 200) {
    const id = folderKey(account.id, path)
    const folder = await db.folders.get(id)
    if (!folder) throw new MailError(E.FOLDER_NOT_FOUND, `Folder ${path} is not cached`)
    const cached = await db.messages.where('folderId').equals(id).count()
    if (cached >= folder.serverCount) return 0
    const envelopes = await transport.fetchEnvelopes(path, { last: count, skip: cached })
    const existing = new Set(
      (await db.messages.where('folderId').equals(id).toArray()).map((m) => String(m.uid)),
    )
    const rows = envelopes
      .filter((e) => !existing.has(String(e.uid)))
      .map((e) => envelopeToRow(folder, e))
    if (rows.length) await db.messages.bulkPut(rows)
    return rows.length
  }

  /**
   * Download bodies for the newest messages of a folder that lack one, so they
   * can be read offline. Skips large messages; stops at the first failure.
   *
   * @param {string} path
   * @param {object} [options]
   * @param {number} [options.limit]
   * @param {number} [options.maxSize] Bytes.
   * @returns {Promise<number>} Bodies downloaded.
   */
  async function prefetchBodies(path, { limit = 30, maxSize = 512 * 1024 } = {}) {
    const id = folderKey(account.id, path)
    const newest = await db.messages
      .where('[folderId+date]')
      .between([id, -Infinity], [id, Infinity])
      .reverse()
      .limit(limit)
      .toArray()
    const have = new Set(
      (await db.bodies.bulkGet(newest.map((m) => m.id))).filter(Boolean).map((b) => b.id),
    )
    let fetched = 0
    for (const message of newest) {
      if (have.has(message.id) || message.size > maxSize) continue
      await fetchBody(message.id)
      fetched++
    }
    return fetched
  }

  /**
   * Download, parse and cache a message body.
   *
   * @param {string} messageId Local message id.
   * @returns {Promise<object>} The `bodies` row.
   */
  async function fetchBody(messageId) {
    const message = await db.messages.get(messageId)
    if (!message) throw new MailError(E.MESSAGE_NOT_FOUND, `No cached message ${messageId}`)
    const folder = await db.folders.get(message.folderId)
    const raw = await transport.fetchRaw(folder.path, message.uid)
    const row = await parseBody(messageId, raw)
    await db.bodies.put(row)
    // The envelope may lack a preview (IMAP without one); fill it in now.
    if (!message.snippet && row.preview)
      await db.messages.update(messageId, { snippet: row.preview })
    return row
  }

  /**
   * Search one folder on the server and cache what it finds.
   *
   * Each text is a separate server search and the results are intersected,
   * so several words must all appear (a server matches one TEXT criterion as
   * a single string). Matches the cache lacks are fetched as envelopes, newest
   * first and at most `max`, so they then behave like any other message.
   *
   * @param {string} path
   * @param {{ criteria: object, texts: string[] }} search From search.js `serverCriteria`.
   * @param {object} [options]
   * @param {number} [options.max]
   * @returns {Promise<string[]>} Local ids of the matches, newest first.
   */
  async function searchFolder(path, { criteria, texts }, { max = 200 } = {}) {
    const id = folderKey(account.id, path)
    const folder = await db.folders.get(id)
    if (!folder) return []
    const runs = texts.length ? texts.map((text) => ({ ...criteria, text })) : [criteria]
    if (!texts.length && Object.keys(criteria).length === 0) return []
    /** String uid → the uid as the server gave it. */
    let found = null
    for (const query of runs) {
      const uids = await transport.search(path, query)
      const these = new Map(uids.map((uid) => [String(uid), uid]))
      found = found ? new Map([...found].filter(([key]) => these.has(key))) : these
      if (!found.size) return []
    }
    const newest = [...found.values()]
      .sort((a, b) =>
        typeof a === 'number' && typeof b === 'number' ? b - a : String(b).localeCompare(String(a)),
      )
      .slice(0, max)
    const cached = new Set(
      (await db.messages.bulkGet(newest.map((uid) => messageKey(id, uid))))
        .filter(Boolean)
        .map((m) => String(m.uid)),
    )
    const missing = newest.filter((uid) => !cached.has(String(uid)))
    if (missing.length) {
      const envelopes = await transport.fetchEnvelopes(path, { uids: missing })
      if (envelopes.length)
        await db.messages.bulkPut(envelopes.map((e) => envelopeToRow(folder, e)))
    }
    return newest.map((uid) => messageKey(id, uid))
  }

  return { syncFolders, syncFolder, fetchBody, loadOlder, prefetchBodies, searchFolder }
}

/**
 * Parse raw bytes into a `bodies` row. Attachment content stays in `raw`;
 * the row lists attachments by metadata so the reader does not hold every
 * attachment in memory.
 *
 * @param {string} id
 * @param {Uint8Array} raw
 */
export async function parseBody(id, raw) {
  const mail = await PostalMime.parse(raw)
  return {
    id,
    raw,
    text: mail.text ?? '',
    html: mail.html ?? null,
    preview: makePreview(mail.text, mail.html),
    attachments: mail.attachments.map((a, index) => ({
      index,
      filename: a.filename || null,
      mimeType: a.mimeType,
      disposition: a.disposition,
      contentId: a.contentId ? a.contentId.replace(/^<|>$/g, '') : null,
      size: a.content?.byteLength ?? 0,
    })),
    fetchedAt: Date.now(),
  }
}
