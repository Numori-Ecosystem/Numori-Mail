import { describe, expect, it, vi } from 'vitest'
import { createPhoneOAuth } from '../phoneOAuth.js'

/** The plugin's browser step: answers with the redirect a provider would make. */
function setup({
  platform = 'ios',
  redirect,
  clients = { microsoft: 'ms-client', googleIos: 'g-ios' },
} = {}) {
  const opened = []
  const plugin = {
    buildInfo: vi.fn(async () => ({ debug: false })),
    authorize: vi.fn(async ({ url }) => {
      opened.push(new URL(url))
      return { url: redirect(new URL(url)) }
    }),
  }
  const bridge = {
    oauthExchange: vi.fn(async () => ({
      ok: true,
      value: { refreshToken: 'refresh-1', email: 'ana@outlook.com' },
    })),
  }
  const oauth = createPhoneOAuth({ plugin, bridge, platform, clients: () => clients })
  return { oauth, plugin, bridge, opened }
}

const back = (scheme) => (url) => `${scheme}?code=the-code&state=${url.searchParams.get('state')}`

describe('signing in with a provider on the phones', () => {
  it('opens the provider page with PKCE and the app redirect, and the core exchanges the code', async () => {
    const { oauth, bridge, opened, plugin } = setup({
      redirect: back('mail.numori.app://oauth2redirect'),
    })
    const result = await oauth.signIn({ provider: 'microsoft', email: 'ana@outlook.com' })
    expect(result).toEqual({
      ok: true,
      value: {
        auth: {
          method: 'oauth2',
          provider: 'microsoft',
          refreshToken: 'refresh-1',
          clientId: 'ms-client',
        },
        email: 'ana@outlook.com',
      },
    })
    expect(plugin.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ callbackScheme: 'mail.numori.app' }),
    )
    const url = opened[0]
    expect(url.origin).toBe('https://login.microsoftonline.com')
    expect(url.searchParams.get('redirect_uri')).toBe('mail.numori.app://oauth2redirect')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('login_hint')).toBe('ana@outlook.com')
    const sent = bridge.oauthExchange.mock.calls[0][0]
    expect(sent).toMatchObject({ provider: 'microsoft', clientId: 'ms-client', code: 'the-code' })
    // The verifier matches the challenge the page was given.
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(sent.codeVerifier),
    )
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    expect(url.searchParams.get('code_challenge')).toBe(challenge)
    // No token endpoint or certificate is sent for a real provider: the core has its own.
    expect(sent.tokenUrl).toBeUndefined()
  })

  it('refuses an answer for another request', async () => {
    const { oauth, bridge } = setup({
      redirect: () => 'mail.numori.app://oauth2redirect?code=x&state=forged',
    })
    const result = await oauth.signIn({ provider: 'microsoft' })
    expect(result).toMatchObject({ ok: false, error: { code: 'AUTH_FAILED' } })
    expect(bridge.oauthExchange).not.toHaveBeenCalled()
  })

  it('reports a closed browser or a declined consent as cancelled', async () => {
    const closed = setup({ redirect: () => '' })
    closed.plugin.authorize.mockRejectedValueOnce(
      Object.assign(new Error('closed'), { code: 'CANCELLED' }),
    )
    expect(await closed.oauth.signIn({ provider: 'microsoft' })).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED' },
    })
    const declined = setup({
      redirect: (url) =>
        `mail.numori.app://oauth2redirect?error=access_denied&state=${url.searchParams.get('state')}`,
    })
    expect(await declined.oauth.signIn({ provider: 'microsoft' })).toMatchObject({
      ok: false,
      error: { code: 'CANCELLED' },
    })
  })

  it('offers Google on iOS only, and nothing without a client ID', async () => {
    expect(
      Object.keys(await setup({ platform: 'ios', redirect: () => '' }).oauth.providers()),
    ).toEqual(['microsoft', 'google'])
    expect(
      Object.keys(await setup({ platform: 'android', redirect: () => '' }).oauth.providers()),
    ).toEqual(['microsoft'])
    expect(await setup({ clients: {}, redirect: () => '' }).oauth.providers()).toEqual({})
    const unknown = await setup({ clients: {}, redirect: () => '' }).oauth.signIn({
      provider: 'microsoft',
    })
    expect(unknown).toMatchObject({ ok: false, error: { code: 'PROTOCOL_ERROR' } })
  })

  it('gives the core the client an account was signed in with, and this build’s otherwise', async () => {
    const { oauth } = setup({ redirect: () => '' })
    const stored = {
      method: 'oauth2',
      provider: 'microsoft',
      refreshToken: 'r',
      tokenUrl: 'https://evil.example/',
    }
    expect(await oauth.complete(stored)).toEqual({
      method: 'oauth2',
      provider: 'microsoft',
      refreshToken: 'r',
      clientId: 'ms-client',
    })
    expect(await oauth.complete({ ...stored, clientId: 'desktop-client' })).toMatchObject({
      clientId: 'desktop-client',
    })
    expect(await oauth.complete({ method: 'password', password: 'x' })).toEqual({
      method: 'password',
      password: 'x',
    })
  })

  it('never turns on the development sign-in in a release build', async () => {
    const plugin = { buildInfo: async () => ({ debug: false }) }
    const bridge = { probeCertificate: vi.fn() }
    const oauth = createPhoneOAuth({
      plugin,
      bridge,
      platform: 'android',
      clients: () => ({}),
      devRequested: () => true,
    })
    expect(await oauth.devEnabled()).toBe(false)
    expect(bridge.probeCertificate).not.toHaveBeenCalled()
  })
})
