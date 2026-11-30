/**
 * OAuth sign-in (flow.js) and access tokens (tokens.js), against a small
 * authorization server that checks what a real one does: the client ID, an
 * https token endpoint, PKCE S256, the loopback redirect and `state`.
 */
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { idTokenClaims, signIn } from '../oauth/flow.js'
import { createTokenStore } from '../oauth/tokens.js'
import { oauthProviders } from '../oauth/providers.js'
import { sanitiseConfig, withTokens } from '../sessions.js'

const dir = mkdtempSync(join(tmpdir(), 'oauth-'))
execSync(
  `openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1 ` +
    `-keyout ${dir}/key.pem -out ${dir}/cert.pem 2>/dev/null`,
)
const cert = readFileSync(`${dir}/cert.pem`, 'utf8')
const key = readFileSync(`${dir}/key.pem`, 'utf8')

const b64url = (s) => Buffer.from(s).toString('base64url')
const idToken = (claims) => `${b64url('{"alg":"none"}')}.${b64url(JSON.stringify(claims))}.`

/** codes → { challenge, redirectUri } ; refresh tokens → generation */
const codes = new Map()
const refreshTokens = new Map()
const seen = { refreshes: 0 }
let server
let provider

beforeAll(async () => {
  server = https.createServer({ cert, key }, (req, res) => {
    const url = new URL(req.url, 'https://127.0.0.1')
    if (url.pathname === '/authorize') {
      const p = url.searchParams
      const ok =
        p.get('client_id') === 'test-client' &&
        p.get('response_type') === 'code' &&
        p.get('code_challenge_method') === 'S256' &&
        /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(p.get('redirect_uri')) &&
        p.get('login_hint') === 'ana@example.com' &&
        p.get('access_type') === 'offline'
      const target = new URL(p.get('redirect_uri'))
      target.searchParams.set('state', p.get('state'))
      if (!ok || p.get('deny'))
        target.searchParams.set('error', ok ? 'access_denied' : 'invalid_request')
      else {
        const code = `code-${codes.size}`
        codes.set(code, { challenge: p.get('code_challenge'), redirectUri: p.get('redirect_uri') })
        target.searchParams.set('code', code)
      }
      res.writeHead(302, { Location: target.href }).end()
      return
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        const p = new URLSearchParams(body)
        const reply = (status, data) => {
          res.writeHead(status, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(data))
        }
        if (p.get('client_id') !== 'test-client' || p.get('client_secret') !== 'not-secret')
          return reply(401, { error: 'invalid_client' })
        if (p.get('grant_type') === 'authorization_code') {
          const entry = codes.get(p.get('code'))
          codes.delete(p.get('code'))
          const verified =
            entry &&
            entry.redirectUri === p.get('redirect_uri') &&
            createHash('sha256')
              .update(p.get('code_verifier') ?? '')
              .digest('base64url') === entry.challenge
          if (!verified) return reply(400, { error: 'invalid_grant' })
          refreshTokens.set('rt-0', 0)
          return reply(200, {
            access_token: 'at-0',
            refresh_token: 'rt-0',
            expires_in: 3600,
            id_token: idToken({ email: 'Ana@Example.com' }),
          })
        }
        if (p.get('grant_type') === 'refresh_token') {
          seen.refreshes++
          const rt = p.get('refresh_token')
          if (!refreshTokens.has(rt)) return reply(400, { error: 'invalid_grant' })
          // Rotates, like Microsoft.
          const next = refreshTokens.get(rt) + 1
          refreshTokens.set(`rt-${next}`, next)
          return reply(200, {
            access_token: `at-${next}`,
            refresh_token: `rt-${next}`,
            expires_in: 3600,
          })
        }
        reply(400, { error: 'unsupported_grant_type' })
      })
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `https://127.0.0.1:${server.address().port}`
  provider = {
    id: 'test',
    name: 'Test',
    authorizeUrl: `${base}/authorize`,
    tokenUrl: `${base}/token`,
    scope: 'mail',
    clientId: 'test-client',
    clientSecret: 'not-secret',
    authorizeParams: { access_type: 'offline' },
    redirectHost: '127.0.0.1',
    trustedCertificate: cert,
  }
})

afterAll(() => server?.close())

/** A browser: follow the authorization redirect to the app's loopback listener. */
const browser =
  (extra = {}) =>
  async (url) => {
    const u = new URL(url)
    for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v)
    const r = await new Promise((resolve, reject) =>
      https.get(u, { ca: cert }, resolve).on('error', reject),
    )
    r.resume()
    await fetch(r.headers.location)
  }

