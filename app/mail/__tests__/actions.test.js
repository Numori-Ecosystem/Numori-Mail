import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createDb, folderKey } from '~/db.js'
import {
  commitAction,
  createActionRunner,
  inverseOf,
  pendingFor,
  planAction,
  undoActions,
  UNDO_WINDOW,
} from '../actions.js'
import { createAccountSync } from '../sync.js'
import { createMockServer, createMockTransport } from '../transports/mock.js'
import { MailError, MAIL_ERROR_CODES as E } from '../errors.js'
import { sampleMessage } from './contract.js'

let db
let n = 0
let servers
let transports
let syncs
let clock
const accounts = ['a', 'b']
const inbox = (acc) => folderKey(acc, 'INBOX')
const folderOf = (acc, path) => folderKey(acc, path)

/** A runner whose time and timers the test controls. */
function runner(extra = {}) {
  const timers = []
  const r = createActionRunner({
    db,
    run: (accountId, fn) => fn(transports[accountId]),
    resync: (accountId, path) => syncs[accountId].syncFolder(path),
    now: () => clock,
    setTimer: (fn, ms) => timers.push({ fn, at: clock + ms }),
    clearTimer: () => {},
    ...extra,
  })
  r.advance = async (ms) => {
    clock += ms
    await r.poke()
  }
  return r
}

beforeEach(async () => {
  db = createDb(`test-actions-${++n}`)
  clock = 1_000_000
  servers = {}
  transports = {}
  syncs = {}
  for (const acc of accounts) {
    servers[acc] = createMockServer()
    for (let i = 0; i < 4; i++) servers[acc].deliver('INBOX', sampleMessage(i))
    transports[acc] = createMockTransport(servers[acc], { username: 'user', password: 'password' })
    await transports[acc].connect()
    syncs[acc] = createAccountSync({ db, account: { id: acc }, transport: transports[acc] })
    await syncs[acc].syncFolders()
    await syncs[acc].syncFolder('INBOX')
  }
})

afterEach(async () => {
  await db.delete()
})

const ids = async (acc, path = 'INBOX') =>
  (await db.messages.where('folderId').equals(folderOf(acc, path)).sortBy('uid')).map((m) => m.id)
const serverFlags = (acc, uid) => [
  ...servers[acc].state.folders.get('INBOX').messages.get(uid).flags,
]
const serverCount = (acc, path) => servers[acc].state.folders.get(path).messages.size

async function act(type, messageIds, options) {
  const plan = await planAction(db, type, messageIds, options)
  return { plan, actionIds: plan.problem ? [] : await commitAction(db, plan, { now: clock }) }
}

describe('flag actions', () => {
  it('apply locally at once, then reach the server', async () => {
    const [first] = await ids('a')
    const r = runner()
    await act('flag', [first])
    expect((await db.messages.get(first)).flagged).toBe(1)
    expect(serverFlags('a', 1)).not.toContain('\\Flagged')
    await r.poke()
    expect(serverFlags('a', 1)).toContain('\\Flagged')
    expect(await db.actions.count()).toBe(0)
  })

  it('keep counters right and skip messages already in that state', async () => {
    const [m1, m2] = await ids('a')
    await act('read', [m1])
    const { plan } = await act('read', [m1, m2])
    expect(plan.groups[0].rows.map((m) => m.id)).toEqual([m2])
    expect((await db.folders.get(inbox('a'))).unread).toBe(2)
  })

  it('are undone by the inverse action', async () => {
    expect(inverseOf('read')).toBe('unread')
    expect(inverseOf('flag')).toBe('unflag')
    expect(inverseOf('archive')).toBeNull()
  })

  it('split across accounts in a unified selection', async () => {
    const r = runner()
    const [a1] = await ids('a')
    const [b1] = await ids('b')
    const { plan } = await act('read', [a1, b1])
    expect(plan.groups.map((g) => g.accountId).sort()).toEqual(['a', 'b'])
    await r.poke()
    expect(serverFlags('a', 1)).toContain('\\Seen')
    expect(serverFlags('b', 1)).toContain('\\Seen')
  })
})

