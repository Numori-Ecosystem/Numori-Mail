/**
 * The MailTransport contract over the Rust mail core (mail-core/), IMAP and
 * POP3, against the development Stalwart — driven the way the phone apps
 * drive it: ipc.js over createNativeBridge over the core's JSON API (here
 * its test harness instead of the Capacitor plugin).
 *
 * Skipped when Stalwart is not running or the harness is not built
 * (`cargo build --manifest-path mail-core/Cargo.toml`).
 */
import { execSync } from 'node:child_process'
import net from 'node:net'
import { ImapFlow } from 'imapflow'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { defineTransportContract, sampleMessage } from '../../__tests__/contract.js'
import { createIpcTransport } from '../ipc.js'
import { createNativeBridge } from '../native.js'
import { harnessBuilt, startHarness } from './harnessCore.js'
import { STALWART } from '../../../../scripts/stalwart-setup.mjs'

const reachable = await new Promise((resolve) => {
  const socket = net.connect(STALWART.ports.imap, STALWART.host)
  socket.setTimeout(1000)
  socket.on('connect', () => resolve(socket.end() && true))
  socket.on('error', () => resolve(false))
  socket.on('timeout', () => resolve(socket.destroy() && false))
})
const ready = reachable && harnessBuilt()
// Sign-in tests with wrong passwords wait out the server's delay.
vi.setConfig({ testTimeout: 30_000 })

let certificate = null
if (ready) {
  certificate = execSync(
    `echo | openssl s_client -connect ${STALWART.host}:${STALWART.ports.imap} 2>/dev/null | openssl x509`,
  ).toString()
}

const user = (name) => STALWART.testUsers.find((u) => u.name === name)
const email = (u) => `${u.name}@${STALWART.domain}`
const server = (port, security = 'tls') => ({
  host: STALWART.host,
  port,
  security,
  trustedCertificate: certificate,
})
const account = (protocol, u, password = u.pass) => ({
  protocol,
  incoming: {
    ...server(protocol === 'pop3' ? STALWART.ports.pop3 : STALWART.ports.imap),
    username: email(u),
  },
  outgoing: { ...server(STALWART.ports.smtp), username: email(u) },
  auth: { method: 'password', password },
})

async function raw(u) {
  const c = new ImapFlow({
    host: STALWART.host,
    port: STALWART.ports.imap,
    secure: true,
    auth: { user: email(u), pass: u.pass },
    tls: { rejectUnauthorized: false },
    logger: false,
  })
  c.on('error', () => {})
  await c.connect()
  return c
}

async function reset(u) {
  const c = await raw(u)
  try {
    for (const folder of await c.list()) {
      if (/^Contract/.test(folder.path)) {
        await c.mailboxDelete(folder.path).catch(() => {})
        continue
      }
      const lock = await c.getMailboxLock(folder.path)
      try {
        if (c.mailbox.exists) await c.messageDelete('1:*')
      } finally {
        lock.release()
      }
    }
  } finally {
    await c.logout()
  }
}

async function inbox(u) {
  const c = await raw(u)
  try {
    const lock = await c.getMailboxLock('INBOX')
    try {
      if (!c.mailbox.exists) return []
      return (await c.fetchAll('1:*', { source: true })).map((m) => new Uint8Array(m.source))
    } finally {
      lock.release()
    }
  } finally {
    await c.logout()
  }
}

