import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createDb, folderKey, messageKey } from '~/db.js'
import { createAccountSync, INITIAL_WINDOW } from '../sync.js'
import { createMockServer, createMockTransport } from '../transports/mock.js'
import { sampleMessage } from './contract.js'

let db
let server
let transport
let other
let sync
let n = 0
const account = { id: 'acc', name: 'Test' }
const inbox = folderKey('acc', 'INBOX')

const rows = () => db.messages.where('folderId').equals(inbox).toArray()

beforeEach(async () => {
  db = createDb(`test-sync-${++n}`)
  server = createMockServer()
  transport = createMockTransport(server, { username: 'user', password: 'password' })
  other = createMockTransport(server, { username: 'user', password: 'password' })
  await transport.connect()
  await other.connect()
  sync = createAccountSync({ db, account, transport })
  await sync.syncFolders()
})

afterEach(async () => {
  await db.delete()
})

describe('syncFolders', () => {
  it('caches folders with roles and parents', async () => {
    const folders = await db.folders.toArray()
    const roles = Object.fromEntries(folders.map((f) => [f.path, f.role]))
    expect(roles).toMatchObject({ INBOX: 'inbox', Sent: 'sent', Trash: 'trash', Drafts: 'drafts' })
  })

  it('drops folders deleted on the server, with their messages', async () => {
    server.deliver('Archive', sampleMessage(1))
    await sync.syncFolder('Archive')
    expect(await db.messages.count()).toBe(1)
    await other.deleteFolder('Archive')
    await sync.syncFolders()
    expect(await db.folders.get(folderKey('acc', 'Archive'))).toBeUndefined()
    expect(await db.messages.count()).toBe(0)
  })

  it('keeps counters across a folder refresh', async () => {
    server.deliver('INBOX', sampleMessage(1))
    await sync.syncFolder('INBOX')
    await sync.syncFolders()
    expect((await db.folders.get(inbox)).total).toBe(1)
  })
})

