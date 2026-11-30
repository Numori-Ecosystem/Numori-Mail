/**
 * Accounts whose server keeps no flags (POP3): read and flagged state lives
 * in the cache, sync never resets it, unread counts come from the cache, and
 * "move to Bin" deletes, since there is no Bin to move to.
 */
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { createDb, folderKey } from '~/db.js'
import { createAccountSync } from '../sync.js'
import { createActionRunner, commitAction, planAction } from '../actions.js'
import { createMockServer, createMockTransport } from '../transports/mock.js'
import { sampleMessage } from './contract.js'

let n = 0
let db
let server
let transport
let sync
const inbox = folderKey('pop', 'INBOX')

/** The mock, presented like a POP3 transport: one folder, no server flags, unordered UIDs. */
function pop3Like(base) {
  return {
    ...base,
    capabilities: {
      ...base.capabilities,
      folders: false,
      orderedUids: false,
      serverFlags: false,
      search: false,
      append: false,
      move: false,
    },
    listFolders: async () => [
      { path: 'INBOX', name: 'Inbox', delimiter: '', specialUse: ['\\Inbox'], selectable: true },
    ],
    status: async (path) => ({ ...(await base.status(path)), unseen: 0 }),
    setFlags: async () => {},
  }
}

beforeEach(async () => {
  db = createDb(`local-flags-${++n}`)
  server = createMockServer()
  for (let i = 0; i < 3; i++) server.deliver('INBOX', sampleMessage(i))
  const base = createMockTransport(server, { username: 'user', password: 'password' })
  await base.connect()
  transport = pop3Like(base)
  sync = createAccountSync({ db, account: { id: 'pop' }, transport })
  await sync.syncFolders()
  await sync.syncFolder('INBOX')
})

describe('accounts without server flags', () => {
  it('counts unread from the cache', async () => {
    expect((await db.folders.get(inbox)).unread).toBe(3)
  })

  it('keeps local read and flagged state through later syncs', async () => {
    const [first] = await db.messages.where('folderId').equals(inbox).toArray()
    await db.messages.update(first.id, { unread: 0, flagged: 1 })
    server.deliver('INBOX', sampleMessage(9))
    const result = await sync.syncFolder('INBOX')
    expect(result.added).toBe(1)
    expect(await db.messages.get(first.id)).toMatchObject({ unread: 0, flagged: 1 })
    expect((await db.folders.get(inbox)).unread).toBe(3) // 2 old unread + 1 new
  })

  it('move to Bin deletes, since there is no Bin', async () => {
    const [first] = await db.messages.where('folderId').equals(inbox).toArray()
    const plan = await planAction(db, 'trash', [first.id])
    expect(plan.problem).toBeNull()
    expect(plan.groups[0].kind).toBe('remove')
    await commitAction(db, plan, { delay: 0 })
    const runner = createActionRunner({
      db,
      run: (_id, fn) => fn(transport),
      resync: (_a, path) => sync.syncFolder(path),
    })
    await runner.poke()
    expect(server._folder('INBOX').messages.size).toBe(2)
    expect(await db.messages.get(first.id)).toBeUndefined()
  })

  it('archive is not offered as possible (no Archive folder)', async () => {
    const [first] = await db.messages.where('folderId').equals(inbox).toArray()
    expect((await planAction(db, 'archive', [first.id])).problem).toBe('noDestination')
  })
})