if (!ready) {
  describe.skip(`MailTransport contract: mail core (${reachable ? 'harness not built' : 'Stalwart not running'})`, () =>
    it('skipped', () => {}))
} else {
  const core = startHarness()
  const bridge = createNativeBridge(core)
  afterAll(() => core.stop())

  for (const [protocol, a, b] of [
    ['imap', user('contract-i'), user('contract-j')],
    ['pop3', user('contract-k'), user('contract-l')],
  ]) {
    defineTransportContract(`${protocol} (Rust mail core, Stalwart)`, async () => {
      await reset(a)
      await reset(b)
      const deliverer = await raw(a)
      return {
        transport: createIpcTransport(bridge, account(protocol, a)),
        other: createIpcTransport(bridge, account(protocol, a)),
        badPassword: createIpcTransport(bridge, account(protocol, a, 'definitely-wrong')),
        sender: email(a),
        recipient: email(b),
        deliver: async (path, message) => {
          await deliverer.append(path, Buffer.from(message), [])
        },
        sent: () => inbox(b),
        cleanup: async () => {
          await deliverer.logout().catch(() => {})
        },
      }
    })
  }

  describe('mail core specifics', () => {
    const a = user('contract-i')

    it('keeps 8-bit bytes exactly and decodes encoded headers', async () => {
      await reset(a)
      const raw8 = Buffer.concat([
        Buffer.from(
          'From: =?UTF-8?B?SsO8cmdlbg==?= <j@example.com>\r\nTo: x@example.org\r\nSubject: =?UTF-8?Q?Gr=C3=BC=C3=9Fe?=\r\n' +
            'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n',
        ),
        Buffer.from('Héllo wörld\r\n.dot line\r\n', 'utf8'),
      ])
      const c = await raw(a)
      await c.append('INBOX', raw8, [])
      await c.logout()
      const t = createIpcTransport(bridge, account('imap', a))
      await t.connect()
      const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
      expect(env.subject).toBe('Grüße')
      expect(env.from).toEqual({ name: 'Jürgen', address: 'j@example.com' })
      expect(env.preview).toBe('Héllo wörld .dot line')
      expect(Buffer.from(await t.fetchRaw('INBOX', env.uid)).equals(raw8)).toBe(true)
      await t.close()
    })

    it('uses Unicode folder names', async () => {
      await reset(a)
      const t = createIpcTransport(bridge, account('imap', a))
      await t.connect()
      await t.createFolder('Contract Entwürfe 日本')
      const folders = await t.listFolders()
      expect(folders.some((f) => f.path === 'Contract Entwürfe 日本')).toBe(true)
      const { uid } = await t.append('Contract Entwürfe 日本', sampleMessage(3), {
        flags: ['\\Seen'],
      })
      expect(uid).toBeGreaterThan(0)
      await t.deleteFolder('Contract Entwürfe 日本')
      await t.close()
    })

    it('reads certificates, and tests both servers like the desktop', async () => {
      const cert = await bridge.probeCertificate({ host: STALWART.host, port: STALWART.ports.imap })
      expect(cert.ok).toBe(true)
      expect(cert.value.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
      expect(cert.value.trusted).toBe(false)
      expect(cert.value.problem).toBe('DEPTH_ZERO_SELF_SIGNED_CERT')
      const starttls = await bridge.probeCertificate({
        host: STALWART.host,
        port: STALWART.ports.submission,
        starttls: 'smtp',
      })
      expect(starttls.value.fingerprint).toBe(cert.value.fingerprint)

      const good = await bridge.test(account('imap', a))
      expect(good.value).toEqual({ incoming: { ok: true }, outgoing: { ok: true } })
      const wrong = await bridge.test(account('imap', a, 'nope'))
      expect(wrong.value.incoming.error.code).toBe('AUTH_FAILED')
      expect(wrong.value.outgoing.error.code).toBe('AUTH_FAILED')
      const unpinned = account('imap', a)
      delete unpinned.incoming.trustedCertificate
      delete unpinned.outgoing.trustedCertificate
      const tls = await bridge.test(unpinned)
      expect(tls.value.incoming.error.code).toBe('TLS_ERROR')
      expect(tls.value.outgoing.error.code).toBe('TLS_ERROR')
    })

    it('signs in over STARTTLS, and refuses a session it does not know', async () => {
      const starttls = account('imap', a)
      starttls.incoming = {
        ...starttls.incoming,
        port: STALWART.ports.imapStarttls,
        security: 'starttls',
      }
      starttls.outgoing = {
        ...starttls.outgoing,
        port: STALWART.ports.submission,
        security: 'starttls',
      }
      const result = await bridge.test(starttls)
      expect(result.value).toEqual({ incoming: { ok: true }, outgoing: { ok: true } })
      const unknown = await bridge.call('no-such-session', 'listFolders', [])
      expect(unknown.error.code).toBe('PROTOCOL_ERROR')
      const refused = await bridge.call('x', 'logout', [])
      expect(refused.error.message).toMatch(/Refused/)
    })

    it('checks an inbox for new mail in the background, from a known point', async () => {
      const u = user('contract-j')
      const config = account('imap', u)
      // First check: only where the inbox stands; what is there is not news.
      const first = await bridge.checkInbox(config, { path: 'INBOX' })
      expect(first.ok, JSON.stringify(first)).toBe(true)
      expect(first.value.messages).toEqual([])
      expect(first.value.state.uidNext).toBeGreaterThan(0)
      expect(await bridge.checkInbox(config, first.value.state)).toMatchObject({
        value: { messages: [] },
      })
      const c = await raw(u)
      try {
        await c.append('INBOX', Buffer.from(sampleMessage(80, { subject: 'Background one' })))
        await c.append('INBOX', Buffer.from(sampleMessage(81, { subject: 'Background two' })))
      } finally {
        await c.logout()
      }
      const next = await bridge.checkInbox(config, first.value.state)
      expect(next.value.messages.map((m) => m.subject)).toEqual([
        'Background two',
        'Background one',
      ])
      expect(next.value.state.uidNext).toBe(first.value.state.uidNext + 2)
      // A changed UIDVALIDITY starts over rather than reporting everything.
      const reset = await bridge.checkInbox(config, { ...first.value.state, uidValidity: '1' })
      expect(reset.value.messages).toEqual([])
      const wrong = await bridge.checkInbox(account('imap', u, 'nope'), first.value.state)
      expect(wrong.error.code).toBe('AUTH_FAILED')
      const pop = await bridge.checkInbox(account('pop3', u), { path: 'INBOX' })
      expect(pop.error.code).toBe('UNSUPPORTED')
    })

    it('tells account discovery which ports answer', async () => {
      const probe = (port, security) => bridge.reachable({ host: STALWART.host, port, security })
      expect(await probe(STALWART.ports.imap, 'tls')).toEqual({ ok: true, value: true })
      expect(await probe(STALWART.ports.imapStarttls, 'starttls')).toEqual({
        ok: true,
        value: true,
      })
      // Something listens, but it does not speak TLS.
      expect((await probe(STALWART.ports.imapStarttls, 'tls')).value).toBe(false)
      expect((await probe(9, 'none')).value).toBe(false)
      expect((await bridge.reachable({ host: 'bad host', port: 993 })).value).toBe(false)
    })
  })
}
