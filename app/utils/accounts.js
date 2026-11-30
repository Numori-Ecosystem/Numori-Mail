/**
 * Account records in the local database.
 *
 * Removing an account removes everything cached for it — folders, messages,
 * bodies and queued outgoing mail — in one transaction, so the UI never sees
 * messages whose account has gone.
 */

/**
 * @param {import('dexie').Dexie} db
 * @param {string} accountId
 */
export function removeAccount(db, accountId) {
  return db.transaction(
    'rw',
    [db.accounts, db.folders, db.messages, db.bodies, db.outbox],
    async () => {
      const ids = await db.messages.where('accountId').equals(accountId).primaryKeys()
      await db.bodies.bulkDelete(ids)
      await db.messages.bulkDelete(ids)
      await db.folders.where('accountId').equals(accountId).delete()
      await db.outbox.where('accountId').equals(accountId).delete()
      await db.accounts.delete(accountId)
    },
  )
}
