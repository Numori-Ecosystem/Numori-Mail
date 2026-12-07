/**
 * Finding a recipient's public key online, and keeping it.
 *
 * The platform fetches (pgp/wkd.js says where); this side decides whether
 * what came back is acceptable: an OpenPGP public key with a user ID for the
 * address that was asked for, not revoked or expired, able to encrypt. A WKD
 * answer can hold several keys; only those for the address are kept.
 */
import { describeKey, emailOfUserId, readAnyKeys } from './keyring.js'

/** Base64 to bytes. */
function fromBase64(text) {
  const binary = atob(text)
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

/**
 * Look up an address's key and add it to the keyring.
 *
 * @param {string} email
 * @param {object} options
 * @param {{ lookupKey?: (request: object) => Promise<{ ok: boolean, value?: { source: string, data: string } | null }> } | null} options.bridge
 * @param {ReturnType<import('./keyring.js').createKeyring>} options.keyring
 * @param {boolean} [options.keyserver] Also ask keys.openpgp.org.
 * @returns {Promise<object | null>} The stored row, or null if none was found.
 */
export async function lookupKey(email, { bridge, keyring, keyserver = false }) {
  const address = String(email ?? '')
    .trim()
    .toLowerCase()
  if (!address || !bridge?.lookupKey) return null
  const reply = await bridge.lookupKey({ email: address, keyserver }).catch(() => null)
  if (!reply?.ok || !reply.value?.data) return null
  let keys
  try {
    keys = await readAnyKeys(fromBase64(reply.value.data))
  } catch {
    return null
  }
  for (const key of keys) {
    if (key.isPrivate()) continue
    if (!key.getUserIDs().some((u) => emailOfUserId(u) === address)) continue
    const info = await describeKey(key)
    if (info.revoked || !info.canEncrypt || (info.expires !== null && info.expires < Date.now()))
      continue
    const [row] = await keyring.import(key.armor(), { source: reply.value.source })
    return row
  }
  return null
}
