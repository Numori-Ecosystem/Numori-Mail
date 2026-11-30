/**
 * The MailTransport contract against a real IMAP/SMTP server: the
 * development Stalwart (docker-compose.dev.yml, configured by
 * `npm run dev:mail:setup`). Skipped when it is not running, so `npm test`
 * works without Docker.
 *
 * Each test starts with empty folders for the test user. TLS is verified
 * against Stalwart's own self-signed certificate, pinned the way a user
 * trusts a self-hosted server — not by turning verification off.
 */
import { execSync } from 'node:child_process'
import net from 'node:net'
import { ImapFlow } from 'imapflow'
import { defineTransportContract } from '../../../app/mail/__tests__/contract.js'
import { createImapTransport } from '../imap.js'
import { tlsOptions } from '../tls.js'
import { STALWART } from '../../../scripts/stalwart-setup.mjs'

const reachable = await new Promise((resolve) => {
  const socket = net.connect(STALWART.ports.imap, STALWART.host)
  socket.setTimeout(1000)
  socket.on('connect', () => resolve(socket.end() && true))
  socket.on('error', () => resolve(false))
  socket.on('timeout', () => resolve(socket.destroy() && false))
})

let certificate = null
if (reachable) {
  const pem = execSync(
    `echo | openssl s_client -connect ${STALWART.host}:${STALWART.ports.imap} 2>/dev/null | openssl x509`,
  )
  certificate = pem.toString()
}

const [alex, sam] = STALWART.testUsers
const email = (u) => `${u.name}@${STALWART.domain}`

const server = (port) => ({
  host: STALWART.host,
  port,
  security: 'tls',
  username: '',
  trustedCertificate: certificate,
})

const config = (user, password = user.pass) => ({
  incoming: { ...server(STALWART.ports.imap), username: email(user) },
  outgoing: { ...server(STALWART.ports.smtp), username: email(user) },
  auth: { method: 'password', password },
})

/** A plain imapflow client for test setup and checks. */
async function raw(user) {
  const c = new ImapFlow({
    host: STALWART.host,
    port: STALWART.ports.imap,
    secure: true,
    auth: { user: email(user), pass: user.pass },
    tls: tlsOptions(server(STALWART.ports.imap)),
    logger: false,
  })
  c.on('error', () => {})
  await c.connect()
  return c
}

/** Empty every folder, and remove folders the tests created. */
async function reset(user) {
  const c = await raw(user)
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

const describeIf = reachable ? defineTransportContract : () => {}
if (!reachable) {
  const { describe, it } = await import('vitest')
  describe.skip('MailTransport contract: imap (Stalwart not running)', () =>
    it('skipped', () => {}))
}

describeIf('imap (imapflow + nodemailer, Stalwart)', async () => {
  await reset(alex)
  await reset(sam)
  const deliverer = await raw(alex)
  return {
    transport: createImapTransport(config(alex)),
    other: createImapTransport(config(alex)),
    badPassword: createImapTransport(config(alex, 'definitely-wrong')),
    sender: email(alex),
    recipient: email(sam),
    deliver: async (path, message) => {
      await deliverer.append(path, Buffer.from(message), [])
    },
    sent: async () => {
      const c = await raw(sam)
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
    },
    cleanup: async () => {
      await deliverer.logout().catch(() => {})
    },
  }
})