describe('moves', () => {
  it('disappear at once, reach the server after the undo window', async () => {
    const r = runner()
    const [first] = await ids('a')
    await act('archive', [first])
    expect(await db.messages.get(first)).toBeUndefined()
    expect((await db.folders.get(inbox('a'))).total).toBe(3)
    expect((await db.folders.get(folderOf('a', 'Archive'))).total).toBe(1)
    await r.poke()
    expect(serverCount('a', 'Archive')).toBe(0)
    await r.advance(UNDO_WINDOW)
    expect(serverCount('a', 'Archive')).toBe(1)
    expect(serverCount('a', 'INBOX')).toBe(3)
    expect(await db.messages.where('folderId').equals(folderOf('a', 'Archive')).count()).toBe(1)
  })

  it('undo inside the window restores the message and tells the server nothing', async () => {
    const r = runner()
    const [first] = await ids('a')
    const { actionIds } = await act('trash', [first])
    expect(await undoActions(db, actionIds)).toEqual({ undone: 1, tooLate: 0 })
    expect(await db.messages.get(first)).toBeTruthy()
    expect((await db.folders.get(inbox('a'))).total).toBe(4)
    expect((await db.folders.get(folderOf('a', 'Trash'))).total).toBe(0)
    await r.advance(UNDO_WINDOW)
    expect(serverCount('a', 'Trash')).toBe(0)
  })

  it('cannot be undone once sent', async () => {
    const r = runner()
    const [first] = await ids('a')
    const { actionIds } = await act('trash', [first])
    await r.advance(UNDO_WINDOW)
    expect(await undoActions(db, actionIds)).toEqual({ undone: 0, tooLate: 1 })
  })

  it('send each account to its own folder', async () => {
    const r = runner()
    const [a1] = await ids('a')
    const [b1, b2] = await ids('b')
    await act('archive', [a1, b1, b2])
    await r.advance(UNDO_WINDOW)
    expect(serverCount('a', 'Archive')).toBe(1)
    expect(serverCount('b', 'Archive')).toBe(2)
  })

  it('refuse a move across accounts', async () => {
    const [a1] = await ids('a')
    const { plan } = await act('move', [a1], { destination: folderOf('b', 'Archive') })
    expect(plan.problem).toBe('crossAccount')
  })

  it('report an account without the destination folder', async () => {
    servers.a.state.folders.delete('Junk')
    await syncs.a.syncFolders()
    const [a1] = await ids('a')
    const { plan } = await act('junk', [a1])
    expect(plan.problem).toBe('noDestination')
  })

  it('stay hidden from sync while queued', async () => {
    const [first] = await ids('a')
    await act('archive', [first])
    transports.a.capabilities.orderedUids = false
    await syncs.a.syncFolder('INBOX')
    expect(await db.messages.get(first)).toBeUndefined()
    expect((await db.folders.get(inbox('a'))).total).toBe(3)
    expect((await pendingFor(db, inbox('a'))).removed.size).toBe(1)
  })

  it('delete permanently with destroy', async () => {
    const r = runner()
    const [first] = await ids('a')
    await act('destroy', [first])
    await r.advance(UNDO_WINDOW)
    expect(serverCount('a', 'INBOX')).toBe(3)
    expect(serverCount('a', 'Trash')).toBe(0)
  })
})

describe('the runner', () => {
  it('keeps actions while offline and runs them in order once back', async () => {
    let offline = true
    const r = runner({
      run: (accountId, fn) =>
        offline ? Promise.reject(new MailError(E.OFFLINE, 'offline')) : fn(transports[accountId]),
    })
    const [m1, m2] = await ids('a')
    await act('flag', [m1])
    await act('archive', [m2])
    await r.advance(UNDO_WINDOW)
    // The first failed; the second waits behind it rather than overtaking.
    const queued = await db.actions.orderBy('createdAt').toArray()
    expect(queued.map((a) => a.lastError)).toEqual(['OFFLINE', null])
    offline = false
    await r.retryNow('a')
    expect(await db.actions.count()).toBe(0)
    expect(serverFlags('a', 1)).toContain('\\Flagged')
    expect(serverCount('a', 'Archive')).toBe(1)
  })

  it('drops an action the server refuses for good, and resyncs', async () => {
    const dropped = []
    const r = runner({ onDropped: (item) => dropped.push(item.kind) })
    const [first] = await ids('a')
    await act('archive', [first])
    servers.a.state.folders.delete('Archive')
    await r.advance(UNDO_WINDOW)
    expect(dropped).toEqual(['move'])
    expect(await db.actions.count()).toBe(0)
    // The message is still in the inbox on the server, so it comes back.
    expect(await db.messages.get(first)).toBeTruthy()
  })

  it('does not let one account wait on another', async () => {
    const r = runner({
      run: (accountId, fn) =>
        accountId === 'a'
          ? Promise.reject(new MailError(E.CONNECTION_LOST, 'down'))
          : fn(transports[accountId]),
    })
    const [a1] = await ids('a')
    const [b1] = await ids('b')
    await act('flag', [a1])
    await act('flag', [b1])
    await r.poke()
    expect(serverFlags('b', 1)).toContain('\\Flagged')
    expect(await db.actions.count()).toBe(1)
  })
})
