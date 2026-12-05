/**
 * Signing in with a provider on the phones (RFC 8252), the counterpart of the
 * desktop's electron/mail/oauth/flow.js:
 *
 *   1. The provider's page opens in the system's browser for apps
 *      (ASWebAuthenticationSession on iOS, a Custom Tab on Android), never in
 *      the app: the password goes to the provider's own page.
 *   2. The provider redirects to the app's own scheme, mail.numori.app (the
 *      reverse of a domain Numori controls, RFC 8252 §7.1); `state` must match.
 *   3. The code and the PKCE verifier go to the Rust core, which exchanges
 *      them and keeps the access token (mail-core/src/oauth.rs). The app
 *      stores the refresh token with the account, as on the desktop.
 *
 * Client IDs are baked into the build (runtimeConfig.public.oauth):
 * Microsoft's app registration with the mail.numori.app redirect added, and
 * Google's iOS client. Google does not allow app schemes for Android clients,
 * so Google sign-in is not offered on Android yet (an app password works).
 *
 * Development only (a debug build, with localStorage `numori-dev-oauth` set
 * to `stalwart`): the local Stalwart's OAuth server, as on the desktop.
 */
import { MailError, MAIL_ERROR_CODES as E } from '../errors.js'
import { PROVIDERS, STALWART_DEV, authorizeUrl, pkce, randomToken } from '../oauth/providers.js'
import { createCoreHttp } from './coreHttp.js'

export const REDIRECT_SCHEME = 'mail.numori.app'
const REDIRECT = {
  // Entra wants scheme://host; Google's iOS clients take scheme:/path.
  microsoft: `${REDIRECT_SCHEME}://oauth2redirect`,
  google: `${REDIRECT_SCHEME}:/oauth2redirect`,
  stalwart: `${REDIRECT_SCHEME}://oauth2redirect`,
}

const failure = (error, fallback = E.AUTH_FAILED) => ({
  ok: false,
  error: {
    code: error?.code && Object.values(E).includes(error.code) ? error.code : fallback,
    message: String(error?.message ?? error ?? ''),
  },
})

/**
 * @param {object} options
 * @param {object} options.plugin The MailCore plugin (authorize, buildInfo).
 * @param {object} options.bridge createNativeBridge(…) over the same plugin.
 * @param {string} options.platform 'android' | 'ios'
 * @param {() => { microsoft?: string, googleIos?: string }} options.clients
 * @param {() => boolean} [options.devRequested] Whether development sign-in is asked for.
 */
export function createPhoneOAuth({
  plugin,
  bridge,
  platform,
  clients,
  devRequested = () => false,
}) {
  // The host as the phone sees the development machine.
  const devHost = platform === 'android' ? '10.0.2.2' : '127.0.0.1'
  let dev = null

  /** Development Stalwart, registered once per launch (RFC 7591). */
  const devProvider = () =>
    (dev ??= (async () => {
      const info = await plugin.buildInfo().catch(() => ({}))
      if (!info?.debug || !devRequested()) return null
      const base = `https://${devHost}:${STALWART_DEV.port}`
      const cert = await bridge.probeCertificate({ host: devHost, port: STALWART_DEV.port })
      if (!cert?.ok) return null
      const trustedCertificate = cert.value.pem
      const http = createCoreHttp(bridge, { trustedCertificate })
      const response = await http.request({
        method: 'POST',
        url: `${base}/auth/register`,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Numori Mail (development)',
          redirect_uris: [REDIRECT.stalwart],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          scope: STALWART_DEV.scope,
        }),
      })
      http.close()
      const { client_id: clientId } = JSON.parse(new TextDecoder().decode(response.body))
      if (!clientId) return null
      return {
        id: STALWART_DEV.id,
        name: STALWART_DEV.name,
        authorizeUrl: `${base}/login`,
        tokenUrl: `${base}/auth/token`,
        scope: STALWART_DEV.scope,
        clientId,
        trustedCertificate,
        host: devHost,
      }
    })().catch(() => {
      dev = null
      return null
    }))

  /** Provider id → what signing in needs, for the providers this build has. */
  async function providers() {
    const ids = clients() ?? {}
    const list = {}
    if (ids.microsoft) list.microsoft = { ...PROVIDERS.microsoft, clientId: ids.microsoft }
    if (ids.googleIos && platform === 'ios')
      list.google = { ...PROVIDERS.google, clientId: ids.googleIos }
    const stalwart = await devProvider()
    if (stalwart) list.stalwart = stalwart
    return list
  }

  /** What the core needs to refresh an account's tokens, beyond what is stored. */
  async function complete(auth) {
    if (auth?.method !== 'oauth2') return auth
    const provider = (await providers())[auth.provider]
    const { tokenUrl: _t, trustedCertificate: _c, ...stored } = auth
    if (!provider) return stored
    return {
      ...stored,
      clientId: stored.clientId || provider.clientId,
      ...(provider.id === STALWART_DEV.id
        ? { tokenUrl: provider.tokenUrl, trustedCertificate: provider.trustedCertificate }
        : {}),
    }
  }

  return {
    providers,
    complete,
    devHost,
    /** Whether development sign-in is on (debug build, and asked for). */
    devEnabled: async () => !!(await devProvider()),

    /** `{ provider, email }` → `{ ok, value: { auth, email } }`, as the desktop's mail:oauthSignIn. */
    async signIn(request) {
      const { provider: id, email } = request ?? {}
      const provider = typeof id === 'string' ? ((await providers())[id] ?? null) : null
      if (!provider || (email !== undefined && (typeof email !== 'string' || email.length > 320)))
        return failure({ code: E.PROTOCOL_ERROR, message: 'Invalid sign-in request' })
      try {
        const { verifier, challenge } = await pkce()
        const state = randomToken(16)
        const redirectUri = REDIRECT[provider.id]
        const url = authorizeUrl(provider, { redirectUri, state, challenge, loginHint: email })
        let answer
        try {
          answer = await plugin.authorize({ url, callbackScheme: REDIRECT_SCHEME })
        } catch (error) {
          throw error?.code === 'CANCELLED'
            ? new MailError(E.CANCELLED, 'Sign-in was cancelled')
            : new MailError(E.AUTH_FAILED, error?.message ?? 'The browser could not be opened')
        }
        const params = new URL(answer?.url ?? '').searchParams
        if (params.get('state') !== state)
          throw new MailError(E.AUTH_FAILED, 'The sign-in answer was not for this request')
        const error = params.get('error')
        const code = params.get('code')
        if (error || !code)
          throw error === 'access_denied' || !code
            ? new MailError(E.CANCELLED, 'Sign-in was declined', { oauth: error })
            : new MailError(E.AUTH_FAILED, params.get('error_description') || error, {
                oauth: error,
              })
        const exchanged = await bridge.oauthExchange({
          provider: provider.id,
          clientId: provider.clientId,
          ...(provider.tokenUrl && provider.id === STALWART_DEV.id
            ? { tokenUrl: provider.tokenUrl, trustedCertificate: provider.trustedCertificate }
            : {}),
          code,
          codeVerifier: verifier,
          redirectUri,
        })
        if (!exchanged?.ok) throw exchanged?.error ?? new MailError(E.AUTH_FAILED, 'No answer')
        return {
          ok: true,
          value: {
            auth: {
              method: 'oauth2',
              provider: provider.id,
              refreshToken: exchanged.value.refreshToken,
              clientId: provider.clientId,
            },
            email: exchanged.value.email ?? null,
          },
        }
      } catch (error) {
        return failure(error)
      }
    },
  }
}
