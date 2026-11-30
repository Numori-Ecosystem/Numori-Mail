/**
 * The OAuth 2.0 authorization code flow for a native app (RFC 8252), with
 * PKCE (RFC 7636), and token requests.
 *
 *   1. A one-time HTTP listener on the loopback address, at a random port.
 *   2. The provider's sign-in page opens in the system browser (never in the
 *      app: the user's password goes to the provider's own page, and the
 *      browser shows whose page it is).
 *   3. The provider redirects to the listener with a code; `state` must
 *      match, so another page cannot inject a code.
 *   4. The code and the PKCE verifier are exchanged for tokens. Without the
 *      verifier, which never left this process, a stolen code is useless.
 *
 * The listener answers only its one callback path, closes after the first
 * answer, and gives up after five minutes.
 */
import http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { MailError, MAIL_ERROR_CODES as E } from '../../../app/mail/errors.js'
import { createHttp } from '../http.js'

const SIGN_IN_TIMEOUT = 5 * 60_000

const base64url = (bytes) => Buffer.from(bytes).toString('base64url')

/** The page the browser shows after the redirect: no scripts, no outside resources. */
const page = (title, text) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
  `<title>${title}</title><style>body{font:16px system-ui,sans-serif;margin:15vh auto;max-width:28rem;padding:0 1rem;color:#222}` +
  '@media(prefers-color-scheme:dark){body{background:#111;color:#eee}}</style></head>' +
  `<body><h1 style="font-size:1.25rem">${title}</h1><p>${text}</p></body></html>`

/** The claims of an ID token, read without checking the signature: it came straight from the token endpoint over TLS. */
export function idTokenClaims(idToken) {
  try {
    return JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8'))
  } catch {
    return {}
  }
}

/**
 * POST to a token endpoint.
 * @param {import('./providers.js').OAuthProvider} provider
 * @param {Record<string, string>} params
 */
export async function tokenRequest(provider, params, { request } = {}) {
  const send = request ?? createHttp({ trustedCertificate: provider.trustedCertificate }).request
  const body = new URLSearchParams({
    client_id: provider.clientId,
    ...(provider.clientSecret ? { client_secret: provider.clientSecret } : {}),
    ...params,
  }).toString()
  const response = await send({
    method: 'POST',
    url: provider.tokenUrl,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  })
  let data = {}
  try {
    data = JSON.parse(new TextDecoder().decode(response.body))
  } catch {
    // An error page instead of JSON.
  }
  if (response.status >= 200 && response.status < 300 && data.access_token) {
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? null,
      expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 3600) * 1000,
      idToken: data.id_token ?? null,
      username: data.username ?? null,
    }
  }
  // invalid_grant: the refresh token was revoked, expired, or the password changed.
  if (data.error === 'invalid_grant')
    throw new MailError(E.AUTH_EXPIRED, data.error_description || 'Sign-in has expired', {
      oauth: data.error,
    })
  if (response.status >= 500)
    throw new MailError(E.SERVER_ERROR, `Token endpoint error ${response.status}`)
  throw new MailError(
    E.AUTH_FAILED,
    data.error_description || data.error || `Token request refused (${response.status})`,
    {
      oauth: data.error,
    },
  )
}

/**
 * Sign in with a provider.
 *
 * @param {import('./providers.js').OAuthProvider} provider
 * @param {object} options
 * @param {string} [options.loginHint] The address, so the provider skips its account picker.
 * @param {(url: string) => Promise<void> | void} options.openBrowser
 * @param {number} [options.timeout]
 * @returns {Promise<{ accessToken: string, refreshToken: string, expiresAt: number, email: string | null }>}
 */
export async function signIn(
  provider,
  { loginHint, openBrowser, timeout = SIGN_IN_TIMEOUT, request },
) {
  const verifier = base64url(randomBytes(32))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  const state = base64url(randomBytes(16))

  let finish
  const result = new Promise((resolve, reject) => (finish = { resolve, reject }))
  // Awaited below; this only keeps an early rejection from being reported as unhandled.
  result.catch(() => {})
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method !== 'GET' || url.pathname !== '/callback') {
      res.writeHead(404).end()
      return
    }
    const params = url.searchParams
    if (params.get('state') !== state) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(
        page(
          'Sign-in not recognised',
          'This page was not opened by Numori Mail. You can close it.',
        ),
      )
      return
    }
    const error = params.get('error')
    const code = params.get('code')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
    if (error || !code) {
      res.end(
        page(
          'Sign-in stopped',
          'Nothing was changed. You can close this page and return to Numori Mail.',
        ),
      )
      finish.reject(
        error === 'access_denied' || !code
          ? new MailError(E.CANCELLED, 'Sign-in was declined', { oauth: error })
          : new MailError(E.AUTH_FAILED, params.get('error_description') || error, {
              oauth: error,
            }),
      )
    } else {
      res.end(page('Signed in', 'You can close this page and return to Numori Mail.'))
      finish.resolve(code)
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address()
  const redirectUri = `http://${provider.redirectHost}:${port}/callback`
  const timer = setTimeout(
    () => finish.reject(new MailError(E.CANCELLED, 'Sign-in took too long')),
    timeout,
  )

  try {
    const authorize = new URL(provider.authorizeUrl)
    for (const [key, value] of Object.entries({
      client_id: provider.clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: provider.scope,
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      ...(loginHint ? { login_hint: loginHint } : {}),
      ...provider.authorizeParams,
    }))
      authorize.searchParams.set(key, value)
    await openBrowser(authorize.href)
    const code = await result
    const tokens = await tokenRequest(
      provider,
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      },
      { request },
    )
    if (!tokens.refreshToken)
      throw new MailError(E.AUTH_FAILED, 'The provider gave no refresh token')
    const claims = idTokenClaims(tokens.idToken)
    const email =
      String(claims.email ?? claims.preferred_username ?? tokens.username ?? '').toLowerCase() ||
      null
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
      email,
    }
  } finally {
    clearTimeout(timer)
    server.close()
    server.closeAllConnections?.()
  }
}
