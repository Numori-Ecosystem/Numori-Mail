import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import { createDb, folderKey } from '~/db.js'
import {
  fold,
  foldersFor,
  isEmptyQuery,
  matches,
  parseQuery,
  searchLocal,
  serverCriteria,
} from '../search.js'
import { createAccountSync } from '../sync.js'
import { createMockServer, createMockTransport } from '../transports/mock.js'
import { buildMessage } from '../mime/build.js'

const message = (extra = {}) => ({
  id: 'm',
  subject: 'Quarterly report for José',
  from: { name: 'Ana Silva', address: 'ana@example.com' },
  to: [{ name: 'Sam', address: 'sam@example.org' }],
  cc: [],
  snippet: 'The figures are attached',
  date: new Date(2026, 2, 10).getTime(),
  unread: 1,
  flagged: 0,
  hasAttachments: 1,
  ...extra,
})

describe('parseQuery', () => {
  it('reads words, phrases and operators', () => {
    const q = parseQuery(
      'invoice "next week" from:ana to:sam subject:budget has:attachment is:unread -draft in:sent',
    )
    expect(q.text).toEqual(['invoice', 'next week'])
    expect(q.exclude).toEqual(['draft'])
    expect(q.from).toEqual(['ana'])
    expect(q.to).toEqual(['sam'])
    expect(q.subject).toEqual(['budget'])
    expect(q.attachment).toBe(true)
    expect(q.unread).toBe(true)
    expect(q.folder).toBe('sent')
  })

  it('reads dates and read/flagged states', () => {
    const q = parseQuery('after:2026-01-15 before:2026-03-01 is:read is:flagged')
    expect(q.after).toBe(new Date(2026, 0, 15).getTime())
    expect(q.before).toBe(new Date(2026, 2, 1).getTime())
    expect(q.unread).toBe(false)
    expect(q.flagged).toBe(true)
  })

  it('treats unknown operators and bad dates as text', () => {
    const q = parseQuery('re:lunch 10:30 before:soon')
    expect(q.text).toEqual(['re:lunch', '10:30', 'before:soon'])
    expect(q.before).toBeNull()
  })

  it('ignores case and accents', () => {
    expect(fold('JOSÉ Ñandú')).toBe('jose nandu')
    expect(parseQuery('José').text).toEqual(['jose'])
  })

  it('knows an empty query', () => {
    expect(isEmptyQuery(parseQuery('   '))).toBe(true)
    expect(isEmptyQuery(parseQuery('is:unread'))).toBe(false)
  })
})

describe('matches', () => {
  it('matches every word anywhere, accent-insensitively', () => {
    expect(matches(message(), parseQuery('jose quarterly'))).toBe(true)
    expect(matches(message(), parseQuery('jose missing'))).toBe(false)
    expect(matches(message(), parseQuery('figures'))).toBe(true)
  })

  it('applies operators', () => {
    expect(matches(message(), parseQuery('from:silva to:sam has:attachment is:unread'))).toBe(true)
    expect(matches(message(), parseQuery('from:sam'))).toBe(false)
    expect(matches(message(), parseQuery('is:read'))).toBe(false)
    expect(matches(message(), parseQuery('after:2026-03-11'))).toBe(false)
    expect(matches(message(), parseQuery('before:2026-03-11'))).toBe(true)
    expect(matches(message(), parseQuery('report -figures'))).toBe(false)
  })

  it('searches the downloaded body', () => {
    expect(matches(message(), parseQuery('pineapple'))).toBe(false)
    expect(matches(message(), parseQuery('pineapple'), fold('… a Pineapple …'))).toBe(true)
  })
})

describe('foldersFor', () => {
  const folders = [
    { id: 'i', role: 'inbox', name: 'INBOX', path: 'INBOX' },
    { id: 's', role: 'sent', name: 'Sent', path: 'Sent' },
    { id: 't', role: 'trash', name: 'Trash', path: 'Trash' },
    { id: 'p', role: null, name: 'Projects', path: 'Work/Projects' },
  ]
  it('looks everywhere but Trash and Junk by default', () => {
    expect(foldersFor(parseQuery('x'), folders).map((f) => f.id)).toEqual(['i', 's', 'p'])
  })
  it('in: picks a role or a folder name', () => {
    expect(foldersFor(parseQuery('in:trash'), folders).map((f) => f.id)).toEqual(['t'])
    expect(foldersFor(parseQuery('in:projects'), folders).map((f) => f.id)).toEqual(['p'])
  })
})

describe('serverCriteria', () => {
  it('one text per word or phrase, operators as criteria, exclusions left out', () => {
    const { criteria, texts } = serverCriteria(
      parseQuery('Invoice "next week" from:Ana -draft is:unread after:2026-01-02'),
      'Invoice "next week" from:Ana -draft is:unread after:2026-01-02',
    )
    expect(texts).toEqual(['Invoice', 'next week'])
    expect(criteria).toEqual({ from: 'Ana', unseen: true, since: new Date(2026, 0, 2).getTime() })
  })
})

describe('searching the cache and the server', () => {
  let db
  let n = 0
  let server
  let sync
  const account = { id: 'acc' }

  beforeEach(async () => {
    db = createDb(`test-search-${++n}`)
    server = createMockServer()
    const add = (subject, text, date, extra = {}) =>
      server.deliver(
        'INBOX',
        buildMessage({
          from: { name: 'Ana', address: 'ana@example.com' },
          to: [{ address: 'sam@example.org' }],
          subject,
          text,
          date,
          ...extra,
        }).raw,
      )
    add('Lunch plans', 'Pizza on Friday?', Date.UTC(2026, 0, 5))
    add('Invoice March', 'Total due: 120 EUR', Date.UTC(2026, 2, 1))
    add('Old invoice', 'An ancient pineapple invoice', Date.UTC(2020, 0, 1))
    const transport = createMockTransport(server, { username: 'user', password: 'password' })
    await transport.connect()
    sync = createAccountSync({ db, account, transport })
    await sync.syncFolders()
    await sync.syncFolder('INBOX')
  })

  it('finds by envelope, then by downloaded body', async () => {
    expect((await searchLocal(db, parseQuery('invoice'))).map((m) => m.subject)).toEqual([
      'Invoice March',
      'Old invoice',
    ])
    expect(await searchLocal(db, parseQuery('pizza'))).toHaveLength(1) // from the preview
    expect(await searchLocal(db, parseQuery('friday'))).toHaveLength(1)
  })

  it('the server finds what the cache does not have, and caches it', async () => {
    // Forget the oldest message locally, as if it were outside the synced window.
    const inbox = folderKey('acc', 'INBOX')
    const old = (await db.messages.where('folderId').equals(inbox).toArray()).find(
      (m) => m.subject === 'Old invoice',
    )
    await db.messages.delete(old.id)
    expect(await searchLocal(db, parseQuery('pineapple'))).toHaveLength(0)

    const q = parseQuery('pineapple invoice')
    const ids = await sync.searchFolder('INBOX', serverCriteria(q, 'pineapple invoice'))
    expect(ids).toEqual([old.id])
    expect((await db.messages.get(old.id)).subject).toBe('Old invoice')
    expect((await searchLocal(db, q, { include: ids })).map((m) => m.subject)).toEqual([
      'Old invoice',
    ])
  })

  it('several words must all match on the server', async () => {
    const ids = await sync.searchFolder(
      'INBOX',
      serverCriteria(parseQuery('invoice pizza'), 'invoice pizza'),
    )
    expect(ids).toEqual([])
  })
})
