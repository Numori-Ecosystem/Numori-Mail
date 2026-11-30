import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { createDb } from '~/db.js'
import { syncAccounts, PENDING_DELETIONS } from '../accountSync.js'
import { removeAccount } from '~/utils/accounts.js'
import { decrypt } from '~/utils/crypto.js'
import { mergeAccounts, validateSyncBody } from '../../../server/utils/accountSync.js'

/** A server that keeps state like server/api/accounts/sync.post.js, with its merge code. */
function fakeServer() {
  const state = { accounts: new Map(), deletions: new Map() }
  const seen = []
  return {
    state,
    seen,
    async send(body) {
      seen.push(JSON.parse(JSON.stringify(body)))
      const changes = validateSyncBody(body)
      if (changes.error) throw new Error(changes.error)
      const { upserts, removals, tombstones } = mergeAccounts(state, changes)
      for (const t of tombstones)
        state.deletions.set(t.clientId, Math.max(state.deletions.get(t.clientId) ?? 0, t.deletedAt))
      for (const id of removals) state.accounts.delete(id)
      for (const a of upserts)
        state.accounts.set(a.clientId, { changedAt: a.changedAt, payload: a.payload })
      return {
        accounts: [...state.accounts].map(([clientId, a]) => ({ clientId, ...a })),
        deletions: [...state.deletions].map(([clientId, deletedAt]) => ({ clientId, deletedAt })),
      }
    },
  }
}

const key = () =>
  crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
const account = (id, extra = {}) => ({
  id,
  name: 'Work',
  email: 'alex@example.org',
  color: 'violet',
  protocol: 'imap',
  incoming: { host: 'imap.example.org', port: 993, security: 'tls', username: 'alex@example.org' },
  outgoing: { host: 'smtp.example.org', port: 465, security: 'tls', username: 'alex@example.org' },
  auth: { method: 'password', password: 'secret-imap-password' },
  identities: [{ id: 'i1', name: 'Alex', email: 'alex@example.org', signature: 'Alex' }],
  sortOrder: 0,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
})

let n = 0
let laptop
let phone
let server
let encKey
const sync = (db) => syncAccounts({ db, encKey, send: server.send })
const tick = () => new Promise((r) => setTimeout(r, 2))

beforeEach(async () => {
  laptop = createDb(`sync-laptop-${++n}`)
  phone = createDb(`sync-phone-${n}`)
  server = fakeServer()
  encKey = await key()
})

describe('encrypted account sync between two devices', () => {
  it('an account added on one device appears on the other', async () => {
    await laptop.accounts.add(account('a1'))
    await sync(laptop)
    const result = await sync(phone)
    expect(result.added).toBe(1)
    const [copy] = await phone.accounts.toArray()
    expect(copy).toMatchObject({
      name: 'Work',
      email: 'alex@example.org',
      auth: { password: 'secret-imap-password' },
    })
  })

  it('the server only ever sees ciphertext', async () => {
    await laptop.accounts.add(account('a1'))
    await sync(laptop)
    const everything =
      JSON.stringify(server.seen) + JSON.stringify([...server.state.accounts.values()])
    for (const secret of ['secret-imap-password', 'alex@example.org', 'imap.example.org', 'Work']) {
      expect(everything).not.toContain(secret)
    }
    const [stored] = server.state.accounts.values()
    expect(JSON.parse(await decrypt(stored.payload, encKey)).auth.password).toBe(
      'secret-imap-password',
    )
  })

  it('a change made on one device reaches the other; the newest change wins', async () => {
    await laptop.accounts.add(account('a1'))
    await sync(laptop)
    await sync(phone)
    await tick()
    await phone.accounts.update('a1', { name: 'Work (renamed)', color: 'teal' })
    await sync(phone)
    await sync(laptop)
    expect(await laptop.accounts.get('a1')).toMatchObject({ name: 'Work (renamed)', color: 'teal' })
  })

  it('a changed password reconnects the account; a rename does not', async () => {
    await laptop.accounts.add(account('a1'))
    await sync(laptop)
    await sync(phone)
    const before = (await laptop.accounts.get('a1')).updatedAt
    await tick()
    await phone.accounts.update('a1', { name: 'Renamed' })
    await sync(phone)
    await sync(laptop)
    expect((await laptop.accounts.get('a1')).updatedAt).toBe(before)
    await tick()
    await phone.accounts.update('a1', { auth: { method: 'password', password: 'new-password' } })
    await sync(phone)
    await sync(laptop)
    const after = await laptop.accounts.get('a1')
    expect(after.auth.password).toBe('new-password')
    expect(after.updatedAt).toBeGreaterThan(before)
  })

  it('removing an account on one device removes it, and its mail, on the other', async () => {
    await laptop.accounts.add(account('a1'))
    await sync(laptop)
    await sync(phone)
    await phone.folders.add({ id: 'a1:INBOX', accountId: 'a1', path: 'INBOX', role: 'inbox' })
    await phone.messages.add({
      id: 'a1:INBOX:1',
      accountId: 'a1',
      folderId: 'a1:INBOX',
      uid: 1,
      date: 1,
    })
    await tick()
    await removeAccount(laptop, 'a1')
    expect((await laptop.appState.get(PENDING_DELETIONS)).value).toHaveLength(1)
    await sync(laptop)
    expect((await laptop.appState.get(PENDING_DELETIONS)).value).toHaveLength(0)
    const result = await sync(phone)
    expect(result.removed).toBe(1)
    expect(await phone.accounts.count()).toBe(0)
    expect(await phone.messages.count()).toBe(0)
  })

  it('a device that was offline cannot bring a removed account back', async () => {
    await laptop.accounts.add(account('a1'))
    await sync(laptop)
    await sync(phone)
    await tick()
    await removeAccount(laptop, 'a1')
    await sync(laptop)
    // The phone has not heard, and syncs its (older) copy.
    await sync(phone)
    expect(await phone.accounts.count()).toBe(0)
    expect(server.state.accounts.size).toBe(0)
  })

  it('the same mailbox added on both devices separately is linked, not duplicated', async () => {
    await laptop.accounts.add(account('laptop-id'))
    await phone.accounts.add(account('phone-id', { name: 'Same box' }))
    await sync(laptop)
    const result = await sync(phone)
    expect(result.linked).toBe(1)
    expect(await phone.accounts.count()).toBe(1)
    // The phone keeps its local id (its cached mail is keyed by it).
    expect((await phone.accounts.toArray())[0]).toMatchObject({
      id: 'phone-id',
      syncId: 'laptop-id',
    })
    expect(server.state.accounts.size).toBe(1)
  })

  it('sample mailboxes are never synced', async () => {
    await laptop.accounts.add(account('sample', { fixture: true }))
    await sync(laptop)
    expect(server.state.accounts.size).toBe(0)
  })

  it('data encrypted with another key is reported, not applied', async () => {
    await laptop.accounts.add(account('a1'))
    await sync(laptop)
    encKey = await key() // as after a password reset elsewhere
    const result = await sync(phone)
    expect(result.unreadable).toBe(1)
    expect(await phone.accounts.count()).toBe(0)
  })
})
