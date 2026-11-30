/**
 * The outbox: messages on their way to the server.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * SEND ONCE, THEN TIDY UP
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Pressing Send builds the message and writes it to the `outbox` table. The
 * table is the queue, as for actions: it survives a restart and an offline
 * spell, and each account's messages go in the order they were written.
 *
 * A message waits SEND_DELAY first, so "Undo" can take it back before anyone
 * receives it. After that, sending happens in two steps:
 *
 *   1. `send` over SMTP (or the protocol's equivalent). When the server
 *      accepts it, the row is marked `sent` before anything else happens.
 *   2. Follow-ups: a copy appended to Sent, the server copy of the draft
 *      removed, the original marked as answered. Each is best effort.
 *
 * The split matters because sending is the one action that cannot be
 * repeated safely. If the app closes, or the follow-ups fail, between the two
 * steps, the row is `sent` and only the follow-ups run again; the message is
 * never sent twice.
 *
 * A refusal (bad recipient, message too large, wrong password) is not retried:
 * the row becomes `failed` with the reason, and the user can open it again as
 * a draft. Connection problems retry with backoff.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { MAIL_ERROR_CODES as E } from './errors.js'

/** How long a message waits before it is sent, so it can be recalled. */
export const SEND_DELAY = 5_000

/** Failures after which sending again cannot help without a change. */
const PERMANENT = new Set([
  E.SEND_REJECTED,
  E.AUTH_FAILED,
  E.AUTH_EXPIRED,
  E.QUOTA_EXCEEDED,
  E.UNSUPPORTED,
  E.PROTOCOL_ERROR,
  E.TLS_ERROR,
])

/** Follow-up errors that mean "already gone", which is fine. */
const HARMLESS = new Set([E.MESSAGE_NOT_FOUND, E.FOLDER_NOT_FOUND])

/**
 * @typedef {object} OutboxItem
 * @property {string} id
 * @property {string} accountId
 * @property {string | null} draftId The local draft it came from (kept until sent).
 * @property {Uint8Array} raw The message, without Bcc.
 * @property {{ from: string, to: string[] }} envelope
 * @property {string} messageId
 * @property {string} subject For display.
 * @property {object[]} to For display.
 * @property {string | null} sentPath Where to append a copy, or null.
 * @property {{ path: string, uid: string | number } | null} serverDraft
 * @property {{ path: string, uid: string | number, id: string } | null} answering
 * @property {'waiting' | 'sending' | 'sent' | 'failed'} state
 * @property {number} sendAfter
 * @property {number} attempts
 * @property {string | null} lastError Error code.
 * @property {number} createdAt
 */

/**
 * Put a message in the outbox.
 *
 * @param {import('dexie').Dexie} db
 * @param {Omit<OutboxItem, 'id' | 'state' | 'attempts' | 'lastError' | 'createdAt' | 'sendAfter'>} item
 * @param {object} [options]
 * @param {number} [options.now]
 * @param {number} [options.delay]
 * @returns {Promise<OutboxItem>}
 */
export async function queueMessage(db, item, { now = Date.now(), delay = SEND_DELAY } = {}) {
  const row = {
    ...item,
    id: crypto.randomUUID(),
    state: 'waiting',
    sendAfter: now + delay,
    attempts: 0,
    lastError: null,
    createdAt: now,
  }
  await db.outbox.put(row)
  return row
}

/**
 * Take a message back before it is sent.
 *
 * @param {import('dexie').Dexie} db
 * @param {string} id
 * @returns {Promise<OutboxItem | null>} The item, or null when it is too late.
 */
export function recallMessage(db, id) {
  return db.transaction('rw', db.outbox, async () => {
    const item = await db.outbox.get(id)
    if (!item || (item.state !== 'waiting' && item.state !== 'failed')) return null
    await db.outbox.delete(id)
    return item
  })
}

/**
 * Carries the outbox to the servers.
 *
 * @param {object} options
 * @param {import('dexie').Dexie} options.db
 * @param {(accountId: string, fn: (transport: object) => Promise<any>) => Promise<any>} options.run
 *   Run against an account's live transport; rejects with OFFLINE when it is
 *   not connected.
 * @param {(accountId: string, path: string) => Promise<void>} [options.resync]
 * @param {(item: OutboxItem) => void} [options.onSent]
 * @param {(item: OutboxItem, error: Error) => void} [options.onFailed]
 * @param {() => number} [options.now]
 * @param {(fn: () => void, ms: number) => any} [options.setTimer]
 * @param {(id: any) => void} [options.clearTimer]
 */
