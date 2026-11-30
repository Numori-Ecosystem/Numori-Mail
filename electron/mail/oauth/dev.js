/**
 * Development only: the local Stalwart server (docker-compose.dev.yml) as an
 * OAuth provider, so the whole sign-in can be tried and tested for real —
 * Stalwart's own sign-in page, its token endpoint, and IMAP and SMTP signed
 * in with the token — without Google or Microsoft.
 *
 * Enabled with NUMORI_DEV_OAUTH=stalwart in an unpackaged app. Addresses at
 * example.org then come back from discovery as a provider that needs this
 * sign-in, exactly as Outlook.com addresses need Microsoft's.
 */
import { createHttp } from '../http.js'
import { probeCertificate } from '../certificate.js'

const BASE = 'https://127.0.0.1:10443'
const SCOPE = 'openid offline_access urn:ietf:params:oauth:scope:mail'

/** @returns {Promise<import('./providers.js').OAuthProvider>} */
export async function stalwartDevProvider() {
  const { pem } = await probeCertificate({ host: '127.0.0.1', port: 10443 })
  const http = createHttp({ trustedCertificate: pem })
  // Dynamic client registration (RFC 7591); Stalwart allows any loopback port.
  const response = await http.request({
    method: 'POST',
    url: `${BASE}/auth/register`,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Numori Mail (development)',
      redirect_uris: ['http://127.0.0.1/callback'],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      scope: SCOPE,
    }),
  })
  const { client_id: clientId } = JSON.parse(new TextDecoder().decode(response.body))
  if (!clientId) throw new Error('Stalwart did not register the client')
  return {
    id: 'stalwart',
    name: 'Stalwart (development)',
    authorizeUrl: `${BASE}/login`,
    tokenUrl: `${BASE}/auth/token`,
    scope: SCOPE,
    clientId,
    redirectHost: '127.0.0.1',
    trustedCertificate: pem,
  }
}

/** What discovery returns for example.org while the development sign-in is on. */
export function stalwartDevDiscovery(email) {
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
    incoming: { host: '127.0.0.1', port: 10993, security: 'tls', username: email },
    outgoing: { host: '127.0.0.1', port: 10465, security: 'tls', username: email },
    oauthOffered: true,
    jmap: null,
    jmapVia: null,
    exchange: false,
  }
}
