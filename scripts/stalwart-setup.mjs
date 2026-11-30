/**
 * stalwart-setup.mjs — configure the development Stalwart mail server.
 *
 * Stalwart 1.x starts in bootstrap mode, serving only a setup API, until it is
 * given a configuration. This script completes that setup through the JMAP
 * management API, restarts the container into normal mode, and creates the
 * test accounts the contract tests and manual testing use. It is idempotent:
 * run it again and it only does what is missing.
 *
 *   docker compose -f docker-compose.dev.yml up -d
 *   npm run dev:mail:setup
 *
 * Accounts (domain example.org, reserved for documentation, so nothing here
 * can reach a real mailbox):
 *
 *   alex@example.org   numori-dev-alex      seeded with sample mail
 *   sam@example.org    numori-dev-sam
 *   contract-a@ … contract-l@…              used by the contract tests (IMAP,
 *                                           POP3, JMAP, the mail core), which
 *                                           empty them on every run
 *
 * Connect with IMAP localhost:10993, SMTP localhost:10465, POP3
 * localhost:10995 (all implicit TLS, self-signed certificate), or JMAP at
 * https://localhost:10443/.well-known/jmap (its URLs name mail.example.org;
 * the app maps that name to 127.0.0.1:10443, see electron/mail/http.js).
 *
 * Approach adapted from jmap-webmail's dev/stalwart-setup.mjs
 * (https://github.com/ludovicm67/jmap-webmail).
 */
import { execSync } from 'node:child_process'
import { ImapFlow } from 'imapflow'
import { buildMessage } from '../app/mail/mime/build.js'

export const STALWART = {
  base: process.env.STALWART_BASE ?? 'http://127.0.0.1:18080',
  host: '127.0.0.1',
  ports: {
    imap: 10993,
    imapStarttls: 10143,
    smtp: 10465,
    submission: 10587,
    pop3: 10995,
    smtpRelay: 10025,
    https: 10443,
  },
  domain: 'example.org',
  admin: { user: 'admin', pass: 'numori-dev-admin' },
  users: [
    { name: 'alex', pass: 'numori-dev-alex', description: 'Development user (seeded mail)' },
    { name: 'sam', pass: 'numori-dev-sam', description: 'Second development user' },
  ],
  // The contract tests empty these mailboxes on every run; never use them by hand.
  testUsers: [
    {
      name: 'contract-a',
      pass: 'numori-contract-a',
      description: 'Contract tests (emptied each run)',
    },
    {
      name: 'contract-b',
      pass: 'numori-contract-b',
      description: 'Contract tests (emptied each run)',
    },
    // A second pair, so the POP3 contract can run alongside the IMAP one.
    {
      name: 'contract-c',
      pass: 'numori-contract-c',
      description: 'POP3 contract tests (emptied each run)',
    },
    {
      name: 'contract-d',
      pass: 'numori-contract-d',
      description: 'POP3 contract tests (emptied each run)',
    },
    // And a third, for the JMAP contract.
    {
      name: 'contract-e',
      pass: 'numori-contract-e',
      description: 'JMAP contract tests (emptied each run)',
    },
    {
      name: 'contract-f',
      pass: 'numori-contract-f',
      description: 'JMAP contract tests (emptied each run)',
    },
    // The Rust mail core's IMAP and POP3 contracts (mail-core/).
    { name: 'contract-i', pass: 'numori-contract-i', description: 'Mail core IMAP contract tests' },
    { name: 'contract-j', pass: 'numori-contract-j', description: 'Mail core IMAP contract tests' },
    { name: 'contract-k', pass: 'numori-contract-k', description: 'Mail core POP3 contract tests' },
    { name: 'contract-l', pass: 'numori-contract-l', description: 'Mail core POP3 contract tests' },
  ],
}

const CORE = 'urn:ietf:params:jmap:core'
const MANAGEMENT = 'urn:stalwart:jmap'
const CONTAINER = 'numori-mail-stalwart-dev'

