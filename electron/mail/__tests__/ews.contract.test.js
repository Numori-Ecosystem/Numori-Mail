/**
 * The MailTransport contract over EWS, against the development Exchange-
 * compatible server (Gromox, docker-compose.exchange.yml), through the main
 * process's HTTPS with its certificate pinned. Skipped when it is not running.
 *
 * Gromox signs in with Basic only; NTLM is checked against the MS-NLMP test
 * vectors (app/mail/transports/ews/__tests__/ntlm.test.js). Mail is
 * delivered over SMTP to the server's local delivery port, and mailboxes are
 * emptied with EWS EmptyFolder, which the transport itself never uses.
 *
 * The suite runs twice: with the desktop's HTTPS, and with the phones' (the
 * Rust mail core's, through its test harness) when that is built.
 */
import { execSync } from 'node:child_process'
import net from 'node:net'
import nodemailer from 'nodemailer'
import { describe, it, expect, vi } from 'vitest'
import { defineTransportContract, sampleMessage } from '../../../app/mail/__tests__/contract.js'
import { createEwsTransport } from '../../../app/mail/transports/ews/ews.js'
import { autodiscover } from '../../../app/mail/transports/ews/autodiscover.js'
import { createHttp } from '../http.js'
import { coreHttpFor, harnessBuilt } from '../../../app/mail/transports/__tests__/harnessCore.js'
import { sanitiseConfig } from '../sessions.js'

// Push and queued delivery take a few seconds on this server.
vi.setConfig({ testTimeout: 20_000 })

const HOST = '127.0.0.1'
const PORTS = { https: 11443, lda: 11024 }
const DOMAIN = 'example.net'
const EWS_URL = `https://${HOST}:${PORTS.https}/EWS/Exchange.asmx`
const alex = { name: 'contract-g', pass: 'numori-contract-g' }
const sam = { name: 'contract-h', pass: 'numori-contract-h' }
const email = (u) => `${u.name}@${DOMAIN}`

const reachable = await new Promise((resolve) => {
  const socket = net.connect(PORTS.https, HOST)
  socket.setTimeout(1000)
  socket.on('connect', () => resolve(socket.end() && true))
  socket.on('error', () => resolve(false))
  socket.on('timeout', () => resolve(socket.destroy() && false))
})

let certificate = null
if (reachable) {
  certificate = execSync(
    `echo | openssl s_client -connect ${HOST}:${PORTS.https} 2>/dev/null | openssl x509`,
  ).toString()
}

const config = (user, password = user.pass) =>
  sanitiseConfig({
    protocol: 'ews',
    incoming: { ewsUrl: EWS_URL, username: email(user), trustedCertificate: certificate },
    auth: { method: 'password', password },
  })
const transport = (user, password, httpFor = createHttp) => {
  const c = config(user, password)
  return createEwsTransport(c, { http: httpFor(c.incoming) })
}

/** Raw SOAP with Basic, for fixtures. */
async function soap(user, body) {
  const http = createHttp({ trustedCertificate: certificate })
  const response = await http.request({
    method: 'POST',
    url: EWS_URL,
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      Authorization: `Basic ${Buffer.from(`${email(user)}:${user.pass}`).toString('base64')}`,
    },
    body:
      '<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" ' +
      'xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages">' +
      `<soap:Body>${body}</soap:Body></soap:Envelope>`,
  })
  return new TextDecoder().decode(response.body)
}

async function emptyAll(user) {
  for (const id of ['inbox', 'sentitems', 'drafts', 'deleteditems', 'junkemail', 'archive']) {
    await soap(
      user,
      `<m:EmptyFolder DeleteType="HardDelete" DeleteSubFolders="false"><m:FolderIds><t:DistinguishedFolderId Id="${id}"/></m:FolderIds></m:EmptyFolder>`,
    )
  }
}

