/**
 * Sample mailboxes for development: mock servers that persist across reloads.
 *
 * "Load sample mailboxes" creates two accounts whose protocol is `mock`. Each
 * is backed by an in-memory mock server seeded with the generated fixture
 * mail, built as real RFC 5322 messages. The app then syncs them exactly as it
 * would a real account — the cache is filled by the sync engine, not written
 * directly — so the sample data exercises the whole pipeline.
 *
 * Server state (flags, moves, deliveries) is snapshotted to its own IndexedDB
 * database, apart from the app's cache, so clearing one never corrupts the
 * other.
 */
import Dexie from 'dexie'
import { buildFixtures } from '~/utils/fixtures.js'
import { removeAccount } from '~/utils/accounts.js'
import { buildMessage } from '../mime/build.js'
import { createMockServer, createMockTransport, restoreMockServer } from './mock.js'

const store = new Dexie('NumoriMailDevServers')
store.version(1).stores({ servers: 'id' })

/** A 16×16 pink square, for the inline-image sample. */
const SAMPLE_PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAG0lEQVR4nGP4/+/ff0qAacAMKDAwMDAwMDAAAP3eD/HRRT/6AAAAAElFTkSuQmCC',
  ),
  (c) => c.charCodeAt(0),
)

const escapeHtml = (s) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

/**
 * An HTML version of a sample message, newsletter-style, with the things the
 * reader has to handle: an inline image, a remote image and tracking pixel
 * (both blocked by default), styles, and a link whose text names a different
 * site from where it goes.
 */
function sampleHtml(m, text) {
  const paragraphs = text
    .split(/\n\n+/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('')
  return `<style>.card{border:1px solid #e8e6e3;border-radius:12px;padding:16px} h2{color:#cc2d56;margin-top:0}</style>
<div class="card">
  <h2><img src="cid:mark@numori.example" width="16" height="16" alt=""> ${escapeHtml(m.subject)}</h2>
  <p><img src="https://images.example.com/banner.png" width="480" height="120" alt="Banner"></p>
  ${paragraphs}
  <p><a href="https://login.example.net/verify">www.example.com/account</a> · <a href="https://example.com/help">Help centre</a></p>
</div>
<img src="https://track.example.com/open.gif?id=${m.uid}" width="1" height="1" alt="">`
}

/** accountId → server */
const live = new Map()
const saveTimers = new Map()

const SPECIAL_USE = {
  Drafts: ['\\Drafts'],
  Sent: ['\\Sent'],
  Archive: ['\\Archive'],
  Junk: ['\\Junk'],
  Trash: ['\\Trash'],
}

function scheduleSave(accountId) {
  clearTimeout(saveTimers.get(accountId))
  saveTimers.set(
    accountId,
    setTimeout(() => {
      const server = live.get(accountId)
      if (server) store.servers.put({ id: accountId, snapshot: server.snapshot() })
    }, 500),
  )
}

/** The mock server for an account, restored from storage if needed. */
export async function sampleServer(accountId) {
  if (live.has(accountId)) return live.get(accountId)
  const row = await store.servers.get(accountId)
  if (!row) return null
  const server = restoreMockServer(row.snapshot)
  live.set(accountId, server)
  return server
}

/** Methods that change server state, after which the snapshot is saved. */
const MUTATING = [
  'setFlags',
  'move',
  'copy',
  'remove',
  'append',
  'createFolder',
  'renameFolder',
  'deleteFolder',
  'send',
]

/**
 * A transport for a sample account. Mutations are persisted.
 * @param {object} account
 */
export async function createSampleTransport(account) {
  const server = await sampleServer(account.id)
  if (!server) return null
  const transport = createMockTransport(
    server,
    { username: account.auth.username, password: account.auth.password },
    // A little latency makes loading states visible, as on a real network.
    { latency: 40 },
  )
  for (const name of MUTATING) {
    const original = transport[name]
    transport[name] = async (...args) => {
      const result = await original(...args)
      scheduleSave(account.id)
      return result
    }
  }
  return transport
}

/**
 * Create the sample accounts and their servers.
 *
 * @param {import('dexie').Dexie} db
 */
export async function createSampleAccounts(db) {
  const data = buildFixtures()
  const bodies = new Map(data.bodies.map((b) => [b.id, b]))

  for (const account of data.accounts) {
    const folders = data.folders.filter((f) => f.accountId === account.id)
    const server = createMockServer({
      users: { [account.email]: 'sample' },
      folders: folders.map((f) => ({ path: f.path, specialUse: SPECIAL_USE[f.path] ?? [] })),
    })
    for (const folder of folders) {
      const messages = data.messages
        .filter((m) => m.folderId === folder.id)
        .sort((a, b) => a.uid - b.uid)
      for (const m of messages) {
        const text = bodies.get(m.id).text
        const html = m.uid % 4 === 0 ? sampleHtml(m, text) : undefined
        const attachments = m.hasAttachments
          ? [
              {
                filename: 'notes.txt',
                contentType: 'text/plain',
                content: `Notes for “${m.subject}”.\n`,
              },
            ]
          : []
        if (html) {
          attachments.push({
            filename: 'mark.png',
            contentType: 'image/png',
            content: SAMPLE_PNG,
            inline: true,
            cid: 'mark@numori.example',
          })
        }
        const { raw } = buildMessage({
          from: m.from,
          to: m.to,
          subject: m.subject,
          text,
          html,
          date: m.date,
          messageId: m.messageId,
          attachments,
        })
        const flags = []
        if (!m.unread) flags.push('\\Seen')
        if (m.flagged) flags.push('\\Flagged')
        if (m.answered) flags.push('\\Answered')
        if (folder.role === 'drafts') flags.push('\\Draft')
        server.deliver(folder.path, raw, { flags, date: m.date })
      }
    }
    live.set(account.id, server)
    await store.servers.put({ id: account.id, snapshot: server.snapshot() })

    await db.accounts.put({
      ...account,
      protocol: 'mock',
      auth: { method: 'password', username: account.email, password: 'sample' },
    })
  }
}

/**
 * Deliver a new message to a sample account's inbox, as if it had just
 * arrived. Used by the development "simulate new mail" button.
 *
 * @param {object} account
 */
export async function deliverSampleMessage(account) {
  const server = await sampleServer(account.id)
  if (!server) return
  const senders = [
    ['Priya Raman', 'priya@example.com'],
    ['Harbour Rail', 'tickets@rail.example.com'],
    ['Lukas Becker', 'l.becker@example.com'],
  ]
  const [name, address] = senders[Math.floor(Math.random() * senders.length)]
  const { raw } = buildMessage({
    from: { name, address },
    to: [{ name: account.identities?.[0]?.name ?? '', address: account.email }],
    subject: `New message at ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`,
    text: 'This message was delivered just now by the development mail server, and arrived over IDLE.',
  })
  server.deliver('INBOX', raw)
  scheduleSave(account.id)
}

/**
 * Remove every sample account, its cache and its server.
 * @param {import('dexie').Dexie} db
 */
export async function removeSampleAccounts(db) {
  const accounts = await db.accounts.filter((a) => a.fixture).toArray()
  for (const account of accounts) {
    live.delete(account.id)
    await store.servers.delete(account.id)
    await removeAccount(db, account.id)
  }
}