const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`
const ADMIN = basic(STALWART.admin.user, STALWART.admin.pass)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function jmap(methodCalls) {
  const res = await fetch(`${STALWART.base}/jmap`, {
    method: 'POST',
    headers: { Authorization: ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ using: [CORE, MANAGEMENT], methodCalls }),
  })
  if (!res.ok) throw new Error(`JMAP ${res.status}: ${await res.text()}`)
  return res.json()
}

const result = (response) => response.methodResponses?.[0]?.[1] ?? {}

async function waitHealthy(label) {
  for (let i = 0; i < 90; i++) {
    try {
      if ((await fetch(`${STALWART.base}/healthz/live`)).ok) return
    } catch {
      // not up yet
    }
    await sleep(1000)
  }
  throw new Error(`Stalwart did not become healthy (${label})`)
}

async function completeBootstrap() {
  const pending = (result(await jmap([['x:Bootstrap/get', {}, '0']])).list ?? []).length > 0
  if (!pending) {
    console.log('✓ Server already configured')
    return
  }
  const set = result(
    await jmap([
      [
        'x:Bootstrap/set',
        {
          update: {
            singleton: {
              // `defaultHostname` in Stalwart 1.2 (older 1.x releases called it
              // `serverHostname`).
              defaultHostname: `mail.${STALWART.domain}`,
              defaultDomain: STALWART.domain,
              requestTlsCertificate: false,
              generateDkimKeys: false,
              dataStore: { '@type': 'RocksDb', path: '/var/lib/stalwart/' },
              blobStore: { '@type': 'Default' },
              searchStore: { '@type': 'Default' },
              inMemoryStore: { '@type': 'Default' },
              directory: { '@type': 'Internal' },
              dnsServer: { '@type': 'Manual' },
              // A container has no /var/log/stalwart; log to the console so
              // `docker logs` shows it.
              tracer: { '@type': 'Stdout', level: 'info', ansi: false, enable: true },
            },
          },
        },
        '0',
      ],
    ]),
  )
  if (!set.updated || !('singleton' in set.updated)) {
    throw new Error(`Bootstrap failed: ${JSON.stringify(set)}`)
  }
  console.log(`✓ Configured mail.${STALWART.domain}; restarting into normal mode`)
  execSync(`docker restart ${CONTAINER}`, { stdio: 'ignore' })
  await sleep(2000)
  await waitHealthy('after restart')
}

/**
 * Stalwart 1.2 starts with implicit-TLS listeners only (465, 993). Account
 * setup must also handle servers that upgrade with STARTTLS, so the dev
 * server offers both: submission on 587 and IMAP on 143.
 */
export async function ensureStarttlsListeners() {
  const list = result(await jmap([['x:NetworkListener/get', {}, '0']])).list ?? []
  const names = new Set(list.map((l) => l.name))
  const wanted = [
    { name: 'submission', bind: { '[::]:587': true }, protocol: 'smtp' },
    { name: 'imap', bind: { '[::]:143': true }, protocol: 'imap' },
  ].filter((l) => !names.has(l.name))
  if (!wanted.length) {
    console.log('✓ STARTTLS listeners present')
    return
  }
  const create = Object.fromEntries(
    wanted.map((l) => [l.name, { ...l, useTls: true, implicitTls: false }]),
  )
  const set = result(await jmap([['x:NetworkListener/set', { create }, '0']]))
  const failed = Object.keys(set.notCreated ?? {})
  if (failed.length) throw new Error(`Listeners not created: ${JSON.stringify(set.notCreated)}`)
  console.log(`✓ Added ${wanted.map((l) => l.name).join(' and ')} listeners; restarting`)
  execSync(`docker restart ${CONTAINER}`, { stdio: 'ignore' })
  await sleep(2000)
  await waitHealthy('after adding listeners')
}

/**
 * Limits for a development server. The contract tests sign in with wrong
 * passwords on purpose and make thousands of requests a minute, and Stalwart
 * would ban the address (every port, the management API included, then drops
 * the connection) or answer "too many requests". So Docker's private
 * networks, where the host's connections come from, are never banned, an
 * earlier ban is lifted, the per-account rate limits are raised and the SMTP
 * throttles switched off.
 *
 * When a ban is already in place the API is unreachable from the host, so
 * this goes through `docker exec` to the server's own loopback.
 */
const DEV_NETWORKS = ['172.16.0.0/12', '192.168.0.0/16', '10.0.0.0/8']
const DEV_RATE = { count: 100_000, period: 60_000 }

function jmapInside(methodCalls) {
  const body = JSON.stringify({ using: [CORE, MANAGEMENT], methodCalls })
  const out = execSync(
    `docker exec -i ${CONTAINER} curl -s -u ${STALWART.admin.user}:${STALWART.admin.pass} -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:8080/jmap`,
    { input: body },
  )
  return JSON.parse(out.toString())
}

export async function ensureDevLimits() {
  // The container may still be starting.
  for (let i = 0; ; i++) {
    try {
      jmapInside([['x:AllowedIp/get', {}, '0']])
      break
    } catch (error) {
      if (i >= 30) throw error
      await sleep(1000)
    }
  }
  const allowed = new Set(
    (result(jmapInside([['x:AllowedIp/get', {}, '0']])).list ?? []).map((a) => a.address),
  )
  const blocked = (result(jmapInside([['x:BlockedIp/get', {}, '0']])).list ?? []).map((b) => b.id)
  const missing = DEV_NETWORKS.filter((n) => !allowed.has(n))
  const [imap] = result(jmapInside([['x:Imap/get', { ids: ['singleton'] }, '0']])).list ?? []
  const [http] = result(jmapInside([['x:Http/get', { ids: ['singleton'] }, '0']])).list ?? []
  const lowLimits =
    (imap?.rateLimit?.count ?? 0) < DEV_RATE.count ||
    (http?.rateLimitAuthenticated?.count ?? 0) < DEV_RATE.count
  // SMTP throttles (5 connections a second per address, 25 messages an hour
  // per sender and recipient) would fail test runs that send a lot.
  const throttles = (result(jmapInside([['x:MtaInboundThrottle/get', {}, '0']])).list ?? []).filter(
    (t) => t.enable,
  )
  if (!missing.length && !blocked.length && !lowLimits && !throttles.length) {
    console.log('✓ Development limits in place')
    return
  }
  const calls = []
  if (throttles.length)
    calls.push([
      'x:MtaInboundThrottle/set',
      { update: Object.fromEntries(throttles.map((t) => [t.id, { enable: false }])) },
      '4',
    ])
  if (lowLimits) {
    calls.push(['x:Imap/set', { update: { singleton: { rateLimit: DEV_RATE } } }, '2'])
    calls.push([
      'x:Http/set',
      {
        update: {
          singleton: {
            rateLimitAuthenticated: DEV_RATE,
            rateLimitAnonymous: { count: 10_000, period: 60_000 },
          },
        },
      },
      '3',
    ])
  }
  if (missing.length)
    calls.push([
      'x:AllowedIp/set',
      { create: Object.fromEntries(missing.map((address, i) => [`n${i}`, { address }])) },
      '0',
    ])
  if (blocked.length) calls.push(['x:BlockedIp/set', { destroy: blocked }, '1'])
  jmapInside(calls)
  console.log('✓ Development limits set (no bans, high rate limits, no SMTP throttles); restarting')
  execSync(`docker restart ${CONTAINER}`, { stdio: 'ignore' })
  await sleep(2000)
  await waitHealthy('after setting limits')
}

async function createUsers() {
  const domainId = (result(await jmap([['x:Domain/get', {}, '0']])).list ?? []).find(
    (d) => d.name === STALWART.domain,
  )?.id
  if (!domainId) throw new Error(`Domain ${STALWART.domain} not found`)

  const existing = new Set(
    (result(await jmap([['x:Account/get', {}, '0']])).list ?? []).map((a) => a.emailAddress),
  )
  for (const user of [...STALWART.users, ...STALWART.testUsers]) {
    const email = `${user.name}@${STALWART.domain}`
    if (existing.has(email)) {
      console.log(`✓ ${email} exists`)
      continue
    }
    const created = result(
      await jmap([
        [
          'x:Account/set',
          {
            create: {
              u: {
                '@type': 'User',
                name: user.name,
                domainId,
                credentials: { 0: { '@type': 'Password', secret: user.pass } },
                roles: { '@type': 'User' },
                description: user.description,
              },
            },
          },
          '0',
        ],
      ]),
    )
    if (!created.created?.u) throw new Error(`Creating ${email} failed: ${JSON.stringify(created)}`)
    console.log(`✓ Created ${email}`)
  }
}

/**
 * Give alex@example.org an inbox worth looking at: a few dozen messages over
 * the last weeks, some unread, some flagged, some with HTML and attachments,
 * plus a little in Sent and an Archive folder. Only when the inbox is empty.
 */
async function seedMail() {
  const user = STALWART.users[0]
  const email = `${user.name}@${STALWART.domain}`
  const client = new ImapFlow({
    host: STALWART.host,
    port: STALWART.ports.imap,
    secure: true,
    auth: { user: email, pass: user.pass },
    // Development seeding only, against the local container's self-signed
    // certificate. The app itself pins the certificate instead.
    tls: { rejectUnauthorized: false },
    logger: false,
  })
  client.on('error', () => {})
  await client.connect()
  try {
    const inbox = await client.status('INBOX', { messages: true })
    if (inbox.messages > 0) {
      console.log(`✓ ${email} already has mail`)
      return
    }
    const people = [
      ['Priya Raman', 'priya@example.com'],
      ['Tomás Ferreira', 'tomas@example.net'],
      ['Hannah Okafor', 'hannah@example.org'],
      ['Northwind IT', 'helpdesk@northwind.example'],
      ['Corner Books', 'orders@books.example.org'],
    ]
    const subjects = [
      'Plans for Saturday',
      'Your order has shipped',
      'Re: Quarterly figures',
      'Photos from the trip',
      'Ticket #4821 updated',
      'Agenda for Monday',
      'Book club pick',
      'Re: Flat viewing',
    ]
    const now = Date.now()
    if (!(await client.list()).some((f) => f.path === 'Archive'))
      await client.mailboxCreate('Archive')
    for (let i = 0; i < 36; i++) {
      const [name, address] = people[i % people.length]
      const subject = subjects[i % subjects.length]
      const html = i % 3 === 0
      const { raw } = buildMessage({
        from: { name, address },
        to: [{ name: 'Alex', address: email }],
        subject,
        text: `Hi Alex,\n\nMessage ${i + 1} about “${subject}”.\n\nBest,\n${name}`,
        html: html
          ? `<p>Hi Alex,</p><p>Message <b>${i + 1}</b> about “${subject}”.</p><p>Best,<br>${name}</p>`
          : undefined,
        date: now - (36 - i) * 9 * 3_600_000,
        attachments:
          i % 7 === 0
            ? [{ filename: 'details.txt', contentType: 'text/plain', content: 'Details.\n' }]
            : [],
      })
      const flags = []
      if (i < 30) flags.push('\\Seen')
      if (i % 11 === 0) flags.push('\\Flagged')
      await client.append(
        i % 9 === 4 ? 'Archive' : 'INBOX',
        Buffer.from(raw),
        flags,
        new Date(now - (36 - i) * 9 * 3_600_000),
      )
    }
    const sent = (await client.list()).find((f) => f.specialUse === '\\Sent')?.path
    if (sent) {
      for (let i = 0; i < 4; i++) {
        const [name, address] = people[i]
        const { raw } = buildMessage({
          from: { name: 'Alex', address: email },
          to: [{ name, address }],
          subject: `Re: ${subjects[i]}`,
          text: 'Thanks — sounds good.',
          date: now - i * 20 * 3_600_000,
        })
        await client.append(sent, Buffer.from(raw), ['\\Seen'])
      }
    }
    console.log(`✓ Seeded mail for ${email}`)
  } finally {
    await client.logout()
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    await ensureDevLimits()
    await waitHealthy('startup')
    await completeBootstrap()
    await ensureStarttlsListeners()
    await createUsers()
    await seedMail()
    console.log('\nStalwart is ready:')
    console.log(
      `  IMAP ${STALWART.host}:${STALWART.ports.imap} (TLS), :${STALWART.ports.imapStarttls} (STARTTLS)  SMTP :${STALWART.ports.smtp} (TLS), :${STALWART.ports.submission} (STARTTLS)  POP3 :${STALWART.ports.pop3}  (self-signed)`,
    )
    console.log(
      `  JMAP https://${STALWART.host}:${STALWART.ports.https}/.well-known/jmap (self-signed)`,
    )
    for (const u of STALWART.users) console.log(`  ${u.name}@${STALWART.domain} / ${u.pass}`)
  } catch (error) {
    console.error('✗', error.message)
    process.exit(1)
  }
}