export function createOutboxRunner({
  db,
  run,
  resync = async () => {},
  onSent = () => {},
  onFailed = () => {},
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let timer = null
  let working = false
  let again = false

  async function deliver(item) {
    await db.outbox.update(item.id, { state: 'sending' })
    try {
      await run(item.accountId, (transport) => transport.send(item.raw, item.envelope))
    } catch (error) {
      // Not sent: back to waiting (or failed), never left as "sending".
      await db.outbox.update(item.id, { state: 'waiting' })
      throw error
    }
    await db.outbox.update(item.id, { state: 'sent', lastError: null })
    return { ...item, state: 'sent' }
  }

  /** Step 2. Throws only for connection problems, so it can be retried. */
  async function followUp(item) {
    await run(item.accountId, async (transport) => {
      const steps = []
      // JMAP files the sent copy as part of sending.
      const filed = transport.capabilities?.sendStoresCopy === true
      if (item.sentPath && !filed && transport.capabilities?.append !== false) {
        steps.push(() => transport.append(item.sentPath, item.raw, { flags: ['\\Seen'] }))
      }
      if (item.serverDraft) {
        steps.push(() => transport.remove(item.serverDraft.path, [item.serverDraft.uid]))
      }
      if (item.answering) {
        steps.push(() =>
          transport.setFlags(item.answering.path, [item.answering.uid], { add: ['\\Answered'] }),
        )
      }
      for (const step of steps) {
        try {
          await step()
        } catch (error) {
          if (HARMLESS.has(error?.code) || PERMANENT.has(error?.code)) continue
          if (error?.code === E.SERVER_ERROR) continue
          throw error
        }
      }
    })
    await db.transaction('rw', db.outbox, db.drafts, async () => {
      await db.outbox.delete(item.id)
      if (item.draftId) await db.drafts.delete(item.draftId)
    })
    if (item.answering?.id)
      await db.messages.update(item.answering.id, { answered: 1 }).catch(() => {})
    for (const path of [item.sentPath, item.serverDraft?.path].filter(Boolean)) {
      await resync(item.accountId, path).catch(() => {})
    }
  }

  function backoff(attempts) {
    return Math.min(5 * 60_000, 2_000 * 2 ** Math.min(attempts, 8))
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
      const items = await db.outbox.orderBy('createdAt').toArray()
      const blocked = new Set()
      let nextDue = Infinity
      for (let item of items) {
        if (item.state === 'failed' || blocked.has(item.accountId)) continue
        // A message left "sending" by a crash is sent again: a rare duplicate
        // is better than a message silently lost.
        const due = item.state === 'sent' ? (item.nextTry ?? 0) : item.sendAfter
        if (due > now()) {
          blocked.add(item.accountId)
          nextDue = Math.min(nextDue, due)
          continue
        }
        try {
          if (item.state !== 'sent') {
            item = await deliver(item)
            onSent(item)
          }
          await followUp(item)
        } catch (error) {
          const code = error?.code ?? 'UNKNOWN'
          if (item.state !== 'sent' && PERMANENT.has(code)) {
            await db.outbox.update(item.id, { state: 'failed', lastError: code })
            onFailed({ ...item, state: 'failed', lastError: code }, error)
            continue
          }
          const attempts = (item.attempts ?? 0) + 1
          const wait = backoff(attempts)
          await db.outbox.update(item.id, {
            attempts,
            sendAfter: item.state === 'sent' ? item.sendAfter : now() + wait,
            nextTry: now() + wait,
            lastError: code,
          })
          blocked.add(item.accountId)
          nextDue = Math.min(nextDue, now() + wait)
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
    /** Look at the outbox now. */
    poke: () => tick(),
    /** Retry an account's waiting messages now (it reconnected). */
    async retryNow(accountId) {
      await db.outbox
        .where('accountId')
        .equals(accountId)
        .modify((item) => {
          if (item.attempts > 0 && item.state === 'waiting') item.sendAfter = now()
          if (item.state === 'sent') item.nextTry = now()
        })
      return tick()
    },
    stop() {
      clearTimer(timer)
      timer = null
    },
  }
}
