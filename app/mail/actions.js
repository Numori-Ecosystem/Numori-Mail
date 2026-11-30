/**
 * Message actions: read/unread, flag, archive, delete, junk, move.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * OPTIMISTIC, QUEUED, UNDOABLE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * An action changes the local cache at once — the list updates the moment a
 * key is pressed — and is written to the `actions` table to be carried to the
 * server. The table is the queue: it survives a restart and an offline spell,
 * and items run in the order they were made, per account.
 *
 * Flag changes run straight away. Moves and deletions wait UNDO_WINDOW first,
 * holding a snapshot of the rows they removed. Undo inside the window simply
 * puts the rows back and deletes the queue item, so the server never sees
 * anything — which is the only kind of undo that works on every protocol
 * (after an IMAP move the message has a new UID nobody may tell us).
 * Flag changes are undone by performing the opposite change (`inverseOf`).
 *
 * When the server refuses an item for good (the message or folder no longer
 * exists), the item is dropped and the folder re-synced, so the cache shows
 * what the server really has. Retryable failures (offline, a dropped
 * connection) keep the item for later.
 *
 * Moves go between folders of one account. A unified-view selection spanning
 * accounts is split per account, each moving to its own Archive, Bin or Junk.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { MAIL_ERROR_CODES as E } from './errors.js'

/** How long a move or deletion waits before it reaches the server. */
export const UNDO_WINDOW = 5_000

/** Flag names, IMAP style. */
const SEEN = '\\Seen'
const FLAGGED = '\\Flagged'

/** Action types and the folder role each moves to. */
const DESTINATION_ROLE = { archive: 'archive', trash: 'trash', junk: 'junk', notJunk: 'inbox' }

/**
 * @typedef {'read' | 'unread' | 'flag' | 'unflag' | 'archive' | 'trash' | 'junk' | 'notJunk' | 'move' | 'destroy'} ActionType
 *   `trash` moves to Bin; `destroy` deletes permanently (from Bin, or where an
 *   account has no Bin); `move` needs `destination` (a folder id).
 */

const randomId = () => crypto.randomUUID()

/**
 * Work out what an action means for these messages: which folders, which
 * destinations, and whether anything stops it.
 *
 * @param {import('dexie').Dexie} db
 * @param {ActionType} type
 * @param {string[]} ids Local message ids.
 * @param {object} [options]
 * @param {string} [options.destination] Folder id, for `move`.
 * @returns {Promise<{ groups: object[], problem: string | null }>}
 *   `problem`: 'noDestination' (the account has no such folder) or
 *   'crossAccount' (a `move` across accounts).
 */
export async function planAction(db, type, ids, { destination } = {}) {
  const messages = (await db.messages.bulkGet(ids)).filter(Boolean)
  const folders = new Map((await db.folders.toArray()).map((f) => [f.id, f]))
  const byFolder = new Map()
  for (const m of messages) {
    if (!byFolder.has(m.folderId)) byFolder.set(m.folderId, [])
    byFolder.get(m.folderId).push(m)
  }

  const groups = []
  for (const [folderId, rows] of byFolder) {
    const folder = folders.get(folderId)
    if (!folder) continue
    const base = { accountId: folder.accountId, folderId, path: folder.path, rows }

    if (type === 'read' || type === 'unread' || type === 'flag' || type === 'unflag') {
      const add = type === 'read' ? [SEEN] : type === 'flag' ? [FLAGGED] : []
      const remove = type === 'unread' ? [SEEN] : type === 'unflag' ? [FLAGGED] : []
      // Only messages whose state actually changes.
      const changing = rows.filter((m) =>
        type === 'read'
          ? m.unread
          : type === 'unread'
            ? !m.unread
            : type === 'flag'
              ? !m.flagged
              : m.flagged,
      )
      if (changing.length)
        groups.push({ ...base, rows: changing, kind: 'flags', change: { add, remove } })
      continue
    }

    if (type === 'destroy') {
      groups.push({ ...base, kind: 'remove' })
      continue
    }

    let target
    if (type === 'move') {
      target = folders.get(destination) ?? null
      if (target && target.accountId !== folder.accountId)
        return { groups: [], problem: 'crossAccount' }
    } else {
      const role = DESTINATION_ROLE[type]
      target =
        [...folders.values()].find((f) => f.accountId === folder.accountId && f.role === role) ??
        null
    }
    // Without a Bin (POP3, some servers), deleting means deleting.
    if (!target && type === 'trash') {
      groups.push({ ...base, kind: 'remove' })
      continue
    }
    if (!target) return { groups: [], problem: 'noDestination' }
    if (target.id === folderId) continue
    groups.push({ ...base, kind: 'move', destinationFolderId: target.id, destination: target.path })
  }
  return { groups, problem: null }
}

