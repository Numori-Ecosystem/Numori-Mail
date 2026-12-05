import { describe, expect, it } from 'vitest'
import {
  MAX_SINGLE,
  RECENT_MS,
  REMEMBER,
  newsworthy,
  notificationKey,
  notificationsFor,
  remember,
} from '../notifications.js'

const now = Date.UTC(2026, 11, 5, 12)
const message = (n, extra = {}) => ({
  id: `a:INBOX:${n}`,
  accountId: 'a',
  messageId: `<${n}@example.net>`,
  from: { name: `Sender ${n}`, address: `s${n}@example.net` },
  subject: `Subject ${n}`,
  date: now - n * 60_000,
  unread: 1,
  ...extra,
})
const t = (key, _values = {}, count) =>
  key === 'notifications.newMail'
    ? `${count} new messages`
    : key === 'list.noSubject'
      ? '(no subject)'
      : key
const base = { role: 'inbox', notified: new Set(), own: new Set(['me@example.net']), now }

describe('what is news', () => {
  it('is unread, recent, in the inbox, from someone else, and not told before', () => {
    const messages = [
      message(1),
      message(2, { unread: 0 }),
      message(3, { from: { address: 'Me@Example.net' } }),
      message(4, { date: now - RECENT_MS - 1 }),
      message(5),
    ]
    const notified = new Set([notificationKey(message(5))])
    expect(newsworthy({ ...base, messages, notified }).map((m) => m.id)).toEqual(['a:INBOX:1'])
    expect(newsworthy({ ...base, messages, role: 'junk' })).toEqual([])
    expect(newsworthy({ ...base, messages, role: 'sent' })).toEqual([])
  })

  it('remembers a message by its Message-ID, so a new UID is not new news', () => {
    expect(notificationKey(message(1))).toBe(notificationKey(message(1, { id: 'a:INBOX:99' })))
    expect(notificationKey(message(1, { messageId: null }))).toBe('a|a:INBOX:1')
  })

  it('keeps the newest keys, without duplicates', () => {
    expect(remember(['x', 'y'], ['y', 'z'])).toEqual(['x', 'y', 'z'])
    const many = Array.from({ length: REMEMBER + 10 }, (_, i) => String(i))
    const kept = remember([], many)
    expect(kept).toHaveLength(REMEMBER)
    expect(kept.at(-1)).toBe(String(REMEMBER + 9))
  })
})

describe('what a notification says', () => {
  const account = { id: 'a', name: 'Work' }

  it('one per message: sender and subject, and the account when there are several', () => {
    const [single] = notificationsFor([message(1)], { account, preview: true, t })
    expect(single).toMatchObject({ title: 'Sender 1', body: 'Subject 1', messageId: 'a:INBOX:1' })
    expect(single.keys).toEqual([notificationKey(message(1))])
    const [named] = notificationsFor([message(1, { subject: '' })], {
      account,
      preview: true,
      t,
      multipleAccounts: true,
    })
    expect(named.body).toBe('(no subject)\nWork')
  })

  it('a summary when there are many, or when previews are off', () => {
    const many = Array.from({ length: MAX_SINGLE + 1 }, (_, i) => message(i + 1))
    expect(notificationsFor(many, { account, preview: true, t })).toEqual([
      {
        id: 'a|summary',
        title: '4 new messages',
        body: '',
        messageId: null,
        accountId: 'a',
        keys: many.map(notificationKey),
      },
    ])
    const [hidden] = notificationsFor([message(1)], { account, preview: false, t })
    expect(hidden).toMatchObject({ title: '1 new messages', messageId: 'a:INBOX:1' })
    expect(JSON.stringify(hidden)).not.toContain('Sender 1')
    expect(JSON.stringify(hidden)).not.toContain('Subject 1')
  })
})
