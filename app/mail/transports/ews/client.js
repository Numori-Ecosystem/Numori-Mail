/**
 * Signed-in XML requests to an Exchange server: EWS SOAP and Autodiscover.
 *
 * Signs in the way the server asks (its 401's WWW-Authenticate): Basic on
 * every request, or NTLM once per connection. NTLM is bound to the TLS
 * connection with the certificate hash the http layer reports, as
 * Extended Protection requires. A connection is a `channel` of the http
 * layer; a push stream uses a channel of its own, signed in separately.
 */
import { MailError, MAIL_ERROR_CODES as E } from '../../errors.js'
import { authenticate, negotiate, pickScheme, toBase64 } from './ntlm.js'

/**
 * @param {object} options
 * @param {string} options.url
 * @param {string} options.username `user@domain`, `DOMAIN\user` or `user`.
 * @param {{ method: 'password', password: string } | { method: 'oauth2', accessToken: string }} options.auth
 * @param {object} options.http
 */
export function createEwsClient({ url, username, auth, http }) {
  const host = (() => {
    try {
      return new URL(url).hostname
    } catch {
      return ''
    }
  })()
  /** 'Basic' | 'NTLM' | 'Negotiate', once the server has said. */
  let scheme = null
  const signedIn = new Set()

  const basic = () => `Basic ${toBase64(new TextEncoder().encode(`${username}:${auth.password}`))}`

  async function ntlm(send, channel) {
    const first = await send(`${scheme} ${negotiate()}`)
    if (first.status !== 401) return first
    const picked = pickScheme(first.headers['www-authenticate'])
    if (!picked?.challenge)
      throw new MailError(E.AUTH_FAILED, 'The server did not continue NTLM sign-in')
    const token = authenticate({
      challenge: picked.challenge,
      username,
      password: auth.password,
      host,
      tlsServerEndPoint: first.tlsServerEndPoint,
    })
    const response = await send(`${scheme} ${token}`)
    if (response.status !== 401) signedIn.add(channel)
    return response
  }

  return {
    url,

    /**
     * POST an XML body; returns the response text. Rejects with AUTH_FAILED
     * when the server refuses the credentials, UNSUPPORTED on 404.
     */
    async post(xml, { channel = 'main', contentType = 'text/xml; charset=utf-8' } = {}) {
      const send = (authorization) =>
        http.request({
          method: 'POST',
          url,
          channel,
          headers: {
            'Content-Type': contentType,
            Accept: 'text/xml',
            ...(authorization ? { Authorization: authorization } : {}),
          },
          body: xml,
        })

      let response
      if (auth.method === 'oauth2') response = await send(`Bearer ${auth.accessToken}`)
      else if (scheme === 'Basic') response = await send(basic())
      else if (scheme && signedIn.has(channel)) {
        response = await send()
        // A new connection (the server closed the old one) signs in again.
        if (response.status === 401) {
          signedIn.delete(channel)
          response = await ntlm(send, channel)
        }
      } else if (scheme) response = await ntlm(send, channel)
      else {
        // First request: find out what the server accepts.
        response = await send()
        if (response.status === 401) {
          const picked = pickScheme(response.headers['www-authenticate'])
          if (!picked)
            throw new MailError(E.AUTH_FAILED, 'The server offers no sign-in this app supports')
          scheme = picked.scheme
          response = scheme === 'Basic' ? await send(basic()) : await ntlm(send, channel)
        }
      }

      if (response.status === 401 || response.status === 403)
        throw new MailError(E.AUTH_FAILED, 'The server did not accept the username or password')
      if (response.status === 404)
        throw new MailError(E.UNSUPPORTED, 'Nothing answers at this address')
      if (response.status === 503 || response.status === 429)
        throw new MailError(E.SERVER_ERROR, 'The server is busy')
      const body = new TextDecoder().decode(response.body)
      // SOAP faults come with status 500; anything else without XML is an error page.
      if (!/^\s*(<\?xml|<[\w:]*(Envelope|Autodiscover))/i.test(body)) {
        if (response.status >= 500)
          throw new MailError(E.SERVER_ERROR, `Server error ${response.status}`)
        throw new MailError(E.PROTOCOL_ERROR, `Unexpected response (${response.status})`)
      }
      return body
    },

    /** The Authorization header a stream on a signed-in channel needs (none for NTLM). */
    streamAuthorization() {
      if (auth.method === 'oauth2') return `Bearer ${auth.accessToken}`
      return scheme === 'Basic' ? basic() : null
    },

    /** The connection of a channel was lost or refused: sign it in again next time. */
    forget(channel) {
      signedIn.delete(channel)
    },

    reset() {
      signedIn.clear()
    },
  }
}