/**
 * Apply a plan to the cache and queue it for the server, in one transaction.
 *
 * @param {import('dexie').Dexie} db
 * @param {{ groups: object[] }} plan
 * @param {object} [options]
 * @param {number} [options.now]
 * @param {number} [options.delay] Override the undo window (0 for flags).
 * @returns {Promise<string[]>} The queued action ids, for undo.
 */
export function commitAction(db, plan, { now = Date.now(), delay } = {}) {
  return db.transaction('rw', [db.messages, db.folders, db.actions], async () => {
    const actionIds = []
    for (const group of plan.groups) {
      const ids = group.rows.map((m) => m.id)
      const unreadCount = group.rows.filter((m) => m.unread).length

      if (group.kind === 'flags') {
        const seen = group.change.add.includes(SEEN)
          ? 0
          : group.change.remove.includes(SEEN)
            ? 1
            : null
        const flagged = group.change.add.includes(FLAGGED)
          ? 1
          : group.change.remove.includes(FLAGGED)
            ? 0
            : null
        await db.messages
          .where('id')
          .anyOf(ids)
          .modify((m) => {
            if (seen !== null) m.unread = seen
            if (flagged !== null) m.flagged = flagged
          })
        if (seen !== null) {
          group.unreadDelta = seen === 0 ? -unreadCount : group.rows.length - unreadCount
          await adjustFolder(db, group.folderId, { unread: group.unreadDelta })
        }
      } else {
        await db.messages.bulkDelete(ids)
        await adjustFolder(db, group.folderId, { unread: -unreadCount, total: -group.rows.length })
        if (group.destinationFolderId) {
          await adjustFolder(db, group.destinationFolderId, {
            unread: unreadCount,
            total: group.rows.length,
          })
        }
      }

      const id = randomId()
      actionIds.push(id)
      await db.actions.put({
        id,
        accountId: group.accountId,
        folderId: group.folderId,
        path: group.path,
        kind: group.kind,
        uids: group.rows.map((m) => m.uid),
        ids,
        change: group.change ?? null,
        unreadDelta: group.unreadDelta ?? 0,
        destination: group.destination ?? null,
        destinationFolderId: group.destinationFolderId ?? null,
        // Moves keep what they removed, so undo can put it back.
        snapshot: group.kind === 'flags' ? null : group.rows,
        createdAt: now,
        runAfter: now + (delay ?? (group.kind === 'flags' ? 0 : UNDO_WINDOW)),
        attempts: 0,
        lastError: null,
      })
    }
    return actionIds
  })
}

/** Nudge a folder's cached counters; the next sync replaces them with the server's. */
async function adjustFolder(db, folderId, { unread = 0, total = 0 }) {
  await db.folders
    .where('id')
    .equals(folderId)
    .modify((f) => {
      f.unread = Math.max(0, (f.unread ?? 0) + unread)
      f.total = Math.max(0, (f.total ?? 0) + total)
    })
}

/** The action that reverses a flag action. */
export const inverseOf = (type) =>
  ({ read: 'unread', unread: 'read', flag: 'unflag', unflag: 'flag' })[type] ?? null

/**
 * Undo queued moves and deletions that have not reached the server: the
 * queue items are deleted and the rows put back. One that is already running
 * cannot be recalled and is counted in `tooLate`.
 *
 * @param {import('dexie').Dexie} db
 * @param {string[]} actionIds
 * @returns {Promise<{ undone: number, tooLate: number }>}
 */
export function undoActions(db, actionIds) {
  return db.transaction('rw', [db.messages, db.folders, db.actions], async () => {
    let undone = 0
    let tooLate = 0
    for (const id of actionIds) {
      const item = await db.actions.get(id)
      if (!item || item.running || item.kind === 'flags') {
        tooLate++
        continue
      }
      await db.actions.delete(item.id)
      await db.messages.bulkPut(item.snapshot)
      const unreadCount = item.snapshot.filter((m) => m.unread).length
      await adjustFolder(db, item.folderId, { unread: unreadCount, total: item.snapshot.length })
      if (item.destinationFolderId) {
        await adjustFolder(db, item.destinationFolderId, {
          unread: -unreadCount,
          total: -item.snapshot.length,
        })
      }
      undone++
    }
    return { undone, tooLate }
  })
}

/**
 * What the queue has not yet told the server about one folder: UIDs being
 * moved out, UIDs whose flags are changing, and the counter corrections that
 * follow. Sync applies these on top of what the server reports, so an
 * archived message does not reappear, and counts do not jump back, in the
 * seconds before the server hears.
 *
 * @param {import('dexie').Dexie} db
 * @param {string} folderId
 */
export async function pendingFor(db, folderId) {
  const out = { removed: new Set(), flagged: new Set(), unread: 0, total: 0 }
  for (const item of await db.actions.where('folderId').equals(folderId).toArray()) {
    if (item.kind === 'flags') {
      for (const uid of item.uids) out.flagged.add(String(uid))
      out.unread += item.unreadDelta ?? 0
    } else {
      for (const uid of item.uids) out.removed.add(String(uid))
      out.unread -= item.snapshot.filter((m) => m.unread).length
      out.total -= item.snapshot.length
    }
  }
  for (const item of await db.actions.filter((i) => i.destinationFolderId === folderId).toArray()) {
    out.unread += item.snapshot.filter((m) => m.unread).length
    out.total += item.snapshot.length
  }
  return out
}

