/**
 * The MailTransport contract over JMAP, against the development Stalwart,
 * through the main process's HTTPS (http.js) with the certificate pinned.
 * Skipped when Stalwart is not running.
 *
 * Stalwart's session hands out URLs on mail.example.org, a name that does not
 * resolve here, so this also covers a self-hosted server reached by its LAN
 * address: those requests go to the address the account was given.
 * Messages are delivered with IMAP, which sees the same mailboxes.
 *
 * The suite runs twice: with the desktop's HTTPS, and with the phones' (the
 * Rust mail core's, through its test harness) when that is built.
 */
import { execSync } from 'node:child_process'
import net from 'node:net'
import { ImapFlow } from 'imapflow'
import { describe, it, expect } from 'vitest'
import { defineTransportContract, sampleMessage } from '../../../app/mail/__tests__/contract.js'
import { createJmapTransport } from '../../../app/mail/transports/jmap.js'
import { createHttp } from '../http.js'
import { coreHttpFor, harnessBuilt } from '../../../app/mail/transports/__tests__/harnessCore.js'
import { sanitiseConfig } from '../sessions.js'
import { tlsOptions } from '../tls.js'
import { STALWART } from '../../../scripts/stalwart-setup.mjs'

const reachable = await new Promise((resolve) => {
  const socket = net.connect(STALWART.ports.https, STALWART.host)
  socket.setTimeout(1000)
  socket.on('connect', () => resolve(socket.end() && true))
  socket.on('error', () => resolve(false))
  socket.on('timeout', () => resolve(socket.destroy() && false))
})

let certificate = null
if (reachable) {
  certificate = execSync(
    `echo | openssl s_client -connect ${STALWART.host}:${STALWART.ports.https} 2>/dev/null | openssl x509`,
  ).toString()
}

// Users of their own: the IMAP and POP3 contracts empty theirs while they run.
const [alex, sam] = STALWART.testUsers.filter((u) => /^contract-[ef]$/.test(u.name))
const email = (u) => `${u.name}@${STALWART.domain}`
const SESSION_URL = `https://${STALWART.host}:${STALWART.ports.https}/.well-known/jmap`

/** Built the way the app builds it: through the main process's validation. */
const config = (user, password = user.pass) =>
  sanitiseConfig({
    protocol: 'jmap',
    incoming: {
      sessionUrl: SESSION_URL,
      username: email(user),
      trustedCertificate: certificate,
    },
    auth: { method: 'password', password },
  })
const transport = (user, password, httpFor = createHttp) => {
  const c = config(user, password)
  return createJmapTransport(c, { http: httpFor(c.incoming) })
}

async function imap(user) {
  const c = new ImapFlow({
    host: STALWART.host,
    port: STALWART.ports.imap,
    secure: true,
    auth: { user: email(user), pass: user.pass },
    tls: tlsOptions({ host: STALWART.host, trustedCertificate: certificate }),
    logger: false,
  })
  c.on('error', () => {})
  await c.connect()
  return c
}

