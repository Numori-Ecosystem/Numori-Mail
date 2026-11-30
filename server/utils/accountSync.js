/**
 * Merging a device's mail accounts into what the server holds.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE SERVER CANNOT READ WHAT IT MERGES
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Each mail account arrives as `{ clientId, changedAt, payload }`. `payload`
 * is the account (servers, password, identities…) encrypted on the device
 * with a key derived from the user's Numori password (AES-GCM, `{ iv, ct }`;
 * app/utils/crypto.js). The server never has that key. It sees a random id, a
 * timestamp and a size, and merges on those alone:
 *
 *   • newest change wins, per account (`changedAt`, milliseconds);
 *   • a deletion is remembered (a tombstone) so a device that was offline
 *     cannot bring the account back with an older copy;
 *   • an account changed after it was deleted (on another device that had
 *     not heard) comes back: the newer intention wins either way.
 *
 * Every sync returns the whole state — a person has a handful of mail
 * accounts, so there is nothing to page.
 * ═══════════════════════════════════════════════════════════════════════════
 */

/** Limits that keep one user from storing arbitrary data. */
export const LIMITS = { accounts: 100, payloadBytes: 64 * 1024, deletions: 500 }

const CLIENT_ID = /^[A-Za-z0-9_-]{1,64}$/

/** Whether a payload looks like `{ iv, ct }` from crypto.js, within the size limit. */
export function isEncryptedPayload(payload) {
  if (typeof payload !== 'string' || payload.length > LIMITS.payloadBytes) return false
  try {
    const value = JSON.parse(payload)
    return (
      value !== null &&
      typeof value === 'object' &&
      typeof value.iv === 'string' &&
      typeof value.ct === 'string' &&
      Object.keys(value).length === 2
    )
  } catch {
    return false
  }
}

const isTime = (value) => Number.isSafeInteger(value) && value > 0 && value < 32503680000000 // before year 3000

/**
 * Check a request body. Returns the cleaned changes, or an error message.
 *
 * @param {unknown} body
 * @returns {{ accounts: object[], deletions: object[] } | { error: string }}
 */
export function validateSyncBody(body) {
  const accounts = body?.accounts ?? []
  const deletions = body?.deletions ?? []
  if (!Array.isArray(accounts) || !Array.isArray(deletions))
    return { error: 'accounts and deletions must be lists' }
  if (accounts.length > LIMITS.accounts) return { error: `At most ${LIMITS.accounts} accounts` }
  if (deletions.length > LIMITS.deletions) return { error: `At most ${LIMITS.deletions} deletions` }
  const seen = new Set()
  for (const a of accounts) {
    if (
      !a ||
      !CLIENT_ID.test(a.clientId ?? '') ||
      !isTime(a.changedAt) ||
      !isEncryptedPayload(a.payload)
    ) {
      return { error: 'Invalid account' }
    }
    if (seen.has(a.clientId)) return { error: 'Duplicate account' }
    seen.add(a.clientId)
  }
  for (const d of deletions) {
    if (!d || !CLIENT_ID.test(d.clientId ?? '') || !isTime(d.deletedAt))
      return { error: 'Invalid deletion' }
  }
  return {
    accounts: accounts.map(({ clientId, changedAt, payload }) => ({
      clientId,
      changedAt,
      payload,
    })),
    deletions: deletions.map(({ clientId, deletedAt }) => ({ clientId, deletedAt })),
  }
}

/**
 * Merge a device's state into the stored state.
 *
 * @param {{ accounts: Map<string, object>, deletions: Map<string, number> }} stored
 *   clientId → { changedAt, payload }, and clientId → deletedAt.
 * @param {{ accounts: object[], deletions: object[] }} incoming
 * @returns {{ upserts: object[], removals: string[], tombstones: object[] }}
 *   What to write: accounts to insert or replace, accounts to delete, and
 *   tombstones to insert or move later.
 */
export function mergeAccounts(stored, incoming) {
  const accounts = new Map(stored.accounts)
  const deletions = new Map(stored.deletions)
  const upserts = new Map()
  const removals = new Set()
  const tombstones = new Map()

  for (const d of incoming.deletions) {
    const known = deletions.get(d.clientId) ?? 0
    if (d.deletedAt > known) {
      deletions.set(d.clientId, d.deletedAt)
      tombstones.set(d.clientId, { clientId: d.clientId, deletedAt: d.deletedAt })
    }
    const current = accounts.get(d.clientId)
    if (current && current.changedAt <= d.deletedAt) {
      accounts.delete(d.clientId)
      removals.add(d.clientId)
      upserts.delete(d.clientId)
    }
  }

  for (const a of incoming.accounts) {
    const deletedAt = deletions.get(a.clientId) ?? 0
    if (a.changedAt <= deletedAt) continue // deleted later than this copy was made
    const current = accounts.get(a.clientId)
    if (current && current.changedAt >= a.changedAt) continue // ours is as new or newer
    accounts.set(a.clientId, { changedAt: a.changedAt, payload: a.payload })
    upserts.set(a.clientId, a)
    removals.delete(a.clientId)
  }

  return {
    upserts: [...upserts.values()],
    removals: [...removals],
    tombstones: [...tombstones.values()],
  }
}