/** Errors after which retrying cannot help: drop the action and re-sync. */
const PERMANENT = new Set([
  E.MESSAGE_NOT_FOUND,
  E.FOLDER_NOT_FOUND,
  E.UNSUPPORTED,
  E.PROTOCOL_ERROR,
  E.SERVER_ERROR,
  E.QUOTA_EXCEEDED,
])

/**
 * Carries queued actions to the server.
 *
 * @param {object} options
 * @param {import('dexie').Dexie} options.db
 * @param {(accountId: string, fn: (transport: object) => Promise<any>) => Promise<any>} options.run
 *   Run a function against an account's live transport, in its queue. Rejects
 *   with OFFLINE when the account is not connected.
 * @param {(accountId: string, path: string) => Promise<void>} options.resync
 * @param {(item: object, error: Error) => void} [options.onDropped] An action
 *   the server refused for good.
 * @param {() => number} [options.now]
 * @param {(fn: () => void, ms: number) => any} [options.setTimer]
 * @param {(id: any) => void} [options.clearTimer]
 */
export function createActionRunner({
  db,
  run,
  resync,
  onDropped = () => {},
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let timer = null
  let working = false
  let again = false

  async function execute(item) {
    await db.actions.update(item.id, { running: true })
    await run(item.accountId, async (transport) => {
      if (item.kind === 'flags') {
        await transport.setFlags(item.path, item.uids, item.change)
      } else if (item.kind === 'move') {
        await transport.move(item.path, item.uids, item.destination)
      } else if (item.kind === 'remove') {
        await transport.remove(item.path, item.uids)
      }
    })
    await db.transaction('rw', db.actions, db.bodies, async () => {
      await db.actions.delete(item.id)
      if (item.kind !== 'flags') await db.bodies.bulkDelete(item.ids)
    })
    if (item.destination) await resync(item.accountId, item.destination).catch(() => {})
  }

  async function tick() {
    if (working) {
      again = true
      return
    }
    working = true
    clearTimer(timer)
    timer = null
    try {
      const items = await db.actions.orderBy('createdAt').toArray()
      // An account waits behind its own earliest unfinished item, so its
      // actions reach the server in the order they were made.
      const blocked = new Set()
      let nextDue = Infinity
      for (const item of items) {
        if (blocked.has(item.accountId)) continue
        if (item.runAfter > now()) {
          blocked.add(item.accountId)
          nextDue = Math.min(nextDue, item.runAfter)
          continue
        }
        try {
          await execute(item)
        } catch (error) {
          const code = error?.code
          if (PERMANENT.has(code)) {
            // The server kept the messages where they were, so put them back
            // in the cache too: sync only fetches UIDs it has not seen, and
            // would never bring these back by itself.
            await db.transaction('rw', db.actions, db.messages, db.folders, async () => {
              await db.actions.delete(item.id)
              if (item.snapshot?.length) {
                await db.messages.bulkPut(item.snapshot)
                const unread = item.snapshot.filter((m) => m.unread).length
                await adjustFolder(db, item.folderId, { unread, total: item.snapshot.length })
                if (item.destinationFolderId) {
                  await adjustFolder(db, item.destinationFolderId, {
                    unread: -unread,
                    total: -item.snapshot.length,
                  })
                }
              }
            })
            onDropped(item, error)
            await resync(item.accountId, item.path).catch(() => {})
          } else {
            const attempts = (item.attempts ?? 0) + 1
            const wait = Math.min(5 * 60_000, 2_000 * 2 ** Math.min(attempts, 8))
            await db.actions.update(item.id, {
              running: false,
              attempts,
              runAfter: now() + wait,
              lastError: code ?? 'UNKNOWN',
            })
            blocked.add(item.accountId)
            nextDue = Math.min(nextDue, now() + wait)
          }
        }
      }
      if (nextDue < Infinity) timer = setTimer(tick, Math.max(0, nextDue - now()))
    } finally {
      working = false
      if (again) {
        again = false
        tick()
      }
    }
  }

  return {
    /** Look at the queue now (after a new action, a reconnect, coming online). */
    poke: () => tick(),
    /**
     * Retry everything waiting on a failure now, e.g. when an account
     * reconnects, instead of waiting out its backoff.
     */
    async retryNow(accountId) {
      await db.actions
        .where('accountId')
        .equals(accountId)
        .modify((item) => {
          if (item.attempts > 0) item.runAfter = now()
        })
      return tick()
    },
    stop() {
      clearTimer(timer)
      timer = null
    },
  }
}
