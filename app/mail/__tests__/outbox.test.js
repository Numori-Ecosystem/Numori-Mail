// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach } from 'vitest'
import PostalMime from 'postal-mime'
import { createDb, folderKey, messageKey } from '~/db.js'
import { createOutboxRunner, queueMessage, recallMessage, SEND_DELAY } from '../outbox.js'
import {
  blankDraft,
  buildDraft,
  draftFromServer,
  mailtoDraft,
  responseDraft,
  saveDraftToServer,
} from '../drafts.js'
import { rememberContacts, recentCorrespondents, suggestContacts } from '../contacts.js'
import { createAccountSync } from '../sync.js'
import { createMockServer, createMockTransport } from '../transports/mock.js'
import { MailError, MAIL_ERROR_CODES as E } from '../errors.js'
import { sampleMessage } from './contract.js'

let db
let n = 0
let server
let transport
let sync
let clock
const account = {
  id: 'acc',
  name: 'Alex',
  email: 'alex@example.org',
  identities: [{ id: 'id-1', name: 'Alex', email: 'alex@example.org', signature: 'Alex\nNumori' }],
}
const labels = {
  wrote: ({ date, name }) => `On ${date}, ${name} wrote:`,
  forward: {
    heading: 'Forwarded message',
    from: 'From',
    date: 'Date',
    subject: 'Subject',
    to: 'To',
    cc: 'Cc',
  },
}

function makeRunner(extra = {}) {
  const r = createOutboxRunner({
    db,
    run: (_accountId, fn) => fn(transport),
    resync: (_id, path) => sync.syncFolder(path),
    now: () => clock,
    setTimer: () => {},
    clearTimer: () => {},
    ...extra,
  })
  r.advance = async (ms) => {
    clock += ms
    await r.poke()
  }
  return r
}

async function queueDraft(draft, extra = {}) {
  const { raw, messageId } = buildDraft(draft, account, { DOMParser })
  return queueMessage(
    db,
    {
      accountId: account.id,
      draftId: draft.id,
      raw,
      envelope: {
        from: account.email,
        to: [...draft.to, ...draft.cc, ...draft.bcc].map((a) => a.address),
      },
      messageId,
      subject: draft.subject,
      to: draft.to,
      sentPath: 'Sent',
      serverDraft: draft.serverDraft,
      answering: draft.answering,
      ...extra,
    },
    { now: clock },
  )
}

beforeEach(async () => {
  db = createDb(`test-outbox-${++n}`)
  clock = 1_000_000
  server = createMockServer()
  for (let i = 0; i < 3; i++) server.deliver('INBOX', sampleMessage(i))
  transport = createMockTransport(server, { username: 'user', password: 'password' })
  await transport.connect()
  sync = createAccountSync({ db, account, transport })
  await sync.syncFolders()
  for (const path of ['INBOX', 'Sent', 'Drafts']) await sync.syncFolder(path)
})

