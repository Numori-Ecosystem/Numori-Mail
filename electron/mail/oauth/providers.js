/**
 * OAuth sign-in providers: who the app can sign in with, and how.
 *
 * Numori Mail is a public client (RFC 8252): it cannot keep a secret, so it
 * signs in with the authorization code flow and PKCE, through the system
 * browser and a one-time loopback redirect. The app's client IDs are
 * registered by Numori with each provider and are not secrets. They are read
 * from `electron/oauth-clients.json`, written at build time by
 * scripts/oauth-config.mjs from the environment, or straight from the
 * environment in development:
 *
 *   NUMORI_GOOGLE_CLIENT_ID, NUMORI_GOOGLE_CLIENT_SECRET
 *     Google's "Desktop app" client. Google calls the second value a secret
 *     but documents that it is not one for installed apps; the token
 *     endpoint wants it all the same.
 *   NUMORI_MICROSOFT_CLIENT_ID
 *     A Microsoft Entra app registration ("Mobile and desktop
 *     applications", redirect http://localhost), multi-tenant and personal
 *     accounts.
 *
 * A provider without a client ID is not offered.
 *
 * Development only (unpackaged, NUMORI_DEV_OAUTH=stalwart): the local
 * Stalwart server's own OAuth server, for testing the whole flow against a
 * real authorization server and real IMAP/SMTP sign-in (dev.js).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))

/**
 * @typedef {object} OAuthProvider
 * @property {string} id
 * @property {string} name
 * @property {string} authorizeUrl
 * @property {string} tokenUrl
 * @property {string} scope
 * @property {string} clientId
 * @property {string} [clientSecret]
 * @property {Record<string, string>} [authorizeParams]
 * @property {'127.0.0.1' | 'localhost'} redirectHost
 * @property {string} [trustedCertificate] Pinned certificate (development server).
 */

function clientFile() {
  try {
    return JSON.parse(readFileSync(join(here, '..', '..', 'oauth-clients.json'), 'utf8'))
  } catch {
    return {}
  }
}

/**
 * @param {Record<string, string | undefined>} [env]
 * @param {object} [file]
 * @returns {Record<string, OAuthProvider>}
 */
export function oauthProviders(env = process.env, file = clientFile()) {
  const pick = (key) => env[key] || file[key] || ''
  const providers = {}
  const google = pick('NUMORI_GOOGLE_CLIENT_ID')
  if (google) {
    providers.google = {
      id: 'google',
      name: 'Google',
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      // Full IMAP/SMTP access is this one scope; Gmail has no narrower one for IMAP.
      scope: 'https://mail.google.com/ openid email',
      clientId: google,
      clientSecret: pick('NUMORI_GOOGLE_CLIENT_SECRET') || undefined,
      // A refresh token is only issued with offline access, and only again on consent.
      authorizeParams: { access_type: 'offline', prompt: 'consent' },
      redirectHost: '127.0.0.1',
    }
  }
  const microsoft = pick('NUMORI_MICROSOFT_CLIENT_ID')
  if (microsoft) {
    providers.microsoft = {
      id: 'microsoft',
      name: 'Microsoft',
      authorizeUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
      scope:
        'https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid email',
      clientId: microsoft,
      authorizeParams: { prompt: 'select_account' },
      // Entra matches "http://localhost" with any port for public clients.
      redirectHost: 'localhost',
    }
  }
  return providers
}
