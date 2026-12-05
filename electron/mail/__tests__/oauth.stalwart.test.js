/**
 * OAuth end to end against a real authorization server: the development
 * Stalwart's. Sign in through its sign-in API (what its sign-in page does),
 * exchange the code with PKCE, then sign in to IMAP and SMTP with the access
 * token (XOAUTH2 / OAUTHBEARER), and refresh it. Skipped when Stalwart is not
 * running.
 *
 * The phones' sign-in runs too, when the mail core's test harness is built:
 * createPhoneMail with the core behind it, the browser step answered the way
 * Stalwart's sign-in page answers, the code exchanged and the tokens kept in
 * the core.
 */
import net from 'node:net'
import { describe, expect, it } from 'vitest'
import { stalwartDevProvider } from '../oauth/dev.js'
import { signIn } from '../oauth/flow.js'
import { createTokenStore } from '../oauth/tokens.js'
import { createHttp } from '../http.js'
import { createImapTransport } from '../imap.js'
import { sanitiseConfig, withTokens } from '../sessions.js'
import { sampleMessage } from '../../../app/mail/__tests__/contract.js'
import {
  harnessBuilt,
  harnessPlugin,
  startHarness,
} from '../../../app/mail/transports/__tests__/harnessCore.js'
import { createPhoneMail } from '../../../app/mail/transports/capacitor.js'
import { createIpcTransport } from '../../../app/mail/transports/ipc.js'

const reachable = await new Promise((resolve) => {
  const socket = net.connect(10443, '127.0.0.1')
  socket.setTimeout(1000)
  socket.on('connect', () => resolve(socket.end() && true))
  socket.on('error', () => resolve(false))
  socket.on('timeout', () => resolve(socket.destroy() && false))
})

const USER = { email: 'contract-b@example.org', pass: 'numori-contract-b' }

/** Stalwart's sign-in page, without the page: its API; returns where it redirects. */
async function stalwartApprove(url, trustedCertificate, password = USER.pass) {
  {
    const http = createHttp({ trustedCertificate })
    const response = await http.request({
      method: 'POST',
      url: 'https://127.0.0.1:10443/api/auth',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        type: 'authCode',
        accountName: USER.email,
        accountSecret: password,
        query: new URL(url).search.slice(1),
      }),
    })
    let reply = JSON.parse(new TextDecoder().decode(response.body))
    // The consent screen, the first time this app asks: Allow.
    if (reply.type === 'consentRequired') {
      const consent = await http.request({
        method: 'POST',
        url: 'https://127.0.0.1:10443/api/auth',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          type: 'authConsent',
          token: reply.token,
          query: new URL(url).search.slice(1),
          consent: true,
        }),
      })
      reply = JSON.parse(new TextDecoder().decode(consent.body))
    }
    if (!reply.location) throw new Error(`Stalwart refused: ${JSON.stringify(reply)}`)
    return reply.location
  }
}
/** The desktop's browser: approve, then follow the redirect to the loopback listener. */
const stalwartBrowser =
  (provider, { password = USER.pass } = {}) =>
  async (url) => {
    await fetch(await stalwartApprove(url, provider.trustedCertificate, password))
  }

