/**
 * Account records in the local database.
 *
 * Removing an account removes everything kept for it — folders, messages,
 * bodies, queued changes, drafts and unsent mail — in one transaction, so the
 * UI never sees messages whose account has gone. Nothing on the server is
 * touched. The removal is also noted for the encrypted account sync, so the
 * user's other devices remove it too (app/mail/accountSync.js).
 */
import { recordDeletion } from '~/mail/accountSync.js'

/**
 * @param {import('dexie').Dexie} db
 * @param {string} accountId
 * @param {object} [options]
 * @param {boolean} [options.record] Note it for sync. False when the removal
 *   itself came from sync.
 */
export function removeAccount(db, accountId, { record = true } = {}) {
  return db.transaction(
    'rw',
    [
      db.accounts,
      db.folders,
      db.messages,
      db.bodies,
      db.outbox,
      db.actions,
      db.drafts,
      db.appState,
    ],
    async () => {
      const account = await db.accounts.get(accountId)
      if (account && record) await recordDeletion(db, account)
      const ids = await db.messages.where('accountId').equals(accountId).primaryKeys()
      await db.bodies.bulkDelete(ids)
      await db.messages.bulkDelete(ids)
      await db.folders.where('accountId').equals(accountId).delete()
      await db.outbox.where('accountId').equals(accountId).delete()
      await db.actions.where('accountId').equals(accountId).delete()
      await db.drafts.where('accountId').equals(accountId).delete()
      await db.accounts.delete(accountId)
    },
  )
}
