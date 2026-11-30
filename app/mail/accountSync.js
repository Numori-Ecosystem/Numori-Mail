/**
 * Syncing the mail accounts through the Numori account, encrypted.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHAT LEAVES THE DEVICE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * For each mail account: a random id, the time it last changed, and its
 * settings (servers, username, password, trusted certificates, identities,
 * signatures, name, colour) as one AES-GCM ciphertext made with the key
 * derived from the Numori password (app/utils/crypto.js). The key never
 * leaves the device, so the server stores what it cannot read. Mail,
 * folders, contacts and drafts are never synced: each device fetches its own
 * from the mail servers. Sample mailboxes (development) are not synced.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ONE SYNC
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   1. Ask for the server's state (sending nothing yet) and apply what is
 *      newer there: new accounts appear, changed ones update, deleted ones go.
 *      An account this device added on its own that is the same mailbox as
 *      one from another device (same address and server) is linked to it
 *      rather than duplicated.
 *   2. Send this device's accounts and deletions. The server merges (newest
 *      change wins per account; see server/utils/accountSync.js).
 *
 * The account's local `id` (which the cached folders and messages are keyed
 * by) never changes; what it is called on the server is `syncId`.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { decrypt, encrypt } from '~/utils/crypto.js'
import { removeAccount } from '~/utils/accounts.js'

/** Fields that are synced. Everything else on an account row is local. */
export const SYNCED_FIELDS = [
  'name',
  'email',
  'color',
  'protocol',
  'providerId',
  'incoming',
  'outgoing',
  'auth',
  'identities',
  'saveSentCopy',
  'sortOrder',
  'createdAt',
]

/** Changes to these restart the account's connection when they arrive. */
const CONNECTION_FIELDS = ['protocol', 'incoming', 'outgoing', 'auth']

/** appState key of deletions not yet sent. */
export const PENDING_DELETIONS = 'sync.deletions'

export const syncIdOf = (account) => account.syncId ?? account.id

/** Whether an account takes part in sync (development samples do not). */
export const isSyncable = (account) => !account.fixture

const pick = (account) =>
  Object.fromEntries(
    SYNCED_FIELDS.filter((k) => account[k] !== undefined).map((k) => [k, account[k]]),
  )
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** The same mailbox: same address, protocol and incoming server. */
const mailboxKey = (a) =>
  `${a.protocol}|${String(a.email ?? '').toLowerCase()}|${String(a.incoming?.host ?? '').toLowerCase()}`

/**
 * Keep `syncChangedAt` current: set on creation, and moved forward whenever a
 * synced field changes. Installed once per database (db.js).
 *
 * @param {import('dexie').Dexie} db
 * @param {() => number} [now]
 */
export function installChangeTracking(db, now = () => Date.now()) {
  db.accounts.hook('creating', (_key, account) => {
    if (account.syncChangedAt === undefined) account.syncChangedAt = now()
  })
  db.accounts.hook('updating', (modifications) => {
    if ('syncChangedAt' in modifications) return undefined
    const touched = Object.keys(modifications).some((path) =>
      SYNCED_FIELDS.includes(path.split('.')[0]),
    )
    return touched ? { syncChangedAt: now() } : undefined
  })
}

/**
 * Record that an account was removed on this device, for the next sync.
 * Call inside the transaction that removes it.
 */
export async function recordDeletion(db, account, at = Date.now()) {
  if (!isSyncable(account)) return
  const row = await db.appState.get(PENDING_DELETIONS)
  const list = (row?.value ?? []).filter((d) => d.clientId !== syncIdOf(account))
  list.push({ clientId: syncIdOf(account), deletedAt: at })
  await db.appState.put({ key: PENDING_DELETIONS, value: list })
}

/**
 * Apply the server's state to this device.
 *
 * @returns {Promise<{ added: number, updated: number, removed: number, linked: number, unreadable: number }>}
 */
