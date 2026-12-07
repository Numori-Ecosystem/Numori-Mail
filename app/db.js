/**
 * Numori Mail — Dexie (IndexedDB) local database.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * SCHEMA DESIGN DECISIONS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * This module is the single source of truth for the local schema. It is
 * framework-agnostic — no Vue imports — so the sync engine, the tests and the
 * composables can all use it. Composables import from here, never the reverse.
 *
 * The local database is a CACHE of the user's mail servers plus the app's own
 * settings. The server is the authority for mail: everything in `folders`,
 * `messages` and `bodies` can be thrown away and fetched again.
 *
 * Tables
 * ------
 * • accounts   — One row per configured mailbox: protocol, server settings,
 *                credentials, identities. This is the record that is synced
 *                (encrypted) to the Numori account. Plaintext here, like
 *                Numori Notes' local store; see README "Known security
 *                limitations".
 *
 * • folders    — One row per mailbox folder. `id` is `folderKey(accountId,
 *                path)`. `role` is the special-use role (inbox, sent, …) or
 *                null. `unread` / `total` mirror the server's STATUS and are
 *                kept in step locally when flags change, so the sidebar never
 *                has to count rows.
 *
 * • messages   — Envelope data for list display, one row per message per
 *                folder. `id` is `messageKey(folderId, uid)`. IndexedDB cannot
 *                index booleans, so `unread` and `flagged` are stored as 0/1.
 *                `date` is epoch milliseconds.
 *
 * • bodies     — Parsed message content, keyed by the message's local id.
 *                Kept apart from `messages` so listing a folder never loads
 *                message bodies, and so bodies can be evicted on their own.
 *
 * • drafts     — Messages being written, saved as you type. A copy also goes
 *                to the account's Drafts folder from time to time, so other
 *                devices see it; this table is what the composer edits.
 * • outbox     — Messages on their way to the server. See app/mail/outbox.js.
 * • contacts   — Addresses seen or written to, for recipient suggestions.
 * • keys       — OpenPGP / S/MIME keys, indexed by the addresses they belong
 *                to. Secret keys are stored passphrase-protected. Never
 *                synced to the Numori account. See app/mail/pgp/keyring.js.
 * • actions    — Changes the user made that the server has not confirmed yet
 *                (flags, moves, deletions), in order, so they survive a
 *                restart and an offline spell. See app/mail/actions.js.
 * • preferences, appState — Key/value stores, as in Numori Notes.
 *
 * Adding a new Dexie version
 * --------------------------
 * Bump the version, declare only the tables whose stores change, and chain
 * `.upgrade(tx => …)` for data transforms. Dexie carries the rest forward.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import Dexie from 'dexie'
import { installChangeTracking } from './mail/accountSync.js'

/** Database name. Distinct from Numori Notes' `NumoriDB`. */
export const DB_NAME = 'NumoriMailDB'

/**
 * Create a database instance. The app uses the default export; tests create
 * isolated instances with their own names.
 *
 * @param {string} [name]
 * @returns {Dexie}
 */
export function createDb(name = DB_NAME) {
  const db = new Dexie(name)

  // ── Version 1 — initial schema ──────────────────────────────────────────
  db.version(1).stores({
    accounts: 'id, sortOrder',
    folders: 'id, accountId, [accountId+path], role',
    messages:
      'id, accountId, folderId, [folderId+date], [folderId+unread], [folderId+uid], flagged, date, threadId, messageId',
    bodies: 'id',
    outbox: 'id, accountId, createdAt',
    contacts: 'address, lastUsed',
    keys: 'id, type, fingerprint',
    preferences: 'key',
    appState: 'key',
  })

  // ── Version 2 — the action queue ─────────────────────────────────────────
  db.version(2).stores({
    actions: 'id, accountId, folderId, runAfter, createdAt',
  })

  // ── Version 3 — drafts being written ─────────────────────────────────────
  db.version(3).stores({
    drafts: 'id, accountId, updatedAt',
  })

  // ── Version 4 — keys found by the addresses they belong to ───────────────
  db.version(4).stores({
    keys: 'id, type, fingerprint, *emails',
  })

  // Accounts note when their synced settings last changed (accountSync.js).
  installChangeTracking(db)

  return db
}

// ── Keys ─────────────────────────────────────────────────────────────────

/**
 * Local id of a folder. The path is encoded because IMAP folder names can
 * contain any delimiter, including ':' and '/'.
 *
 * @param {string} accountId
 * @param {string} path
 * @returns {string}
 */
export const folderKey = (accountId, path) => `${accountId}:${encodeURIComponent(path)}`

/**
 * Local id of a message within a folder. `uid` is the IMAP UID, the POP3 UIDL
 * or the JMAP/EWS item id, depending on the protocol.
 *
 * @param {string} folderId
 * @param {string | number} uid
 * @returns {string}
 */
export const messageKey = (folderId, uid) => `${folderId}:${uid}`

const db = createDb()

export default db