/** Empty every mailbox the user has. */
async function emptyAll(user) {
  const c = await imap(user)
  try {
    for (const box of await c.list()) {
      if (box.flags.has('\\Noselect')) continue
      const lock = await c.getMailboxLock(box.path)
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

if (!reachable) {
  describe.skip('MailTransport contract: jmap (Stalwart not running)', () =>
    it('skipped', () => {}))
} else {
  const contract = (httpFor) => async () => {
    await emptyAll(alex)
    await emptyAll(sam)
    const deliverer = await imap(alex)
    // One second apart, so "newest first" is well defined: JMAP orders by the
    // received time, which has whole-second precision.
    let clock = Date.now() - 3_600_000
    return {
      transport: transport(alex, undefined, httpFor),
      other: transport(alex, undefined, httpFor),
      badPassword: transport(alex, 'definitely-wrong', httpFor),
      sender: email(alex),
      recipient: email(sam),
      deliver: async (path, message) => {
        clock += 1000
        await deliverer.append(path, Buffer.from(message), [], new Date(clock))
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
  }
  defineTransportContract('jmap (Stalwart)', contract(createHttp))
  if (harnessBuilt())
    defineTransportContract("jmap (Stalwart, the mail core's HTTPS)", contract(coreHttpFor))

  describe('JMAP specifics', () => {
    it('refuses a session URL that is not https', () => {
      const c = config(alex)
      expect(
        sanitiseConfig({
          ...c,
          incoming: { ...c.incoming, sessionUrl: 'http://127.0.0.1:18080/.well-known/jmap' },
        }),
      ).toBeNull()
      expect(
        sanitiseConfig({
          ...c,
          incoming: { ...c.incoming, sessionUrl: 'https://u:p@example.org/' },
        }),
      ).toBeNull()
      // Only the fields JMAP needs survive; the host and port come from the URL.
      const clean = sanitiseConfig({
        ...c,
        incoming: { ...c.incoming, host: 'elsewhere.example', port: 1, extra: 'x' },
        outgoing: { host: 'smtp.example.com', port: 465, security: 'tls', username: '' },
      })
      expect(clean.incoming).toEqual({
        sessionUrl: SESSION_URL,
        host: STALWART.host,
        port: STALWART.ports.https,
        security: 'tls',
        username: email(alex),
        trustedCertificate: certificate,
      })
      expect(clean.outgoing).toBeNull()
    })

    it.each([['desktop', createHttp], ...(harnessBuilt() ? [['mail core', coreHttpFor]] : [])])(
      'reaches advertised URLs whose name does not resolve here at the given address (%s)',
      async (_name, httpFor) => {
        const seen = []
        const c = config(alex)
        const base = httpFor(c.incoming)
        const http = {
          request: (r) => (seen.push([new URL(r.url).hostname, r.via ?? null]), base.request(r)),
          stream: base.stream,
        }
        const t = createJmapTransport(c, { http })
        await t.connect()
        await t.listFolders()
        const via = `${STALWART.host}:${STALWART.ports.https}`
        // Tried once by name, then always at the given address.
        expect(seen.filter(([h, v]) => h === 'mail.example.org' && v === null)).toHaveLength(1)
        expect(seen.at(-1)).toEqual(['mail.example.org', via])
        await t.close()
      },
    )

    it.each([['desktop', createHttp], ...(harnessBuilt() ? [['mail core', coreHttpFor]] : [])])(
      'refuses a server whose certificate is not the pinned one (%s)',
      async (_name, httpFor) => {
        const other = execSync(
          'openssl req -x509 -newkey rsa:2048 -nodes -keyout /dev/null -subj /CN=other -days 1 2>/dev/null',
        ).toString()
        const c = {
          ...config(alex),
          incoming: { ...config(alex).incoming, trustedCertificate: other },
        }
        const t = createJmapTransport(c, { http: httpFor(c.incoming) })
        await expect(t.connect()).rejects.toMatchObject({ code: 'TLS_ERROR' })
      },
    )

    it('files the sent copy itself and reports parent folders', async () => {
      await emptyAll(alex)
      const t = transport(alex)
      await t.connect()
      expect(t.capabilities).toMatchObject({ sendStoresCopy: true, orderedUids: false, send: true })
      const folders = await t.listFolders()
      expect(
        folders.every((f) => f.parentPath === null || folders.some((p) => p.path === f.parentPath)),
      ).toBe(true)
      const sentPath = folders.find((f) => f.specialUse.includes('\\Sent')).path
      await t.send(sampleMessage(5, { subject: 'Filed by the server' }), {
        from: email(alex),
        to: [email(sam)],
      })
      const [copy] = await t.fetchEnvelopes(sentPath, { last: 1 })
      expect(copy).toMatchObject({ subject: 'Filed by the server', flags: { seen: true } })
      await t.close()
    })

    it('refuses to send as an address the account does not own', async () => {
      const t = transport(alex)
      await t.connect()
      await expect(
        t.send(sampleMessage(6), { from: 'someone-else@example.com', to: [email(sam)] }),
      ).rejects.toMatchObject({ code: 'SEND_REJECTED' })
      await t.close()
    })
  })
}
