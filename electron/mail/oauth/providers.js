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
import { PROVIDERS } from '../../../app/mail/oauth/providers.js'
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

/**
 * The client IDs file: beside the bundled main process in a package
 * (electron-dist/), or in electron/ when running from the repository.
 */
function clientFile() {
  for (const path of [
    join(here, 'oauth-clients.json'),
    join(here, '..', '..', 'oauth-clients.json'),
  ]) {
    try {
      return JSON.parse(readFileSync(path, 'utf8'))
    } catch {
      // Not there; try the next place.
    }
  }
  return {}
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
      ...PROVIDERS.google,
      clientId: google,
      clientSecret: pick('NUMORI_GOOGLE_CLIENT_SECRET') || undefined,
      redirectHost: '127.0.0.1',
    }
  }
  const microsoft = pick('NUMORI_MICROSOFT_CLIENT_ID')
  if (microsoft) {
    providers.microsoft = {
      ...PROVIDERS.microsoft,
      clientId: microsoft,
      // Entra matches "http://localhost" with any port for public clients.
      redirectHost: 'localhost',
    }
  }
  return providers
}