describe('outbox', () => {
  const draftTo = (address) => ({
    ...blankDraft(account),
    to: [{ name: '', address }],
    subject: 'Hello',
    html: '<p>Hi</p>',
  })

  it('waits for the undo window, sends, files a copy in Sent and forgets the draft', async () => {
    const draft = draftTo('ana@example.com')
    await db.drafts.put(draft)
    const sent = []
    const r = makeRunner({ onSent: (item) => sent.push(item.id) })
    const item = await queueDraft(draft)
    await r.poke()
    expect(server.sent).toHaveLength(0)
    await r.advance(SEND_DELAY)
    expect(server.sent).toHaveLength(1)
    expect(server.sent[0].to).toEqual(['ana@example.com'])
    expect(sent).toEqual([item.id])
    expect(await db.outbox.count()).toBe(0)
    expect(await db.drafts.count()).toBe(0)
    const sentRows = await db.messages.where('folderId').equals(folderKey('acc', 'Sent')).toArray()
    expect(sentRows.map((m) => m.subject)).toEqual(['Hello'])
  })

  it('can be recalled before it is sent, and not after', async () => {
    const r = makeRunner()
    const first = await queueDraft(draftTo('ana@example.com'))
    expect((await recallMessage(db, first.id))?.id).toBe(first.id)
    await r.advance(SEND_DELAY)
    expect(server.sent).toHaveLength(0)

    const second = await queueDraft(draftTo('ben@example.com'))
    await r.advance(SEND_DELAY)
    expect(server.sent).toHaveLength(1)
    expect(await recallMessage(db, second.id)).toBeNull()
  })

  it('a refused message fails without retrying and keeps its draft', async () => {
    const draft = draftTo('not-an-address')
    await db.drafts.put(draft)
    const failed = []
    const r = makeRunner({ onFailed: (item, error) => failed.push(error.code) })
    await queueDraft(draft)
    await r.advance(SEND_DELAY)
    expect(failed).toEqual([E.SEND_REJECTED])
    const [row] = await db.outbox.toArray()
    expect(row.state).toBe('failed')
    expect(row.lastError).toBe(E.SEND_REJECTED)
    expect(await db.drafts.count()).toBe(1)
    await r.advance(60_000)
    expect(failed).toHaveLength(1)
  })

  it('offline waits and retries; it sends once the connection is back', async () => {
    let offline = true
    const r = makeRunner({
      run: (_id, fn) =>
        offline ? Promise.reject(new MailError(E.OFFLINE, 'offline')) : fn(transport),
    })
    await queueDraft(draftTo('ana@example.com'))
    await r.advance(SEND_DELAY)
    const [row] = await db.outbox.toArray()
    expect(row.state).toBe('waiting')
    expect(row.attempts).toBe(1)
    offline = false
    await r.retryNow('acc')
    expect(server.sent).toHaveLength(1)
    expect(await db.outbox.count()).toBe(0)
  })

  it('never sends twice when the follow-ups fail after sending', async () => {
    let appendFails = true
    const flaky = {
      ...transport,
      capabilities: transport.capabilities,
      send: (...args) => transport.send(...args),
      append: (...args) =>
        appendFails
          ? Promise.reject(new MailError(E.CONNECTION_LOST, 'dropped'))
          : transport.append(...args),
      remove: (...args) => transport.remove(...args),
      setFlags: (...args) => transport.setFlags(...args),
    }
    const r = makeRunner({ run: (_id, fn) => fn(flaky) })
    await queueDraft(draftTo('ana@example.com'))
    await r.advance(SEND_DELAY)
    expect(server.sent).toHaveLength(1)
    const [row] = await db.outbox.toArray()
    expect(row.state).toBe('sent')
    appendFails = false
    await r.advance(10 * 60_000)
    expect(server.sent).toHaveLength(1)
    expect(await db.outbox.count()).toBe(0)
    expect(server._folder('Sent').messages.size).toBe(1)
  })

  it('a reply marks the original answered and removes the server draft', async () => {
    const original = (
      await db.messages.where('folderId').equals(folderKey('acc', 'INBOX')).toArray()
    )[0]
    const body = await sync.fetchBody(original.id)
    const draft = await responseDraft({
      account,
      message: original,
      folder: { path: 'INBOX' },
      body,
      mode: 'reply',
      sanitize: (html) => html,
      labels,
    })
    draft.html = '<p>Thanks</p>'
    draft.serverDraft = await saveDraftToServer(transport, draft, account, {
      draftsPath: 'Drafts',
      DOMParser,
    })
    expect(server._folder('Drafts').messages.size).toBe(1)

    const r = makeRunner()
    await queueDraft(draft)
    await r.advance(SEND_DELAY)
    expect(server._folder('Drafts').messages.size).toBe(0)
    const flags = server._folder('INBOX').messages.get(original.uid).flags
    expect(flags.has('\\Answered')).toBe(true)
    expect((await db.messages.get(original.id)).answered).toBe(1)

    const mail = await PostalMime.parse(server.sent[0].raw)
    expect(mail.subject).toBe(`Re: ${original.subject}`)
    expect(mail.inReplyTo).toBe(original.messageId)
    expect(mail.text).toMatch(/^Thanks\n\n-- \nAlex\nNumori\n\nOn .* wrote:\n> Body of message/)
  })
})

