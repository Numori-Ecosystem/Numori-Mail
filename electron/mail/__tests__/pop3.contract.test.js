/**
 * The MailTransport contract over POP3 (and SMTP), against the development
 * Stalwart. Skipped when it is not running.
 *
 * Messages are delivered with IMAP (Stalwart's POP3 shows the same inbox),
 * so the test can set up mail POP3 itself has no way to store.
 */
import { execSync } from 'node:child_process'
import net from 'node:net'
import { ImapFlow } from 'imapflow'
import { describe, it, expect } from 'vitest'
import { defineTransportContract, sampleMessage } from '../../../app/mail/__tests__/contract.js'
import { createPop3Transport } from '../pop3.js'
import { createPop3Client } from '../pop3client.js'
import { tlsOptions } from '../tls.js'
import { STALWART } from '../../../scripts/stalwart-setup.mjs'

const reachable = await new Promise((resolve) => {
  const socket = net.connect(STALWART.ports.pop3, STALWART.host)
  socket.setTimeout(1000)
  socket.on('connect', () => resolve(socket.end() && true))
  socket.on('error', () => resolve(false))
  socket.on('timeout', () => resolve(socket.destroy() && false))
})

let certificate = null
if (reachable) {
  certificate = execSync(
    `echo | openssl s_client -connect ${STALWART.host}:${STALWART.ports.imap} 2>/dev/null | openssl x509`,
  ).toString()
}

// Users of their own (the IMAP contract empties contract-a and -b while it runs).
const [, , alex, sam] = STALWART.testUsers
const email = (u) => `${u.name}@${STALWART.domain}`
const server = (port, security = 'tls') => ({
  host: STALWART.host,
  port,
  security,
  username: '',
  trustedCertificate: certificate,
})
const config = (user, password = user.pass) => ({
  incoming: { ...server(STALWART.ports.pop3), username: email(user) },
  outgoing: { ...server(STALWART.ports.smtp), username: email(user) },
  auth: { method: 'password', password },
})

async function imap(user) {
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

async function emptyInbox(user) {
  const c = await imap(user)
  try {
    const lock = await c.getMailboxLock('INBOX')
    try {
      if (c.mailbox.exists) await c.messageDelete('1:*')
    } finally {
      lock.release()
    }
  } finally {
    await c.logout()
  }
}

if (!reachable) {
  describe.skip('MailTransport contract: pop3 (Stalwart not running)', () =>
    it('skipped', () => {}))
} else {
  defineTransportContract('pop3 (own client + nodemailer, Stalwart)', async () => {
    await emptyInbox(alex)
    await emptyInbox(sam)
    const deliverer = await imap(alex)
    return {
      transport: createPop3Transport(config(alex)),
      other: createPop3Transport(config(alex)),
      badPassword: createPop3Transport(config(alex, 'definitely-wrong')),
      sender: email(alex),
      recipient: email(sam),
      deliver: async (path, message) => {
        await deliverer.append(path, Buffer.from(message), [])
      },
      sent: async () => {
        const c = await imap(sam)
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

  describe('POP3 specifics', () => {
    it('keeps 8-bit bytes and dot-stuffed lines exactly', async () => {
      await emptyInbox(alex)
      const body = 'Héllo wörld\r\n.starts with a dot\r\n..two dots\r\n.\r\nend\r\n'
      const raw = Buffer.concat([
        Buffer.from(
          'From: a@example.com\r\nTo: b@example.org\r\nSubject: Bytes\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n',
        ),
        Buffer.from(body, 'utf8'),
      ])
      const c = await imap(alex)
      await c.append('INBOX', raw, [])
      await c.logout()
      const t = createPop3Transport(config(alex))
      await t.connect()
      await t.status('INBOX')
      const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
      const fetched = Buffer.from(await t.fetchRaw('INBOX', env.uid))
      expect(fetched.toString('utf8').replace(/\r\n/g, '\n')).toBe(
        raw.toString('utf8').replace(/\r\n/g, '\n'),
      )
      await t.close()
    })

    it('refuses line breaks in credentials (command injection)', async () => {
      const client = createPop3Client({
        host: STALWART.host,
        port: STALWART.ports.pop3,
        security: 'tls',
        tlsOptions: tlsOptions(server(0)),
      })
      await expect(client.login(`${email(alex)}\r\nDELE 1`, alex.pass)).rejects.toMatchObject({
        code: 'AUTH_FAILED',
      })
    })

    it('a deletion reaches the server even though POP3 applies it only at QUIT', async () => {
      await emptyInbox(alex)
      const c = await imap(alex)
      await c.append('INBOX', Buffer.from(sampleMessage(1)), [])
      await c.append('INBOX', Buffer.from(sampleMessage(2)), [])
      const t = createPop3Transport(config(alex))
      await t.connect()
      await t.status('INBOX')
      const [first] = await t.fetchEnvelopes('INBOX', { last: 1 })
      await t.remove('INBOX', [first.uid])
      const lock = await c.getMailboxLock('INBOX')
      const left = c.mailbox.exists
      lock.release()
      await c.logout()
      expect(left).toBe(1)
      expect((await t.status('INBOX')).messages).toBe(1)
      await t.close()
    })
  })
}
