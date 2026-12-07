/**
 * Where to look for someone's public key online.
 *
 * Web Key Directory (draft-koch-openpgp-webkey-service): the recipient's own
 * domain publishes keys at a URL made from a hash of the address's local
 * part, first under `openpgpkey.<domain>` (the "advanced" method), then
 * under the domain itself ("direct"). Asking reveals the address only to the
 * domain that already handles its mail.
 *
 * keys.openpgp.org, a keyserver that only lists addresses whose owners
 * confirmed them, is asked last and only when the user allows it, because
 * it learns whom you are writing to.
 *
 * Used on both sides: the app builds the URLs, the desktop's main process or
 * the phone's native HTTP fetches them (the page itself may fetch nothing
 * but the app), and the app checks what came back (pgp/lookup.js).
 */

const ZBASE32 = 'ybndrfg8ejkmcpqxot1uwisza345h769'

/**
 * z-base-32 (as WKD uses it: no padding).
 * @param {Uint8Array} bytes
 */
export function zbase32(bytes) {
  let out = ''
  let buffer = 0
  let bits = 0
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += ZBASE32[(buffer >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += ZBASE32[(buffer << (5 - bits)) & 31]
  return out
}

/** Hosts a lookup may go to: names only, no ports or paths. */
const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i

export const KEYSERVER = 'keys.openpgp.org'

/**
 * The URLs to try for an address, in order.
 *
 * @param {string} email
 * @param {object} [options]
 * @param {boolean} [options.keyserver] Include keys.openpgp.org.
 * @returns {Promise<Array<{ url: string, source: 'wkd' | 'keyserver' }>>}
 */
export async function lookupUrls(email, { keyserver = false } = {}) {
  const at = String(email ?? '').lastIndexOf('@')
  if (at <= 0) return []
  const local = email.slice(0, at)
  const domain = email.slice(at + 1).toLowerCase()
  if (!DOMAIN.test(domain) || local.length > 64) return []
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(local.toLowerCase()))
  const hash = zbase32(new Uint8Array(digest))
  const l = encodeURIComponent(local)
  const urls = [
    {
      url: `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/hu/${hash}?l=${l}`,
      source: 'wkd',
    },
    { url: `https://${domain}/.well-known/openpgpkey/hu/${hash}?l=${l}`, source: 'wkd' },
  ]
  if (keyserver)
    urls.push({
      url: `https://${KEYSERVER}/vks/v1/by-email/${encodeURIComponent(email)}`,
      source: 'keyserver',
    })
  return urls
}

/** Largest answer accepted: a key with many signatures is still far smaller. */
export const MAX_KEY_SIZE = 512 * 1024

/**
 * Fetch the first key found for an address.
 *
 * @param {string} email
 * @param {object} options
 * @param {(url: string) => Promise<Uint8Array | null>} options.fetchBytes
 *   HTTPS GET; null on any failure, a non-2xx answer or an oversized body.
 * @param {boolean} [options.keyserver]
 * @returns {Promise<{ source: 'wkd' | 'keyserver', data: Uint8Array } | null>}
 */
export async function fetchKey(email, { fetchBytes, keyserver = false }) {
  for (const { url, source } of await lookupUrls(email, { keyserver })) {
    const data = await fetchBytes(url).catch(() => null)
    if (data?.length && data.length <= MAX_KEY_SIZE) return { source, data }
  }
  return null
}
