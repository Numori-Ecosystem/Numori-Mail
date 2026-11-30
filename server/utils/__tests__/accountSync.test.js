import { describe, it, expect } from 'vitest'
import { isEncryptedPayload, mergeAccounts, validateSyncBody, LIMITS } from '../accountSync.js'

const sealed = (n = 1) => JSON.stringify({ iv: `iv${n}`, ct: `ct${n}` })
const store = (accounts = {}, deletions = {}) => ({
  accounts: new Map(
    Object.entries(accounts).map(([id, [changedAt, payload]]) => [id, { changedAt, payload }]),
  ),
  deletions: new Map(Object.entries(deletions)),
})

describe('validateSyncBody', () => {
  it('accepts encrypted accounts and deletions, and drops anything else', () => {
    const result = validateSyncBody({
      accounts: [{ clientId: 'a-1', changedAt: 1000, payload: sealed(), extra: 'x' }],
      deletions: [{ clientId: 'b_2', deletedAt: 2000, note: 'y' }],
    })
    expect(result).toEqual({
      accounts: [{ clientId: 'a-1', changedAt: 1000, payload: sealed() }],
      deletions: [{ clientId: 'b_2', deletedAt: 2000 }],
    })
  })

  it('refuses plaintext, bad ids, bad times, duplicates and oversize', () => {
    const bad = [
      {
        accounts: [
          {
            clientId: 'a',
            changedAt: 1,
            payload: JSON.stringify({ host: 'imap.example.org', password: 'x' }),
          },
        ],
      },
      { accounts: [{ clientId: 'a', changedAt: 1, payload: 'plain text' }] },
      { accounts: [{ clientId: '../a', changedAt: 1, payload: sealed() }] },
      { accounts: [{ clientId: 'a', changedAt: -1, payload: sealed() }] },
      { accounts: [{ clientId: 'a', changedAt: 1.5, payload: sealed() }] },
      {
        accounts: [
          { clientId: 'a', changedAt: 1, payload: sealed() },
          { clientId: 'a', changedAt: 2, payload: sealed() },
        ],
      },
      {
        accounts: [
          {
            clientId: 'a',
            changedAt: 1,
            payload: JSON.stringify({ iv: 'x', ct: 'y'.repeat(LIMITS.payloadBytes) }),
          },
        ],
      },
      { deletions: [{ clientId: 'a' }] },
      { accounts: 'nope' },
    ]
    for (const body of bad) expect(validateSyncBody(body).error).toBeTruthy()
    expect(isEncryptedPayload(sealed())).toBe(true)
  })
})

describe('mergeAccounts', () => {
  it('stores new accounts and keeps the newer copy of known ones', () => {
    const stored = store({ a: [100, sealed(1)], b: [300, sealed(2)] })
    const { upserts, removals } = mergeAccounts(stored, {
      accounts: [
        { clientId: 'a', changedAt: 200, payload: sealed(3) }, // newer: replaces
        { clientId: 'b', changedAt: 250, payload: sealed(4) }, // older: ignored
        { clientId: 'c', changedAt: 50, payload: sealed(5) }, // new
      ],
      deletions: [],
    })
    expect(upserts.map((u) => u.clientId).sort()).toEqual(['a', 'c'])
    expect(removals).toEqual([])
  })

  it('a deletion removes the account and is remembered', () => {
    const stored = store({ a: [100, sealed()] })
    const { upserts, removals, tombstones } = mergeAccounts(stored, {
      accounts: [],
      deletions: [{ clientId: 'a', deletedAt: 150 }],
    })
    expect(removals).toEqual(['a'])
    expect(tombstones).toEqual([{ clientId: 'a', deletedAt: 150 }])
    expect(upserts).toEqual([])
  })

  it('an offline device cannot bring a deleted account back with an older copy', () => {
    const stored = store({}, { a: 150 })
    const { upserts } = mergeAccounts(stored, {
      accounts: [{ clientId: 'a', changedAt: 100, payload: sealed() }],
      deletions: [],
    })
    expect(upserts).toEqual([])
  })

  it('an account changed after its deletion comes back', () => {
    const stored = store({}, { a: 150 })
    const { upserts } = mergeAccounts(stored, {
      accounts: [{ clientId: 'a', changedAt: 200, payload: sealed() }],
      deletions: [],
    })
    expect(upserts.map((u) => u.clientId)).toEqual(['a'])
  })

  it('a deletion older than the stored change is ignored for the account, kept as a tombstone', () => {
    const stored = store({ a: [300, sealed()] })
    const { removals, tombstones } = mergeAccounts(stored, {
      accounts: [],
      deletions: [{ clientId: 'a', deletedAt: 200 }],
    })
    expect(removals).toEqual([])
    expect(tombstones).toEqual([{ clientId: 'a', deletedAt: 200 }])
  })

  it('the same sync twice changes nothing the second time', () => {
    const incoming = {
      accounts: [{ clientId: 'a', changedAt: 100, payload: sealed() }],
      deletions: [],
    }
    const first = mergeAccounts(store(), incoming)
    expect(first.upserts).toHaveLength(1)
    const second = mergeAccounts(store({ a: [100, sealed()] }), incoming)
    expect(second).toEqual({ upserts: [], removals: [], tombstones: [] })
  })
})
