/**
 * Sample mailboxes for development and demos.
 *
 * Two fictional accounts with realistic folder trees and a few hundred
 * messages, generated from a seeded pseudo-random sequence so every run (and
 * every screenshot, and every test) sees the same mail. All addresses use the
 * reserved `example.*` domains, so nothing here can ever reach a real inbox.
 *
 * Fixture rows are marked `fixture: true`; the sync engine never tries to
 * connect them to a server.
 */
import { folderKey, messageKey } from '~/db.js'
import { detectRole, parentOf } from '~/utils/folders.js'

/** mulberry32 — a tiny, good-enough seeded PRNG. */
function random(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PEOPLE = [
  ['Priya Raman', 'priya@example.com'],
  ['Tomás Ferreira', 'tomas.ferreira@example.net'],
  ['Hannah Okafor', 'hannah@example.org'],
  ['Lukas Becker', 'l.becker@example.com'],
  ['Mei Lin', 'mei.lin@example.net'],
  ['Oliver Grant', 'oliver@example.org'],
  ['Sofía Navarro', 'sofia.navarro@example.com'],
  ['Ade Bello', 'ade@example.net'],
  ['Freya Lund', 'freya.lund@example.org'],
  ['Marcus Hale', 'marcus.hale@example.com'],
]

const SERVICES = [
  ['Harbour Rail', 'tickets@rail.example.com'],
  ['Ledger Bank', 'no-reply@bank.example.net'],
  ['Corner Books', 'orders@books.example.org'],
  ['Allotment Society', 'secretary@allotment.example.org'],
  ['Northwind IT', 'helpdesk@northwind.example'],
  ['Calendar', 'calendar@northwind.example'],
]

const SUBJECTS = {
  personal: [
    'Dinner on Saturday?',
    'Photos from the weekend',
    'Your order has been dispatched',
    'Booking confirmation: London to Bristol',
    'Re: Allotment rota for April',
    'Statement available',
    'Birthday plans',
    'Can you check this recipe?',
    'Flat viewing — Thursday 6pm',
    'Re: Holiday dates',
    'Your receipt',
    'Book club: next month’s pick',
  ],
  work: [
    'Atlas: sprint review notes',
    'Re: Harbour launch checklist',
    'Quarterly figures — draft for comment',
    'Invitation: design critique',
    'Re: Contract renewal',
    'Accessibility audit findings',
    'Laptop replacement ticket #4821',
    'Agenda for Monday',
    'Re: Translation budget',
    'Customer interview summary',
    'Incident report: sync delay',
    'Lunch and learn: keyboard-first design',
  ],
}

const SNIPPETS = [
  'Just following up on this — let me know what you think when you have a moment.',
  'I have attached the latest version. The main change is in the second section.',
  'Thanks for sending this over. A couple of small questions inline below.',
  'Quick reminder that this is due by the end of the week.',
  'Sounds good to me. I will pencil it in and confirm tomorrow.',
  'Here is the summary we talked about, with the figures from last quarter.',
  'No rush on this one, but it would be good to have an answer before Friday.',
  'Could we move this to the afternoon? Something has come up in the morning.',
]

const ACCOUNTS = [
  {
    id: 'sample-personal',
    name: 'Personal',
    email: 'alex@example.org',
    owner: 'Alex Morgan',
    color: 'sky',
    host: 'mail.example.org',
    kind: 'personal',
    folders: [
      ['INBOX', 140],
      ['Drafts', 3],
      ['Sent', 60],
      ['Archive', 90],
      ['Junk', 12],
      ['Trash', 18],
      ['Receipts', 40],
      ['Travel', 14],
    ],
  },
  {
    id: 'sample-work',
    name: 'Work',
    email: 'alex.morgan@northwind.example',
    owner: 'Alex Morgan',
    color: 'violet',
    host: 'imap.northwind.example',
    kind: 'work',
    folders: [
      ['INBOX', 320],
      ['Drafts', 2],
      ['Sent', 120],
      ['Archive', 200],
      ['Junk', 5],
      ['Trash', 30],
      ['Projects', 0],
      ['Projects/Atlas', 45],
      ['Projects/Harbour', 38],
      ['Clients', 25],
    ],
  },
]

/**
 * Build the sample data without writing it.
 *
 * @param {object} [options]
 * @param {number} [options.now] Reference time; messages are dated before it.
 * @param {number} [options.seed]
 * @returns {{ accounts: object[], folders: object[], messages: object[], bodies: object[], contacts: object[] }}
 */
export function buildFixtures({ now = Date.now(), seed = 20261130 } = {}) {
  const rand = random(seed)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const out = { accounts: [], folders: [], messages: [], bodies: [], contacts: [] }
  const contacts = new Map()

  ACCOUNTS.forEach((spec, order) => {
    out.accounts.push({
      id: spec.id,
      name: spec.name,
      email: spec.email,
      color: spec.color,
      protocol: 'imap',
      incoming: { host: spec.host, port: 993, security: 'tls', username: spec.email },
      outgoing: { host: spec.host, port: 465, security: 'tls', username: spec.email },
      auth: { method: 'password', password: '' },
      identities: [{ id: `${spec.id}-id`, name: spec.owner, email: spec.email, signature: '' }],
      sortOrder: order,
      createdAt: now,
      updatedAt: now,
      fixture: true,
    })

    for (const [path, count] of spec.folders) {
      const folderId = folderKey(spec.id, path)
      const role = detectRole({ path, delimiter: '/' })
      let unread = 0
      const ageSpan = role === 'inbox' ? 120 : 400

      for (let uid = 1; uid <= count; uid++) {
        // Higher UIDs are newer, as on a real server; spacing is uneven so the
        // list shows today, this week and older groupings.
        const age = ((count - uid) / Math.max(1, count)) ** 1.6 * ageSpan * 86_400_000
        const date = Math.round(now - age - rand() * 3_600_000)
        const outgoing = role === 'sent' || role === 'drafts'
        const sender = rand() < 0.25 ? pick(SERVICES) : pick(PEOPLE)
        const from = outgoing
          ? { name: spec.owner, address: spec.email }
          : { name: sender[0], address: sender[1] }
        const toPerson = outgoing ? pick(PEOPLE) : null
        const to = outgoing
          ? [{ name: toPerson[0], address: toPerson[1] }]
          : [{ name: spec.owner, address: spec.email }]
        const isRecent = now - date < 3 * 86_400_000
        const isUnread = !outgoing && role !== 'trash' && (isRecent ? rand() < 0.55 : rand() < 0.06)
        if (isUnread) unread++
        const subject = pick(SUBJECTS[spec.kind])
        const snippet = pick(SNIPPETS)
        const id = messageKey(folderId, uid)

        out.messages.push({
          id,
          accountId: spec.id,
          folderId,
          uid,
          messageId: `<${spec.id}.${path}.${uid}@example.invalid>`,
          threadId: `${spec.id}:${subject.replace(/^Re:\s*/i, '')}`,
          subject,
          from,
          to,
          cc: [],
          date,
          snippet,
          unread: isUnread ? 1 : 0,
          flagged: rand() < 0.05 ? 1 : 0,
          answered: !outgoing && rand() < 0.2 ? 1 : 0,
          hasAttachments: rand() < 0.12 ? 1 : 0,
          size: 2_000 + Math.round(rand() * 80_000),
          fixture: true,
        })
        out.bodies.push({
          id,
          text: `Hi ${outgoing ? toPerson[0].split(' ')[0] : spec.owner.split(' ')[0]},\n\n${snippet}\n\n${pick(SNIPPETS.filter((line) => line !== snippet))}\n\nBest wishes,\n${from.name}`,
          html: null,
          attachments: [],
        })
        for (const person of [from, ...to]) {
          if (person.address !== spec.email) {
            contacts.set(person.address, {
              ...person,
              lastUsed: Math.max(date, contacts.get(person.address)?.lastUsed ?? 0),
            })
          }
        }
      }

      out.folders.push({
        id: folderId,
        accountId: spec.id,
        path,
        name: path.split('/').pop(),
        delimiter: '/',
        parentPath: parentOf(path, '/'),
        role,
        unread,
        total: count,
        selectable: true,
        fixture: true,
      })
    }
  })

  out.contacts = [...contacts.values()]
  return out
}

/**
 * Replace the local database contents with the sample mailboxes.
 *
 * @param {import('dexie').Dexie} db
 * @param {object} [options] Passed to buildFixtures.
 */
export async function seedFixtures(db, options) {
  const data = buildFixtures(options)
  await db.transaction(
    'rw',
    [db.accounts, db.folders, db.messages, db.bodies, db.contacts],
    async () => {
      await Promise.all([
        db.accounts.clear(),
        db.folders.clear(),
        db.messages.clear(),
        db.bodies.clear(),
      ])
      await db.accounts.bulkPut(data.accounts)
      await db.folders.bulkPut(data.folders)
      await db.messages.bulkPut(data.messages)
      await db.bodies.bulkPut(data.bodies)
      await db.contacts.bulkPut(data.contacts)
    },
  )
  return data
}

/**
 * Remove every sample row, leaving real accounts alone.
 *
 * @param {import('dexie').Dexie} db
 */
export async function clearFixtures(db) {
  await db.transaction('rw', [db.accounts, db.folders, db.messages, db.bodies], async () => {
    const ids = await db.messages.filter((m) => m.fixture).primaryKeys()
    await db.bodies.bulkDelete(ids)
    await db.messages.bulkDelete(ids)
    await db.folders.filter((f) => f.fixture).delete()
    await db.accounts.filter((a) => a.fixture).delete()
  })
}
