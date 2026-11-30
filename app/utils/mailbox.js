/**
 * Mailbox views: what the message list shows, and the local writes that keep
 * the cache and its counters consistent.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * VIEWS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A view is either one folder of one account, or a "smart" view spanning
 * every account:
 *
 *   { type: 'folder', folderId }
 *   { type: 'smart', id: 'inbox' }     every account's inbox, merged
 *   { type: 'smart', id: 'unread' }    unread mail in every inbox
 *   { type: 'smart', id: 'flagged' }   flagged mail anywhere but Trash / Junk
 *
 * Using accounts together or apart is the same code: a smart view is just the
 * union of per-folder queries, merged by date.
 *
 * Lists are paged by `limit` (newest first). For a smart view each folder
 * contributes its own newest `limit` rows and the merge keeps the newest
 * `limit` overall — the global top N is always inside the union of each
 * folder's top N, so this is exact without loading whole folders.
 *
 * Framework-agnostic and given the database explicitly, so it can be tested
 * against fake-indexeddb.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import Dexie from 'dexie'

/** Smart views, in sidebar order. */
export const SMART_VIEWS = [
  { id: 'inbox', icon: 'mdi:inbox-multiple-outline' },
  { id: 'unread', icon: 'mdi:email-mark-as-unread' },
  { id: 'flagged', icon: 'mdi:flag-outline' },
]

/** Roles excluded from the flagged view: flagged spam is still spam. */
const FLAGGED_EXCLUDED_ROLES = new Set(['trash', 'junk'])

/** Stable string for a view, for keys, comparisons and persistence. */
export const viewKey = (view) =>
  !view ? '' : view.type === 'smart' ? `smart:${view.id}` : `folder:${view.folderId}`

/** Inverse of viewKey. Returns null for anything unrecognised. */
export function parseViewKey(key) {
  if (typeof key !== 'string') return null
  if (key.startsWith('smart:')) {
    const id = key.slice(6)
    return SMART_VIEWS.some((v) => v.id === id) ? { type: 'smart', id } : null
  }
  if (key.startsWith('folder:') && key.length > 7) return { type: 'folder', folderId: key.slice(7) }
  return null
}

/** Newest first, with a stable tie-break so equal dates do not shuffle. */
export function compareByDateDesc(a, b) {
  return b.date - a.date || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
}

/**
 * Merge lists that are each sorted newest first into one, keeping `limit`.
 *
 * @param {Array<Array<object>>} lists
 * @param {number} [limit]
 */
export function mergeByDate(lists, limit = Infinity) {
  return lists.flat().sort(compareByDateDesc).slice(0, limit)
}

/** Newest `limit` messages of one folder. */
function newestInFolder(db, folderId, limit) {
  return db.messages
    .where('[folderId+date]')
    .between([folderId, Dexie.minKey], [folderId, Dexie.maxKey])
    .reverse()
    .limit(limit)
    .toArray()
}

/** Newest `limit` unread messages of one folder. */
async function newestUnreadInFolder(db, folderId, limit) {
  const rows = await db.messages.where('[folderId+unread]').equals([folderId, 1]).toArray()
  return rows.sort(compareByDateDesc).slice(0, limit)
}

/**
 * The messages a view shows, newest first.
 *
 * @param {import('dexie').Dexie} db
 * @param {object} view
 * @param {object} [options]
 * @param {number} [options.limit]
 * @param {string[]} [options.keep] Message ids to keep in the unread view even
 *   once read, so a message does not vanish from under the reader the moment
 *   it is opened. Cleared by the caller when the view changes.
 * @returns {Promise<object[]>}
 */
export async function queryView(db, view, { limit = 200, keep = [] } = {}) {
  if (!view) return []
  if (view.type === 'folder') return newestInFolder(db, view.folderId, limit)

  if (view.id === 'inbox' || view.id === 'unread') {
    const inboxes = await db.folders.where('role').equals('inbox').toArray()
    const pick = view.id === 'inbox' ? newestInFolder : newestUnreadInFolder
    const lists = await Promise.all(inboxes.map((f) => pick(db, f.id, limit)))
    if (view.id === 'unread' && keep.length) {
      const inboxIds = new Set(inboxes.map((f) => f.id))
      const seen = new Set(lists.flat().map((m) => m.id))
      const kept = (await db.messages.bulkGet(keep)).filter(
        (m) => m && inboxIds.has(m.folderId) && !seen.has(m.id),
      )
      lists.push(kept)
    }
    return mergeByDate(lists, limit)
  }

  if (view.id === 'flagged') {
    const excluded = new Set(
      (await db.folders.toArray())
        .filter((f) => FLAGGED_EXCLUDED_ROLES.has(f.role))
        .map((f) => f.id),
    )
    const rows = await db.messages.where('flagged').equals(1).toArray()
    return rows
      .filter((m) => !excluded.has(m.folderId))
      .sort(compareByDateDesc)
      .slice(0, limit)
  }
  return []
}

/**
 * Unread and total counts for each smart view, from the folder counters.
 *
 * @param {object[]} folders All folders.
 * @param {number} flaggedCount Flagged messages outside Trash and Junk.
 */
export function smartCounts(folders, flaggedCount = 0) {
  const inboxes = folders.filter((f) => f.role === 'inbox')
  const unread = inboxes.reduce((sum, f) => sum + (f.unread || 0), 0)
  return { inbox: unread, unread, flagged: flaggedCount }
}

// ── Local writes ─────────────────────────────────────────────────────────

/**
 * Mark messages read or unread in the cache, adjusting each folder's unread
 * counter in the same transaction so the sidebar and the list never disagree.
 *
 * Server write-back is the action queue's job (it calls this optimistically
 * and again on rollback); this function only touches local state.
 *
 * @param {import('dexie').Dexie} db
 * @param {string[]} ids Local message ids.
 * @param {boolean} seen
 * @returns {Promise<number>} How many messages actually changed.
 */
export function setSeen(db, ids, seen) {
  const unread = seen ? 0 : 1
  return db.transaction('rw', db.messages, db.folders, async () => {
    const rows = (await db.messages.bulkGet(ids)).filter((m) => m && m.unread !== unread)
    if (rows.length === 0) return 0
    const deltas = new Map()
    for (const m of rows) {
      m.unread = unread
      deltas.set(m.folderId, (deltas.get(m.folderId) ?? 0) + (seen ? -1 : 1))
    }
    await db.messages.bulkPut(rows)
    for (const [folderId, delta] of deltas) {
      await db.folders
        .where('id')
        .equals(folderId)
        .modify((f) => {
          f.unread = Math.max(0, (f.unread || 0) + delta)
        })
    }
    return rows.length
  })
}

/**
 * Flag or unflag messages in the cache.
 *
 * @param {import('dexie').Dexie} db
 * @param {string[]} ids
 * @param {boolean} flagged
 */
export function setFlagged(db, ids, flagged) {
  return db.messages
    .where('id')
    .anyOf(ids)
    .modify((m) => {
      m.flagged = flagged ? 1 : 0
    })
}
