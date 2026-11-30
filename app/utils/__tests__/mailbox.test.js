import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createDb, folderKey } from '~/db.js'
import { buildFixtures, clearFixtures, seedFixtures } from '../fixtures.js'
import {
  mergeByDate,
  parseViewKey,
  queryView,
  setFlagged,
  setSeen,
  smartCounts,
  viewKey,
} from '../mailbox.js'

const NOW = new Date(2026, 10, 30, 15, 0).getTime()
let db
let n = 0

beforeEach(async () => {
  db = createDb(`test-mailbox-${++n}`)
  await seedFixtures(db, { now: NOW })
})

afterEach(async () => {
  await db.delete()
})

describe('view keys', () => {
  it('round-trip', () => {
    for (const view of [
      { type: 'smart', id: 'inbox' },
      { type: 'smart', id: 'flagged' },
      { type: 'folder', folderId: 'acc:Projects%2FAtlas' },
    ]) {
      expect(parseViewKey(viewKey(view))).toEqual(view)
    }
  })
  it('reject nonsense', () => {
    expect(parseViewKey('smart:everything')).toBeNull()
    expect(parseViewKey('folder:')).toBeNull()
    expect(parseViewKey(42)).toBeNull()
  })
})

describe('mergeByDate', () => {
  it('interleaves sorted lists and keeps the newest', () => {
    const a = [
      { id: 'a2', date: 50 },
      { id: 'a1', date: 10 },
    ]
    const b = [
      { id: 'b2', date: 40 },
      { id: 'b1', date: 30 },
    ]
    expect(mergeByDate([a, b], 3).map((m) => m.id)).toEqual(['a2', 'b2', 'b1'])
  })
})

describe('fixtures', () => {
  it('are deterministic', () => {
    const one = buildFixtures({ now: NOW })
    const two = buildFixtures({ now: NOW })
    expect(two.messages.map((m) => m.subject)).toEqual(one.messages.map((m) => m.subject))
  })
  it('keep folder counters consistent with the messages', async () => {
    for (const folder of await db.folders.toArray()) {
      const unread = await db.messages.where('[folderId+unread]').equals([folder.id, 1]).count()
      const total = await db.messages.where('folderId').equals(folder.id).count()
      expect(unread, folder.path).toBe(folder.unread)
      expect(total, folder.path).toBe(folder.total)
    }
  })
  it('are dated in the past and use reserved domains only', async () => {
    const messages = await db.messages.toArray()
    expect(messages.every((m) => m.date <= NOW)).toBe(true)
    const domains = new Set(
      messages.flatMap((m) => [m.from, ...m.to]).map((a) => a.address.split('@')[1]),
    )
    for (const domain of domains) expect(domain).toMatch(/(^|\.)example(\.(com|net|org))?$/)
  })
  it('clear without touching real accounts', async () => {
    await db.accounts.put({ id: 'real', name: 'Real', sortOrder: 9 })
    await clearFixtures(db)
    expect((await db.accounts.toArray()).map((a) => a.id)).toEqual(['real'])
    expect(await db.messages.count()).toBe(0)
  })
})

describe('queryView', () => {
  it('lists one folder newest first, limited', async () => {
    const folderId = folderKey('sample-work', 'INBOX')
    const rows = await queryView(db, { type: 'folder', folderId }, { limit: 50 })
    expect(rows).toHaveLength(50)
    expect(rows.every((m) => m.folderId === folderId)).toBe(true)
    expect(rows.every((m, i) => i === 0 || rows[i - 1].date >= m.date)).toBe(true)
  })

  it('merges every inbox for the unified view', async () => {
    const rows = await queryView(db, { type: 'smart', id: 'inbox' }, { limit: 1000 })
    expect(new Set(rows.map((m) => m.accountId))).toEqual(
      new Set(['sample-personal', 'sample-work']),
    )
    expect(rows).toHaveLength(140 + 320)
    expect(rows.every((m, i) => i === 0 || rows[i - 1].date >= m.date)).toBe(true)
  })

  it('pages the unified view exactly', async () => {
    const all = await queryView(db, { type: 'smart', id: 'inbox' }, { limit: 1000 })
    const page = await queryView(db, { type: 'smart', id: 'inbox' }, { limit: 30 })
    expect(page.map((m) => m.id)).toEqual(all.slice(0, 30).map((m) => m.id))
  })

  it('shows only unread inbox mail in the unread view', async () => {
    const rows = await queryView(db, { type: 'smart', id: 'unread' }, { limit: 1000 })
    const folders = await db.folders.toArray()
    expect(rows.length).toBe(smartCounts(folders).unread)
    expect(rows.every((m) => m.unread === 1)).toBe(true)
  })

  it('keeps an opened message in the unread view once read', async () => {
    const [first] = await queryView(db, { type: 'smart', id: 'unread' }, { limit: 5 })
    await setSeen(db, [first.id], true)
    const without = await queryView(db, { type: 'smart', id: 'unread' }, { limit: 1000 })
    const withKeep = await queryView(
      db,
      { type: 'smart', id: 'unread' },
      { limit: 1000, keep: [first.id] },
    )
    expect(without.some((m) => m.id === first.id)).toBe(false)
    expect(withKeep[0].id).toBe(first.id)
    expect(withKeep).toHaveLength(without.length + 1)
  })

  it('leaves Trash and Junk out of the flagged view', async () => {
    const trash = folderKey('sample-personal', 'Trash')
    const [inTrash] = await db.messages.where('folderId').equals(trash).limit(1).toArray()
    await setFlagged(db, [inTrash.id], true)
    const rows = await queryView(db, { type: 'smart', id: 'flagged' }, { limit: 1000 })
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some((m) => m.id === inTrash.id)).toBe(false)
    expect(rows.every((m) => m.flagged === 1)).toBe(true)
  })
})

describe('setSeen', () => {
  it('updates messages and the folder counter together', async () => {
    const folderId = folderKey('sample-work', 'INBOX')
    const before = (await db.folders.get(folderId)).unread
    const unread = await db.messages
      .where('[folderId+unread]')
      .equals([folderId, 1])
      .limit(3)
      .toArray()
    const changed = await setSeen(
      db,
      unread.map((m) => m.id),
      true,
    )
    expect(changed).toBe(3)
    expect((await db.folders.get(folderId)).unread).toBe(before - 3)
    // Repeating is a no-op, so the counter cannot drift.
    expect(
      await setSeen(
        db,
        unread.map((m) => m.id),
        true,
      ),
    ).toBe(0)
    expect((await db.folders.get(folderId)).unread).toBe(before - 3)
    await setSeen(db, [unread[0].id], false)
    expect((await db.folders.get(folderId)).unread).toBe(before - 2)
  })
})
