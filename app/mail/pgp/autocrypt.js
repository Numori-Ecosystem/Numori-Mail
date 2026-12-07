/**
 * Autocrypt headers (Autocrypt Level 1, https://autocrypt.org/level1.html).
 *
 * Sending: every message from an address with a key here carries that key
 * in an `Autocrypt:` header, so the people you write to can encrypt their
 * replies without exchanging keys first.
 *
 * Receiving: the key in a message's `Autocrypt:` header is kept for its
 * sender (pgp/keyring.js `learnAutocrypt`), when the header names the same
 * address as `From` and is well formed. Unknown attributes that do not start
 * with `_` make the header invalid, as the specification says.
 */
import { bytesToBase64 } from '../mime/build.js'

const CRLF = '\r\n'

/**
 * The value of an `Autocrypt:` header for a key.
 *
 * @param {string} addr
 * @param {Uint8Array} keydata The public key, binary.
 * @param {object} [options]
 * @param {boolean} [options.preferEncrypt] Ask others to encrypt by default.
 * @returns {string} Folded so no line exceeds 78 characters.
 */
export function autocryptHeader(addr, keydata, { preferEncrypt = true } = {}) {
  const base64 = bytesToBase64(keydata)
  const lines = base64.match(/.{1,76}/g) ?? []
  const attributes = `addr=${addr};${preferEncrypt ? ' prefer-encrypt=mutual;' : ''} keydata=`
  return `${attributes}${CRLF} ${lines.join(`${CRLF} `)}`
}

/**
 * Read an `Autocrypt:` header value.
 *
 * @param {string} value Unfolded.
 * @returns {{ addr: string, preferEncrypt: boolean, keydata: Uint8Array } | null}
 */
export function parseAutocrypt(value) {
  const attributes = {}
  for (const piece of String(value ?? '').split(';')) {
    const eq = piece.indexOf('=')
    if (eq < 0) {
      if (piece.trim()) return null
      continue
    }
    const name = piece.slice(0, eq).trim().toLowerCase()
    if (Object.hasOwn(attributes, name)) return null
    attributes[name] = piece.slice(eq + 1).trim()
  }
  for (const name of Object.keys(attributes)) {
    if (!['addr', 'prefer-encrypt', 'keydata'].includes(name) && !name.startsWith('_')) return null
  }
  const addr = attributes.addr?.toLowerCase()
  if (!addr || !/^[^\s@]+@[^\s@]+$/.test(addr) || !attributes.keydata) return null
  let keydata
  try {
    const binary = atob(attributes.keydata.replace(/\s+/g, ''))
    keydata = Uint8Array.from(binary, (c) => c.charCodeAt(0))
  } catch {
    return null
  }
  if (!keydata.length) return null
  return { addr, preferEncrypt: attributes['prefer-encrypt'] === 'mutual', keydata }
}

/**
 * The Autocrypt header of a message from its sender, if there is exactly one
 * for the sender's address.
 *
 * @param {Array<{ name: string, value: string }>} fields Parsed header fields.
 * @param {string} fromAddress
 */
export function autocryptFrom(fields, fromAddress) {
  const from = String(fromAddress ?? '').toLowerCase()
  if (!from) return null
  const found = fields
    .filter((f) => f.name === 'autocrypt')
    .map((f) => parseAutocrypt(f.value))
    .filter((h) => h && h.addr === from)
  return found.length === 1 ? found[0] : null
}
