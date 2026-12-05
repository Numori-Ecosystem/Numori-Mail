import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createDb, folderKey } from '~/db.js'
import { createSyncEngine } from '../engine.js'
import { createMockServer, createMockTransport } from '../transports/mock.js'
import { sampleMessage } from './contract.js'

let db
let n = 0
let engine
let servers
let statuses

const until = async (check, timeout = 4000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check()) return true
    await new Promise((r) => setTimeout(r, 20))
  }
  return false
}

const account = (id, extra = {}) => ({
  id,
  name: id,
  protocol: 'mock',
  incoming: {},
  auth: {},
  ...extra,
})

beforeEach(() => {
  db = createDb(`test-engine-${++n}`)
  servers = { a: createMockServer(), b: createMockServer() }
  statuses = {}
  engine = createSyncEngine({
    db,
    createTransport: async (acc) =>
      createMockTransport(servers[acc.id], {
        username: 'user',
        password: acc.auth.password ?? 'password',
      }),
    onStatus: (id, status) => {
      ;(statuses[id] ??= []).push(status.state)
    },
  })
})

afterEach(async () => {
  await engine.stopAll()
  await db.delete()
})

const inboxCount = (id) => db.messages.where('folderId').equals(folderKey(id, 'INBOX')).count()

describe('sync engine', () => {
  it('syncs every account and reports ready', async () => {
    servers.a.deliver('INBOX', sampleMessage(1))
    servers.b.deliver('INBOX', sampleMessage(2))
    servers.b.deliver('Sent', sampleMessage(3))
    await engine.setAccounts([account('a'), account('b')])
    expect(await until(() => statuses.a?.includes('ready') && statuses.b?.includes('ready'))).toBe(
      true,
    )
    expect(await inboxCount('a')).toBe(1)
    expect(await inboxCount('b')).toBe(1)
    expect(await db.messages.where('folderId').equals(folderKey('b', 'Sent')).count()).toBe(1)
  })

  it('pulls in new mail pushed over IDLE', async () => {
    await engine.setAccounts([account('a')])
    await until(() => statuses.a?.includes('ready'))
    servers.a.deliver('INBOX', sampleMessage(10))
    expect(await until(async () => (await inboxCount('a')) === 1)).toBe(true)
  })

  it('stops with an error, and no retry, on bad credentials', async () => {
    await engine.setAccounts([account('a', { auth: { password: 'wrong' } })])
    expect(await until(() => statuses.a?.includes('error'))).toBe(true)
    expect(statuses.a).not.toContain('waiting')
  })

  it('waits and retries when the server is unreachable', async () => {
    servers.a.offline = true
    await engine.setAccounts([account('a')])
    expect(await until(() => statuses.a?.includes('waiting'))).toBe(true)
    servers.a.offline = false
    engine.notifyOnline()
    expect(await until(() => statuses.a?.at(-1) === 'ready')).toBe(true)
  })

  it('reconnects after the connection drops', async () => {
    await engine.setAccounts([account('a')])
    await until(() => statuses.a?.includes('ready'))
    // Dropped while idle: noticed at once, with no operation in flight.
    servers.a.disconnectAll()
    expect(await until(() => statuses.a?.includes('waiting'))).toBe(true)
    servers.a.deliver('INBOX', sampleMessage(11))
    engine.notifyOnline()
    expect(await until(async () => (await inboxCount('a')) === 1)).toBe(true)
  })

  it('checks the servers again when asked (pull to refresh, back to the app)', async () => {
    await engine.setAccounts([account('a')])
    await until(() => statuses.a?.at(-1) === 'ready')
    const before = statuses.a.filter((s) => s === 'syncing').length
    await engine.refreshAll()
    expect(statuses.a.filter((s) => s === 'syncing').length).toBe(before + 1)
    expect(statuses.a.at(-1)).toBe('ready')
  })

  it('tries a refused sign-in again only when the user asks', async () => {
    await engine.setAccounts([account('a', { auth: { password: 'wrong' } })])
    await until(() => statuses.a?.includes('error'))
    const attempts = () => statuses.a.filter((s) => s === 'connecting').length
    const before = attempts()
    await engine.refreshAll()
    expect(attempts()).toBe(before)
    await engine.refreshAll({ user: true })
    expect(await until(() => attempts() === before + 1)).toBe(true)
  })

  it('fetches bodies through the right account', async () => {
    servers.b.deliver('INBOX', sampleMessage(12))
    await engine.setAccounts([account('a'), account('b')])
    await until(() => statuses.b?.includes('ready'))
    const [message] = await db.messages.where('accountId').equals('b').toArray()
    const body = await engine.fetchBody(message.id)
    expect(body.text).toContain('Needle-12')
  })

  it('stops runners for removed accounts', async () => {
    await engine.setAccounts([account('a'), account('b')])
    await until(() => statuses.b?.includes('ready'))
    await engine.setAccounts([account('a')])
    expect(statuses.b.at(-1)).toBe('stopped')
    expect(engine.runner('b')).toBeNull()
  })

  it('watches an open folder for pushes', async () => {
    await engine.setAccounts([account('a')])
    await until(() => statuses.a?.includes('ready'))
    await engine.watchFolder(folderKey('a', 'Archive'))
    servers.a.deliver('Archive', sampleMessage(13))
    expect(
      await until(
        async () =>
          (await db.messages.where('folderId').equals(folderKey('a', 'Archive')).count()) === 1,
      ),
    ).toBe(true)
  })
})

describe('sync engine write-back', () => {
  it('sets flags on the server for cached messages', async () => {
    servers.a.deliver('INBOX', sampleMessage(20))
    await engine.setAccounts([account('a')])
    await until(() => statuses.a?.includes('ready'))
    const [message] = await db.messages.toArray()
    await engine.setFlags([message.id], { add: ['\\Seen', '\\Flagged'] })
    const flags = servers.a.state.folders.get('INBOX').messages.get(message.uid).flags
    expect([...flags].sort()).toEqual(['\\Flagged', '\\Seen'])
  })
})

describe('sync engine: offline reading and paging', () => {
  it('prefetches recent inbox bodies after syncing', async () => {
    for (let i = 0; i < 3; i++) servers.a.deliver('INBOX', sampleMessage(30 + i))
    await engine.setAccounts([account('a')])
    expect(await until(async () => (await db.bodies.count()) === 3)).toBe(true)
  })

  it('prefetches the body of new mail that arrives over IDLE', async () => {
    await engine.setAccounts([account('a')])
    await until(() => statuses.a?.includes('ready'))
    servers.a.deliver('INBOX', sampleMessage(40))
    expect(await until(async () => (await db.bodies.count()) === 1)).toBe(true)
  })

  it('loads older pages for a unified view from every inbox', async () => {
    const { INITIAL_WINDOW } = await import('../sync.js')
    for (let i = 0; i < INITIAL_WINDOW + 10; i++) servers.a.deliver('INBOX', sampleMessage(i))
    for (let i = 0; i < INITIAL_WINDOW + 5; i++) servers.b.deliver('INBOX', sampleMessage(i))
    await engine.setAccounts([account('a'), account('b')])
    await until(() => statuses.a?.includes('ready') && statuses.b?.includes('ready'))
    expect(await engine.loadOlder({ type: 'smart', id: 'inbox' }, 200)).toBe(15)
    expect(await inboxCount('a')).toBe(INITIAL_WINDOW + 10)
  })
})