if (!reachable) {
  describe.skip('OAuth with Stalwart (not running)', () => it('skipped', () => {}))
} else {
  describe('OAuth with Stalwart', () => {
    it('signs in, then reads over IMAP and sends over SMTP with the token', async () => {
      const provider = await stalwartDevProvider()
      const result = await signIn(provider, {
        loginHint: USER.email,
        openBrowser: stalwartBrowser(provider),
      })
      expect(result.refreshToken).toBeTruthy()

      const tokens = createTokenStore({ providers: () => ({ stalwart: provider }) })
      tokens.remember(result.refreshToken, result.accessToken, result.expiresAt)
      const server = {
        host: '127.0.0.1',
        security: 'tls',
        username: USER.email,
        trustedCertificate: provider.trustedCertificate,
      }
      const config = sanitiseConfig({
        protocol: 'imap',
        incoming: { ...server, port: 10993 },
        outgoing: { ...server, port: 10465 },
        auth: { method: 'oauth2', provider: 'stalwart', refreshToken: result.refreshToken },
      })
      const t = createImapTransport(withTokens(config, tokens))
      await t.connect()
      expect((await t.listFolders()).some((f) => f.path === 'INBOX')).toBe(true)
      await t.verifyOutgoing()
      const sent = await t.send(sampleMessage(90, { from: { name: 'B', address: USER.email } }), {
        from: USER.email,
        to: [USER.email],
      })
      expect(sent.accepted).toEqual([USER.email])

      // A refreshed token works too.
      const renewed = await tokens.accessToken('stalwart', result.refreshToken, { renew: true })
      expect(renewed).toBeTruthy()
      await t.close()
      const again = createImapTransport(withTokens(config, tokens))
      await again.connect()
      await again.close()
    })

    it('refuses an IMAP sign-in with a token the server never issued', async () => {
      const provider = await stalwartDevProvider()
      const server = {
        host: '127.0.0.1',
        port: 10993,
        security: 'tls',
        username: USER.email,
        trustedCertificate: provider.trustedCertificate,
      }
      const t = createImapTransport({
        incoming: server,
        outgoing: { ...server, port: 10465 },
        auth: { method: 'oauth2', token: async () => 'not-a-real-token' },
      })
      await expect(t.connect()).rejects.toMatchObject({ code: 'AUTH_FAILED' })
    })
  })

  describe.skipIf(!harnessBuilt())('OAuth with Stalwart on the phones (the mail core)', () => {
    it('signs in through the system browser step, and the core keeps and uses the tokens', async () => {
      const core = startHarness()
      let devCert = null
      const plugin = harnessPlugin(core, {
        buildInfo: async () => ({ debug: true }),
        authorize: async ({ url, callbackScheme }) => {
          expect(callbackScheme).toBe('mail.numori.app')
          return { url: await stalwartApprove(url, devCert) }
        },
      })
      const mail = createPhoneMail({ plugin, http: {}, platform: 'ios', devOAuth: () => true })
      const probe = await mail.probeCertificate({ host: '127.0.0.1', port: 10443 })
      devCert = probe.value.pem

      // Discovery offers the development sign-in, as Outlook.com's would offer Microsoft's.
      const found = await mail.discover(USER.email)
      expect(found.value.provider.oauth).toBe('stalwart')
      expect((await mail.oauthProviders()).value.map((p) => p.id)).toContain('stalwart')

      const signed = await mail.oauthSignIn({ provider: 'stalwart', email: USER.email })
      expect(signed.ok, JSON.stringify(signed)).toBe(true)
      const { auth, email } = signed.value
      expect(email).toBe(USER.email)
      expect(auth).toMatchObject({ method: 'oauth2', provider: 'stalwart' })
      expect(auth.refreshToken).toBeTruthy()
      // Nothing about the token endpoint is stored with the account.
      expect(auth.tokenUrl).toBeUndefined()

      const imapCert = (await mail.probeCertificate({ host: '127.0.0.1', port: 10993 })).value.pem
      const server = {
        host: '127.0.0.1',
        security: 'tls',
        username: USER.email,
        trustedCertificate: imapCert,
      }
      const account = {
        id: 'phone-oauth',
        protocol: 'imap',
        incoming: { ...server, port: 10993 },
        outgoing: { ...server, port: 10465 },
        auth,
      }
      const tested = await mail.test(account)
      expect(tested.value).toMatchObject({ incoming: { ok: true }, outgoing: { ok: true } })

      const t = createIpcTransport(mail, account)
      await t.connect()
      expect((await t.listFolders()).some((f) => f.path === 'INBOX')).toBe(true)
      const sent = await t.send(sampleMessage(91, { from: { name: 'B', address: USER.email } }), {
        from: USER.email,
        to: [USER.email],
      })
      expect(sent.accepted).toEqual([USER.email])
      await t.close()

      // A refresh token the server never issued is a sign-in that has expired.
      const stale = await mail.test({
        ...account,
        auth: { ...auth, refreshToken: 'not-a-real-token' },
      })
      expect(['AUTH_EXPIRED', 'AUTH_FAILED']).toContain(stale.value.incoming.error.code)
      core.stop()
    })
  })
}
