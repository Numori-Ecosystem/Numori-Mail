/**
 * Looking up someone's OpenPGP key online, for the page, which may not fetch
 * other sites itself (its CSP allows the app alone).
 *
 * Only the URLs app/mail/pgp/wkd.js builds from the address are fetched:
 * https, at the address's own domain (WKD), or keys.openpgp.org when the
 * user allows it. What comes back is handed to the page as bytes, which
 * checks it is a key for that address before keeping it.
 */
import { fetchKey, MAX_KEY_SIZE } from '../../app/mail/pgp/wkd.js'

const FETCH_TIMEOUT = 8_000

/** HTTPS GET of a small binary document; null on any failure. */
async function fetchBytes(url) {
  if (!url.startsWith('https://')) return null
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
      headers: { accept: 'application/octet-stream, application/pgp-keys;q=0.9, */*;q=0.1' },
      credentials: 'omit',
    })
    if (!response.ok || !response.url.startsWith('https://')) return null
    if (Number(response.headers.get('content-length') ?? 0) > MAX_KEY_SIZE) return null
    const bytes = new Uint8Array(await response.arrayBuffer())
    return bytes.length <= MAX_KEY_SIZE ? bytes : null
  } catch {
    return null
  }
}

/**
 * @param {unknown} request `{ email, keyserver }`
 * @returns {Promise<{ source: string, data: string } | null>} Key bytes as base64.
 */
export async function lookupKey(request) {
  const email = request?.email
  if (typeof email !== 'string' || email.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(email))
    throw new Error('Not an email address')
  const found = await fetchKey(email, { fetchBytes, keyserver: request.keyserver === true })
  return found ? { source: found.source, data: Buffer.from(found.data).toString('base64') } : null
}