async function applyRemote(db, remote, encKey) {
  const stats = { added: 0, updated: 0, removed: 0, linked: 0, unreadable: 0 }
  const local = (await db.accounts.toArray()).filter(isSyncable)
  const bySyncId = new Map(local.map((a) => [syncIdOf(a), a]))
  const pendingIds = new Set(
    ((await db.appState.get(PENDING_DELETIONS))?.value ?? []).map((d) => d.clientId),
  )

  for (const entry of remote.accounts) {
    if (pendingIds.has(entry.clientId)) continue // removed here; the deletion is about to be sent
    let settings
    try {
      settings = JSON.parse(await decrypt(entry.payload, encKey))
    } catch {
      stats.unreadable++
      continue
    }
    let mine = bySyncId.get(entry.clientId)
    if (!mine) {
      // The same mailbox added on this device independently: link, don't duplicate.
      const twin = local.find(
        (a) =>
          !remote.accounts.some((r) => r.clientId === syncIdOf(a)) &&
          mailboxKey(a) === mailboxKey(settings),
      )
      if (twin) {
        await db.accounts.update(twin.id, {
          syncId: entry.clientId,
          syncChangedAt: twin.syncChangedAt,
        })
        bySyncId.delete(syncIdOf(twin))
        mine = { ...twin, syncId: entry.clientId }
        bySyncId.set(entry.clientId, mine)
        stats.linked++
      }
    }
    if (!mine) {
      await db.accounts.add({
        ...settings,
        id: entry.clientId,
        syncId: entry.clientId,
        syncChangedAt: entry.changedAt,
        updatedAt: Date.now(),
      })
      stats.added++
      continue
    }
    if (entry.changedAt <= (mine.syncChangedAt ?? 0)) continue
    const reconnect = CONNECTION_FIELDS.some((k) => !same(mine[k], settings[k]))
    await db.accounts.update(mine.id, {
      ...settings,
      syncChangedAt: entry.changedAt,
      ...(reconnect ? { updatedAt: Date.now() } : {}),
    })
    stats.updated++
  }

  for (const d of remote.deletions) {
    const mine = bySyncId.get(d.clientId)
    if (mine && (mine.syncChangedAt ?? 0) <= d.deletedAt) {
      await removeAccount(db, mine.id, { record: false })
      stats.removed++
    }
  }
  return stats
}

/**
 * Run one sync.
 *
 * @param {object} options
 * @param {import('dexie').Dexie} options.db
 * @param {CryptoKey} options.encKey
 * @param {(body: object) => Promise<{ accounts: object[], deletions: object[] }>} options.send
 *   POST /api/accounts/sync with the user's session.
 * @returns {Promise<{ added: number, updated: number, removed: number, linked: number, unreadable: number, sent: number }>}
 */
export async function syncAccounts({ db, encKey, send }) {
  // 1. What the server has.
  const before = await send({ accounts: [], deletions: [] })
  const stats = await applyRemote(db, before, encKey)

  // 2. What this device has.
  const deletions = (await db.appState.get(PENDING_DELETIONS))?.value ?? []
  const local = (await db.accounts.toArray()).filter(isSyncable)
  const accounts = await Promise.all(
    local.map(async (a) => ({
      clientId: syncIdOf(a),
      changedAt: a.syncChangedAt ?? a.updatedAt ?? 1,
      payload: await encrypt(JSON.stringify(pick(a)), encKey),
    })),
  )
  const after = await send({ accounts, deletions })
  // Deletions are now the server's to remember.
  const sentIds = new Set(deletions.map((d) => d.clientId))
  const row = await db.appState.get(PENDING_DELETIONS)
  await db.appState.put({
    key: PENDING_DELETIONS,
    value: (row?.value ?? []).filter((d) => !sentIds.has(d.clientId)),
  })

  // Anything that changed on the server between the two requests.
  const late = await applyRemote(db, after, encKey)
  for (const k of ['added', 'updated', 'removed', 'linked']) stats[k] += late[k]
  // The same unreadable entries are seen in both answers; count them once.
  stats.unreadable = Math.max(stats.unreadable, late.unreadable)
  return { ...stats, sent: accounts.length }
}
