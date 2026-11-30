/**
 * OAuth end to end against a real authorization server: the development
 * Stalwart's. Sign in through its sign-in API (what its sign-in page does),
 * exchange the code with PKCE, then sign in to IMAP and SMTP with the access
 * token (XOAUTH2 / OAUTHBEARER), and refresh it. Skipped when Stalwart is not
 * running.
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

const reachable = await new Promise((resolve) => {
  const socket = net.connect(10443, '127.0.0.1')
  socket.setTimeout(1000)
  socket.on('connect', () => resolve(socket.end() && true))
  socket.on('error', () => resolve(false))
  socket.on('timeout', () => resolve(socket.destroy() && false))
})

const USER = { email: 'contract-b@example.org', pass: 'numori-contract-b' }

/** Stalwart's sign-in page, without the page: its API, then the redirect. */
const stalwartBrowser =
  (provider, { password = USER.pass } = {}) =>
  async (url) => {
    const http = createHttp({ trustedCertificate: provider.trustedCertificate })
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
    await fetch(reply.location)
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
}