describe('signing in (authorization code + PKCE, loopback)', () => {
  it('returns the refresh token and the signed-in address', async () => {
    const result = await signIn(provider, { loginHint: 'ana@example.com', openBrowser: browser() })
    expect(result).toMatchObject({
      accessToken: 'at-0',
      refreshToken: 'rt-0',
      email: 'ana@example.com',
    })
    expect(result.expiresAt).toBeGreaterThan(Date.now() + 3_000_000)
  })

  it('ignores a callback with the wrong state, and waits for the real one', async () => {
    const result = await signIn(provider, {
      loginHint: 'ana@example.com',
      openBrowser: async (url) => {
        const redirect = new URL(url).searchParams.get('redirect_uri')
        const forged = await fetch(`${redirect}?code=stolen&state=forged`)
        expect(forged.status).toBe(400)
        await browser()(url)
      },
    })
    expect(result.refreshToken).toBe('rt-0')
  })

  it('reports a declined sign-in as CANCELLED', async () => {
    await expect(
      signIn(provider, { loginHint: 'ana@example.com', openBrowser: browser({ deny: '1' }) }),
    ).rejects.toMatchObject({ code: 'CANCELLED' })
  })

  it('gives up when nobody signs in', async () => {
    await expect(
      signIn(provider, { loginHint: 'ana@example.com', openBrowser: () => {}, timeout: 100 }),
    ).rejects.toMatchObject({ code: 'CANCELLED' })
  })

  it('reads ID token claims', () => {
    expect(idTokenClaims(idToken({ email: 'x@y.z' }))).toEqual({ email: 'x@y.z' })
    expect(idTokenClaims('garbage')).toEqual({})
  })
})

describe('access tokens', () => {
  const store = () => createTokenStore({ providers: () => ({ test: provider }) })

  it('uses a fresh token, refreshes near expiry, and reports a rotated refresh token', async () => {
    refreshTokens.set('rt-0', 0)
    const tokens = store()
    tokens.remember('rt-0', 'at-0', Date.now() + 3_600_000)
    const onRotate = vi.fn()
    expect(await tokens.accessToken('test', 'rt-0', { onRotate })).toBe('at-0')
    expect(onRotate).not.toHaveBeenCalled()

    const before = seen.refreshes
    tokens.remember('rt-0', 'at-0', Date.now() + 60_000) // inside the early window
    const [a, b] = await Promise.all([
      tokens.accessToken('test', 'rt-0', { onRotate }),
      tokens.accessToken('test', 'rt-0', { onRotate }),
    ])
    expect(seen.refreshes - before).toBe(1)
    expect(a).toBe('at-1')
    expect(b).toBe('at-1')
    expect(onRotate).toHaveBeenCalledWith('rt-1')
    // A session still holding the old refresh token gets the new one.
    expect(tokens.latest('rt-0')).toBe('rt-1')
  })

  it('renews on request', async () => {
    refreshTokens.set('rt-0', 0)
    const tokens = store()
    tokens.remember('rt-0', 'at-0', Date.now() + 3_600_000)
    expect(await tokens.accessToken('test', 'rt-0', { renew: true })).toBe('at-1')
  })

  it('turns a revoked refresh token into AUTH_EXPIRED', async () => {
    await expect(store().accessToken('test', 'revoked')).rejects.toMatchObject({
      code: 'AUTH_EXPIRED',
    })
  })

  it('refuses a provider this build does not have', async () => {
    await expect(store().accessToken('nope', 'rt')).rejects.toMatchObject({ code: 'UNSUPPORTED' })
  })
})

describe('configuration', () => {
  it('offers only providers with a client ID', () => {
    expect(Object.keys(oauthProviders({}, {}))).toEqual([])
    const both = oauthProviders(
      { NUMORI_GOOGLE_CLIENT_ID: 'g', NUMORI_MICROSOFT_CLIENT_ID: 'm' },
      {},
    )
    expect(Object.keys(both).sort()).toEqual(['google', 'microsoft'])
    expect(both.google.scope).toContain('https://mail.google.com/')
    expect(both.microsoft.scope).toContain('IMAP.AccessAsUser.All')
    expect(oauthProviders({}, { NUMORI_MICROSOFT_CLIENT_ID: 'from-file' }).microsoft.clientId).toBe(
      'from-file',
    )
  })

  it('passes OAuth accounts to IMAP only, as a provider and a refresh token', () => {
    const server = {
      host: 'imap.example.com',
      port: 993,
      security: 'tls',
      username: 'ana@example.com',
    }
    const base = { incoming: server, outgoing: { ...server, port: 465 } }
    const auth = {
      method: 'oauth2',
      provider: 'google',
      refreshToken: 'rt',
      accessToken: 'leaked?',
    }
    const clean = sanitiseConfig({ protocol: 'imap', ...base, auth })
    expect(clean.auth).toEqual({ method: 'oauth2', provider: 'google', refreshToken: 'rt' })
    expect(sanitiseConfig({ protocol: 'pop3', ...base, auth })).toBeNull()
    expect(
      sanitiseConfig({ protocol: 'imap', ...base, auth: { ...auth, provider: '../x' } }),
    ).toBeNull()
    expect(
      sanitiseConfig({ protocol: 'imap', ...base, auth: { ...auth, refreshToken: '' } }),
    ).toBeNull()

    const tokens = { accessToken: vi.fn(async () => 'at') }
    const live = withTokens(clean, tokens)
    expect(live.auth.refreshToken).toBeUndefined()
    return live.auth.token({ renew: true }).then((t) => {
      expect(t).toBe('at')
      expect(tokens.accessToken).toHaveBeenCalledWith(
        'google',
        'rt',
        expect.objectContaining({ renew: true }),
      )
    })
  })
})
