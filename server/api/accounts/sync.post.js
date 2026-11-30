import { requireAuth } from '../../utils/auth.js'
import { transaction } from '../../utils/db.js'
import { mergeAccounts, validateSyncBody } from '../../utils/accountSync.js'

/**
 * POST /api/accounts/sync — Encrypted mail account settings.
 *
 * Body:     { accounts: [{ clientId, changedAt, payload }], deletions: [{ clientId, deletedAt }] }
 * Response: { accounts: [{ clientId, changedAt, payload }], deletions: [{ clientId, deletedAt }], syncedAt }
 *
 * The device sends everything it has; the server merges (newest wins per
 * account, deletions remembered; see utils/accountSync.js) and answers with
 * the whole merged state. `payload` is ciphertext the server cannot read.
 *
 * One sync at a time per user: the user's row is locked for the merge, so
 * two devices syncing at once cannot both read the old state and overwrite
 * each other.
 */
export default defineEventHandler(async (event) => {
  const auth = await requireAuth(event)
  const changes = validateSyncBody(await readBody(event))
  if (changes.error) throw createError({ statusCode: 400, statusMessage: changes.error })

  return transaction(async (db) => {
    await db.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [auth.userId])
    const [rows, tombstones] = await Promise.all([
      db.query('SELECT client_id, changed_at, payload FROM mail_accounts WHERE user_id = $1', [
        auth.userId,
      ]),
      db.query('SELECT client_id, deleted_at FROM deleted_mail_accounts WHERE user_id = $1', [
        auth.userId,
      ]),
    ])
    const stored = {
      accounts: new Map(
        rows.rows.map((r) => [
          r.client_id,
          { changedAt: Number(r.changed_at), payload: r.payload },
        ]),
      ),
      deletions: new Map(tombstones.rows.map((r) => [r.client_id, Number(r.deleted_at)])),
    }
    const { upserts, removals, tombstones: newTombstones } = mergeAccounts(stored, changes)

    for (const t of newTombstones) {
      await db.query(
        `INSERT INTO deleted_mail_accounts (user_id, client_id, deleted_at) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, client_id) DO UPDATE SET deleted_at = GREATEST(deleted_mail_accounts.deleted_at, EXCLUDED.deleted_at), recorded_at = NOW()`,
        [auth.userId, t.clientId, t.deletedAt],
      )
    }
    if (removals.length) {
      await db.query('DELETE FROM mail_accounts WHERE user_id = $1 AND client_id = ANY($2)', [
        auth.userId,
        removals,
      ])
    }
    for (const a of upserts) {
      await db.query(
        `INSERT INTO mail_accounts (user_id, client_id, payload, changed_at) VALUES ($1, $2, $3, $4)
         ON CONFLICT (user_id, client_id) DO UPDATE SET payload = EXCLUDED.payload, changed_at = EXCLUDED.changed_at, updated_at = NOW()`,
        [auth.userId, a.clientId, a.payload, a.changedAt],
      )
    }

    // Tombstones are kept for 90 days, longer than any device should stay offline.
    await db.query(
      `DELETE FROM deleted_mail_accounts WHERE user_id = $1 AND recorded_at < NOW() - INTERVAL '90 days'`,
      [auth.userId],
    )

    const [accounts, deletions] = await Promise.all([
      db.query(
        'SELECT client_id, changed_at, payload FROM mail_accounts WHERE user_id = $1 ORDER BY client_id',
        [auth.userId],
      ),
      db.query('SELECT client_id, deleted_at FROM deleted_mail_accounts WHERE user_id = $1', [
        auth.userId,
      ]),
    ])
    return {
      accounts: accounts.rows.map((r) => ({
        clientId: r.client_id,
        changedAt: Number(r.changed_at),
        payload: r.payload,
      })),
      deletions: deletions.rows.map((r) => ({
        clientId: r.client_id,
        deletedAt: Number(r.deleted_at),
      })),
      syncedAt: new Date().toISOString(),
    }
  })
})