describe('syncFolder', () => {
  it('fetches the newest window first, then only new mail', async () => {
    for (let i = 0; i < INITIAL_WINDOW + 20; i++) server.deliver('INBOX', sampleMessage(i))
    let result = await sync.syncFolder('INBOX')
    expect(result.added).toBe(INITIAL_WINDOW)
    expect(result.firstSync).toBe(true)
    expect((await rows()).map((r) => r.uid).sort((a, b) => a - b)[0]).toBe(21)
    server.deliver('INBOX', sampleMessage(9000))
    result = await sync.syncFolder('INBOX')
    expect(result).toMatchObject({ added: 1, updated: 0, removed: 0, firstSync: false })
    expect(result.newIds).toHaveLength(1)
    expect((await db.messages.get(result.newIds[0])).uid).toBe(INITIAL_WINDOW + 21)
    const folder = await db.folders.get(inbox)
    expect(folder.total).toBe(INITIAL_WINDOW + 21)
    expect(folder.unread).toBe(INITIAL_WINDOW + 21)
  })

  it('stores envelope fields and previews', async () => {
    server.deliver('INBOX', sampleMessage(7))
    await sync.syncFolder('INBOX')
    const [row] = await rows()
    expect(row).toMatchObject({
      id: messageKey(inbox, 1),
      subject: 'Contract message 7',
      unread: 1,
      flagged: 0,
      from: { name: 'Sender 7', address: 'sender7@example.com' },
    })
    expect(row.snippet).toContain('Needle-7')
  })

  it('picks up flag changes made by another client', async () => {
    server.deliver('INBOX', sampleMessage(1))
    server.deliver('INBOX', sampleMessage(2))
    await sync.syncFolder('INBOX')
    await other.setFlags('INBOX', [1], { add: ['\\Seen', '\\Flagged'] })
    const result = await sync.syncFolder('INBOX')
    expect(result.updated).toBe(1)
    const row = await db.messages.get(messageKey(inbox, 1))
    expect(row).toMatchObject({ unread: 0, flagged: 1 })
    expect((await db.folders.get(inbox)).unread).toBe(1)
  })

  it('removes messages expunged elsewhere', async () => {
    for (let i = 0; i < 3; i++) server.deliver('INBOX', sampleMessage(i))
    await sync.syncFolder('INBOX')
    await other.remove('INBOX', [2])
    const result = await sync.syncFolder('INBOX')
    expect(result.removed).toBe(1)
    expect((await rows()).map((r) => r.uid).sort()).toEqual([1, 3])
  })

  it('notices an expunge even when new mail arrived at the same time', async () => {
    for (let i = 0; i < 3; i++) server.deliver('INBOX', sampleMessage(i))
    await sync.syncFolder('INBOX')
    await other.remove('INBOX', [1, 2])
    server.deliver('INBOX', sampleMessage(10))
    const result = await sync.syncFolder('INBOX')
    expect(result).toMatchObject({ added: 1, removed: 2 })
  })

  it('starts over when UIDVALIDITY changes', async () => {
    for (let i = 0; i < 3; i++) server.deliver('INBOX', sampleMessage(i))
    await sync.syncFolder('INBOX')
    await sync.fetchBody(messageKey(inbox, 1))
    server.resetUidValidity('INBOX')
    server.deliver('INBOX', sampleMessage(99))
    await sync.syncFolder('INBOX')
    const list = await rows()
    expect(list).toHaveLength(4)
    expect(await db.bodies.count()).toBe(0)
  })

  it('works without CONDSTORE by comparing flags of cached messages', async () => {
    transport.capabilities.condstore = false
    server.deliver('INBOX', sampleMessage(1))
    await sync.syncFolder('INBOX')
    await other.setFlags('INBOX', [1], { add: ['\\Seen'] })
    await sync.syncFolder('INBOX')
    expect((await db.messages.get(messageKey(inbox, 1))).unread).toBe(0)
  })

  it('works without ordered UIDs (POP3, JMAP)', async () => {
    transport.capabilities.orderedUids = false
    server.deliver('INBOX', sampleMessage(1))
    await sync.syncFolder('INBOX')
    server.deliver('INBOX', sampleMessage(2))
    await other.remove('INBOX', [1])
    const result = await sync.syncFolder('INBOX')
    expect(result).toMatchObject({ added: 1, removed: 1 })
  })
})

describe('loadOlder', () => {
  it('fetches the page below the cached window, then stops at the start', async () => {
    for (let i = 0; i < INITIAL_WINDOW + 250; i++) server.deliver('INBOX', sampleMessage(i))
    await sync.syncFolder('INBOX')
    expect(await sync.loadOlder('INBOX', 200)).toBe(200)
    expect(await sync.loadOlder('INBOX', 200)).toBe(50)
    expect(await sync.loadOlder('INBOX', 200)).toBe(0)
    const uids = (await rows()).map((r) => r.uid)
    expect(new Set(uids).size).toBe(INITIAL_WINDOW + 250)
    expect(Math.min(...uids)).toBe(1)
  })
})

describe('prefetchBodies', () => {
  it('downloads the newest bodies once, skipping large messages', async () => {
    for (let i = 0; i < 5; i++) server.deliver('INBOX', sampleMessage(i))
    server.deliver('INBOX', sampleMessage(99, { text: 'x'.repeat(4000) }))
    await sync.syncFolder('INBOX')
    expect(await sync.prefetchBodies('INBOX', { limit: 10, maxSize: 3000 })).toBe(5)
    expect(await db.bodies.count()).toBe(5)
    expect(await sync.prefetchBodies('INBOX', { limit: 10, maxSize: 3000 })).toBe(0)
  })
})

describe('fetchBody', () => {
  it('caches the parsed body and raw bytes', async () => {
    server.deliver('INBOX', sampleMessage(5, { html: '<p>Hello <b>there</b></p>' }))
    await sync.syncFolder('INBOX')
    const body = await sync.fetchBody(messageKey(inbox, 1))
    expect(body.text).toContain('Needle-5')
    expect(body.html).toContain('<b>there</b>')
    expect(body.raw).toBeInstanceOf(Uint8Array)
    expect(await db.bodies.get(messageKey(inbox, 1))).toBeTruthy()
  })
})