const lda = nodemailer.createTransport({
  host: HOST,
  port: PORTS.lda,
  secure: false,
  ignoreTLS: true,
  name: 'contract.example',
})
/** Deliver, and wait until the message is in the inbox (delivery is queued). */
async function deliver(user, raw, watcher) {
  const before = (await watcher.status('INBOX')).messages
  await lda.sendMail({
    envelope: { from: 'contract@example.com', to: [email(user)] },
    raw: Buffer.from(raw),
  })
  for (let i = 0; i < 100; i++) {
    if ((await watcher.status('INBOX')).messages > before) return
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error('Delivery did not arrive')
}

/** Every message in a user's inbox, raw, read through EWS. */
async function inbox(user) {
  const t = transport(user)
  await t.connect()
  try {
    const list = await t.fetchEnvelopes('INBOX', {})
    return Promise.all(list.map((e) => t.fetchRaw('INBOX', e.uid)))
  } finally {
    await t.close()
  }
}

if (!reachable) {
  describe.skip('MailTransport contract: ews (Exchange-compatible server not running)', () =>
    it('skipped', () => {}))
} else {
  const contract = (httpFor) => async () => {
    await emptyAll(alex)
    await emptyAll(sam)
    const watcher = transport(alex)
    await watcher.connect()
    return {
      transport: transport(alex, undefined, httpFor),
      other: transport(alex, undefined, httpFor),
      badPassword: transport(alex, 'definitely-wrong', httpFor),
      sender: email(alex),
      recipient: email(sam),
      deliver: async (path, message) => {
        if (path !== 'INBOX') throw new Error('Only the inbox receives mail')
        await deliver(alex, message, watcher)
      },
      sent: () => inbox(sam),
      cleanup: () => watcher.close(),
    }
  }
  defineTransportContract('ews (Gromox)', contract(createHttp))
  if (harnessBuilt())
    defineTransportContract("ews (Gromox, the mail core's HTTPS)", contract(coreHttpFor))

  describe('EWS specifics', () => {
    it('takes host and port from the EWS address and drops anything else', () => {
      const clean = sanitiseConfig({
        ...config(alex),
        incoming: { ...config(alex).incoming, host: 'elsewhere.example', extra: 1 },
        outgoing: { host: 'smtp.example.com', port: 465, security: 'tls', username: '' },
      })
      expect(clean.incoming).toMatchObject({ ewsUrl: EWS_URL, host: HOST, port: PORTS.https })
      expect(clean.incoming.extra).toBeUndefined()
      expect(clean.outgoing).toBeNull()
      expect(
        sanitiseConfig({
          ...config(alex),
          incoming: { ...config(alex).incoming, ewsUrl: 'http://x/EWS' },
        }),
      ).toBeNull()
    })

    it.each([['desktop', createHttp], ...(harnessBuilt() ? [['mail core', coreHttpFor]] : [])])(
      'finds the EWS address with Autodiscover, and stops at a wrong password (%s)',
      async (_name, httpFor) => {
        const http = httpFor({ trustedCertificate: certificate })
        const candidates = [`https://${HOST}:${PORTS.https}/autodiscover/autodiscover.xml`]
        const found = await autodiscover(
          { email: email(alex), username: email(alex), password: alex.pass },
          { http, candidates },
        )
        expect(found.ewsUrls[0]).toMatch(/^https:\/\/exchange\.example\.net\/EWS\/Exchange\.asmx$/i)
        await expect(
          autodiscover(
            { email: email(alex), username: email(alex), password: 'wrong' },
            { http, candidates },
          ),
        ).rejects.toMatchObject({ code: 'AUTH_FAILED' })
      },
    )

    it('refuses Exchange Online, where EWS is switched off', async () => {
      const c = {
        ...config(alex),
        incoming: {
          ...config(alex).incoming,
          ewsUrl: 'https://outlook.office365.com/EWS/Exchange.asmx',
        },
      }
      const t = createEwsTransport(c, { http: createHttp(c.incoming) })
      await expect(t.connect()).rejects.toMatchObject({ code: 'UNSUPPORTED' })
    })

    it('files the sent copy itself, Bcc included, and marks replies', async () => {
      await emptyAll(alex)
      await emptyAll(sam)
      const t = transport(alex)
      await t.connect()
      const folders = await t.listFolders()
      const sentPath = folders.find((f) => f.specialUse.includes('\\Sent')).path
      // To: someone else; Sam only in the envelope (Bcc).
      const raw = sampleMessage(7, {
        subject: 'Blind copy',
        from: { name: 'Alex', address: email(alex) },
        to: [{ name: 'Other', address: email(alex) }],
      })
      await t.send(raw, { from: email(alex), to: [email(alex), email(sam)] })
      let found = []
      for (let i = 0; i < 30 && !found.length; i++) {
        found = (await inbox(sam)).filter((raw) =>
          new TextDecoder().decode(raw).includes('Blind copy'),
        )
        if (!found.length) await new Promise((r) => setTimeout(r, 500))
      }
      expect(found).toHaveLength(1)
      const [copy] = await t.fetchEnvelopes(sentPath, { last: 1 })
      expect(copy.subject).toBe('Blind copy')

      await t.setFlags(sentPath, [copy.uid], { add: ['\\Answered'] })
      const [state] = await t.fetchFlags(sentPath, { uids: [copy.uid] })
      expect(state.flags.answered).toBe(true)
      await t.close()
    })
  })
}