describe('drafts', () => {
  it('saving to the server replaces the previous copy', async () => {
    const draft = {
      ...blankDraft(account),
      to: [{ name: '', address: 'ana@example.com' }],
      bcc: [{ name: '', address: 'z@example.com' }],
      subject: 'Draft',
      html: '<p>v1</p>',
    }
    draft.serverDraft = await saveDraftToServer(transport, draft, account, {
      draftsPath: 'Drafts',
      DOMParser,
    })
    draft.html = '<p>v2</p>'
    draft.serverDraft = await saveDraftToServer(transport, draft, account, {
      draftsPath: 'Drafts',
      DOMParser,
    })
    const copies = [...server._folder('Drafts').messages.values()]
    expect(copies).toHaveLength(1)
    expect(copies[0].flags.has('\\Draft')).toBe(true)
    const text = new TextDecoder().decode(copies[0].raw)
    expect(text).toMatch(/^Bcc: z@example.com/m)
    expect(text).toContain('v2')
  })

  it('a draft from the Drafts folder opens with its fields', async () => {
    const draft = {
      ...blankDraft(account),
      to: [{ name: 'Ana', address: 'ana@example.com' }],
      subject: 'Plans',
      html: '<p>Hello <b>there</b></p>',
    }
    await saveDraftToServer(transport, draft, account, { draftsPath: 'Drafts', DOMParser })
    await sync.syncFolder('Drafts')
    const [row] = await db.messages.where('folderId').equals(folderKey('acc', 'Drafts')).toArray()
    const body = await sync.fetchBody(row.id)
    const reopened = await draftFromServer({
      account,
      message: row,
      folder: { path: 'Drafts' },
      body,
      sanitize: (h) => h,
    })
    expect(reopened.to).toEqual([{ name: 'Ana', address: 'ana@example.com' }])
    expect(reopened.subject).toBe('Plans')
    expect(reopened.html).toContain('<b>there</b>')
    expect(reopened.serverDraft).toEqual({ path: 'Drafts', uid: row.uid })
  })

  it('a forward carries the attachments', async () => {
    server.deliver(
      'INBOX',
      sampleMessage(9, {
        attachments: [
          {
            filename: 'plan.pdf',
            contentType: 'application/pdf',
            content: new Uint8Array([1, 2, 3]),
          },
        ],
      }),
    )
    await sync.syncFolder('INBOX')
    const row = await db.messages.get(messageKey(folderKey('acc', 'INBOX'), 4))
    const body = await sync.fetchBody(row.id)
    const draft = await responseDraft({
      account,
      message: row,
      folder: { path: 'INBOX' },
      body,
      mode: 'forward',
      sanitize: (h) => h,
      labels,
    })
    expect(draft.subject).toBe('Fwd: Contract message 9')
    expect(draft.to).toEqual([])
    expect(draft.attachments.map((a) => [a.filename, a.size])).toEqual([['plan.pdf', 3]])
  })

  it('a mailto: link prefills a draft', () => {
    const draft = mailtoDraft(account, 'mailto:ana@example.com?subject=Hi&body=Line%201')
    expect(draft.to[0].address).toBe('ana@example.com')
    expect(draft.subject).toBe('Hi')
    expect(draft.html).toBe('<p>Line 1</p>')
  })

  it('adds the identity signature below the text, unless turned off', async () => {
    const base = {
      ...blankDraft(account),
      to: [{ name: '', address: 'a@example.com' }],
      html: '<p>x</p>',
    }
    const withSig = await PostalMime.parse(buildDraft(base, account, { DOMParser }).raw)
    expect(withSig.text).toBe('x\n\n-- \nAlex\nNumori')
    expect(withSig.html).toContain('numori-signature')
    const without = await PostalMime.parse(
      buildDraft({ ...base, includeSignature: false }, account, { DOMParser }).raw,
    )
    expect(without.text).toBe('x')
  })
})

describe('contacts', () => {
  it('suggests people written to before people who wrote', async () => {
    await rememberContacts(db, [{ name: 'Sam Writer', address: 'sam@example.com' }], { now: 5 })
    await rememberContacts(db, [{ name: 'Sam Writer', address: 'sam@example.com' }], { now: 6 })
    const contacts = await db.contacts.toArray()
    expect(contacts[0].count).toBe(2)
    const correspondents = await recentCorrespondents(db, {
      exclude: new Set(['alex@example.org']),
    })
    expect(correspondents.map((c) => c.address)).toContain('sender1@example.com')
    const out = suggestContacts(
      contacts,
      [
        ...correspondents,
        { address: 'samantha@example.com', name: 'Samantha', count: 9, lastUsed: 9 },
      ],
      'sam',
    )
    expect(out.map((c) => c.address)).toEqual(['sam@example.com', 'samantha@example.com'])
  })

  it('matches names by word and leaves out chosen addresses', () => {
    const list = [
      { address: 'ana.silva@example.com', name: 'Ana Silva', count: 1, lastUsed: 1 },
      { address: 'x@example.com', name: 'Bob Silvano', count: 1, lastUsed: 1 },
    ]
    expect(suggestContacts(list, [], 'silv').map((c) => c.address)).toEqual([
      'ana.silva@example.com',
      'x@example.com',
    ])
    expect(suggestContacts(list, [], 'silv', { exclude: new Set(['x@example.com']) })).toHaveLength(
      1,
    )
    expect(suggestContacts(list, [], '')).toEqual([])
  })
})
