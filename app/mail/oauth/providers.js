/**
 * The sign-in providers' endpoints and scopes, shared by the desktop
 * (electron/mail/oauth/) and the phones (app/mail/transports/phoneOAuth.js).
 * Client IDs are added per platform: each registers its own kind of client
 * with the provider.
 */

export const PROVIDERS = {
  google: {
    id: 'google',
    name: 'Google',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    // Full IMAP/SMTP access is this one scope; Gmail has no narrower one for IMAP.
    scope: 'https://mail.google.com/ openid email',
    // A refresh token is only issued with offline access, and only again on consent.
    authorizeParams: { access_type: 'offline', prompt: 'consent' },
  },
  microsoft: {
    id: 'microsoft',
    name: 'Microsoft',
    authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope:
      'https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid email',
    authorizeParams: { prompt: 'select_account' },
  },
}

/** Development only: the local Stalwart's OAuth server (see electron/mail/oauth/dev.js). */
export const STALWART_DEV = {
  id: 'stalwart',
  name: 'Stalwart (development)',
  port: 10443,
  scope: 'openid offline_access urn:ietf:params:oauth:scope:mail',
}

/** What discovery returns for example.org while the development sign-in is on. */
export function stalwartDevDiscovery(email, host = '127.0.0.1') {
  return {
    source: 'provider',
    protocol: 'imap',
    provider: {
      id: 'stalwart-dev',
      name: 'Stalwart (development)',
      auth: 'oauth',
      oauth: 'stalwart',
      guide: null,
      enableImap: false,
      savesSent: false,
    },
    incoming: { host, port: 10993, security: 'tls', username: email },
    outgoing: { host, port: 10465, security: 'tls', username: email },
    oauthOffered: true,
    jmap: null,
    jmapVia: null,
    exchange: false,
  }
}

/**
 * The provider's sign-in page for an authorization code with PKCE (RFC 7636).
 * @param {{ authorizeUrl: string, clientId: string, scope: string, authorizeParams?: object }} provider
 * @param {{ redirectUri: string, state: string, challenge: string, loginHint?: string }} request
 */
export function authorizeUrl(provider, { redirectUri, state, challenge, loginHint }) {
  const url = new URL(provider.authorizeUrl)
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
    url.searchParams.set(key, value)
  return url.href
}

const base64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

/** A random URL-safe string of `bytes` random bytes. */
export const randomToken = (bytes = 32) =>
  base64url(globalThis.crypto.getRandomValues(new Uint8Array(bytes)))

/** A PKCE verifier and its S256 challenge. */
export async function pkce() {
  const verifier = randomToken(32)
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier),
  )
  return { verifier, challenge: base64url(new Uint8Array(digest)) }
}
