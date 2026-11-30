/**
 * Exchange Autodiscover (POX, [MS-OXDISCO]): finding the EWS address of an
 * on-premises Exchange mailbox from the email address and password.
 *
 * The candidates are the two standard addresses on the user's own domain,
 * then the host a `_autodiscover._tcp` SRV record names. Each is HTTPS with
 * the certificate checked, and credentials go only to these. A response may
 * redirect to another address of the user's (redirectAddr) or another
 * Autodiscover URL (redirectUrl, https only); at most two redirects are
 * followed. The plain-HTTP redirect method is not used.
 *
 * The result lists the EWS URLs the server gave, the external one first, as
 * a client outside the company network needs it.
 */
import { MailError, MAIL_ERROR_CODES as E } from '../../errors.js'
import { createEwsClient } from './client.js'
import { all, esc, one, parseXml, text } from './soap.js'

const REQUEST_SCHEMA =
  'http://schemas.microsoft.com/exchange/autodiscover/outlook/requestschema/2006'
const RESPONSE_SCHEMA =
  'http://schemas.microsoft.com/exchange/autodiscover/outlook/responseschema/2006a'

const request = (email) =>
  '<?xml version="1.0" encoding="utf-8"?>' +
  `<Autodiscover xmlns="${REQUEST_SCHEMA}"><Request>` +
  `<EMailAddress>${esc(email)}</EMailAddress>` +
  `<AcceptableResponseSchema>${RESPONSE_SCHEMA}</AcceptableResponseSchema>` +
  '</Request></Autodiscover>'

/** Read a POX response: EWS URLs, or a redirect. */
export function readAutodiscover(xml) {
  const response = one(one(parseXml(xml), 'Autodiscover'), 'Response')
  const error = one(response, 'Error')
  if (error)
    throw new MailError(E.UNSUPPORTED, text(error, 'Message') || 'Autodiscover found no mailbox')
  const account = one(response, 'Account')
  const action = text(account, 'Action')
  if (action === 'redirectAddr') return { redirectAddr: text(account, 'RedirectAddr') }
  if (action === 'redirectUrl') return { redirectUrl: text(account, 'RedirectUrl') }
  // External first, then the HTTP-only and internal ones (Exchange 2016+
  // lists EXHTTP; older servers EXPR and EXCH).
  const rank = { EXPR: 0, EXHTTP: 1, EXCH: 2 }
  const urls = all(account, 'Protocol')
    .map((p) => ({ type: text(p, 'Type') ?? p?.['@Type'], url: text(p, 'EwsUrl') }))
    .filter((p) => p.url && /^https:\/\//i.test(p.url))
    .sort((a, b) => (rank[a.type] ?? 9) - (rank[b.type] ?? 9))
    .map((p) => p.url)
  return { ewsUrls: [...new Set(urls)] }
}

/**
 * @param {object} options
 * @param {string} options.email
 * @param {string} options.username
 * @param {string} options.password
 * @param {object} deps
 * @param {object} deps.http
 * @param {(name: string) => Promise<Array<{ name: string, port: number }>>} [deps.resolveSrv]
 * @param {string[]} [deps.candidates] Override the addresses tried (tests).
 * @returns {Promise<{ ewsUrls: string[] }>}
 */
export async function autodiscover(
  { email, username, password },
  { http, resolveSrv, candidates },
) {
  const standard = async (address) => {
    const domain = address.split('@')[1]
    if (!domain) throw new MailError(E.PROTOCOL_ERROR, 'Not an email address')
    const list = [
      `https://${domain}/autodiscover/autodiscover.xml`,
      `https://autodiscover.${domain}/autodiscover/autodiscover.xml`,
    ]
    const srv = (await resolveSrv?.(`_autodiscover._tcp.${domain}`)?.catch(() => [])) ?? []
    for (const record of srv) {
      if (!record?.name) continue
      const port = record.port && record.port !== 443 ? `:${record.port}` : ''
      list.push(`https://${record.name}${port}/autodiscover/autodiscover.xml`)
    }
    return list
  }

  let address = email
  let urls = candidates ?? null
  let lastError = null
  for (let hop = 0; hop <= 2; hop++) {
    let redirect = null
    for (const url of urls ?? (await standard(address))) {
      const client = createEwsClient({
        url,
        username,
        auth: { method: 'password', password },
        http,
      })
      try {
        const result = readAutodiscover(await client.post(request(address)))
        if (result.ewsUrls?.length) return { ewsUrls: result.ewsUrls }
        if (result.redirectAddr?.includes('@')) {
          redirect = { address: result.redirectAddr }
          break
        }
        if (/^https:\/\//i.test(result.redirectUrl ?? '')) {
          redirect = { urls: [result.redirectUrl] }
          break
        }
      } catch (error) {
        // A wrong password is final; anything else, try the next address.
        if (error?.code === E.AUTH_FAILED) throw error
        lastError = error
      }
    }
    if (!redirect) break
    address = redirect.address ?? address
    urls = redirect.urls ?? null
  }
  throw lastError?.code === E.TLS_ERROR
    ? lastError
    : new MailError(E.UNSUPPORTED, 'No Exchange server was found for this address')
}
