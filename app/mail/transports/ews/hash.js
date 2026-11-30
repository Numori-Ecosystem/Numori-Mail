/**
 * MD4, MD5 and HMAC-MD5, for NTLM (ntlm.js) and nothing else.
 *
 * NTLM is built on these old hashes. They are written out here rather than
 * taken from the platform because the EWS transport is shared JavaScript:
 * Node's OpenSSL 3 no longer offers MD4, and the phone apps' WebViews offer
 * neither (Web Crypto has no MD4 or MD5). They are not used for anything a
 * modern hash is needed for. Checked against the RFC 1320, 1321 and 2104
 * test vectors (__tests__/hash.test.js).
 */

const rotl = (x, n) => (x << n) | (x >>> (32 - n))

/** Merkle–Damgård padding shared by MD4 and MD5 (little-endian length). */
function pad(bytes) {
  const length = bytes.length
  const padded = new Uint8Array((((length + 8) >> 6) + 1) << 6)
  padded.set(bytes)
  padded[length] = 0x80
  const bits = length * 8
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 8, bits >>> 0, true)
  view.setUint32(padded.length - 4, Math.floor(bits / 2 ** 32), true)
  return view
}

function digest(words) {
  const out = new Uint8Array(16)
  const view = new DataView(out.buffer)
  words.forEach((w, i) => view.setUint32(i * 4, w >>> 0, true))
  return out
}

/** @param {Uint8Array} bytes @returns {Uint8Array} 16 bytes */
export function md4(bytes) {
  const view = pad(bytes)
  let [a, b, c, d] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]
  const F = (x, y, z) => (x & y) | (~x & z)
  const G = (x, y, z) => (x & y) | (x & z) | (y & z)
  const H = (x, y, z) => x ^ y ^ z
  const X = new Array(16)
  for (let block = 0; block < view.byteLength; block += 64) {
    for (let i = 0; i < 16; i++) X[i] = view.getUint32(block + i * 4, true)
    const [aa, bb, cc, dd] = [a, b, c, d]
    for (const i of [0, 4, 8, 12]) {
      a = rotl((a + F(b, c, d) + X[i]) | 0, 3)
      d = rotl((d + F(a, b, c) + X[i + 1]) | 0, 7)
      c = rotl((c + F(d, a, b) + X[i + 2]) | 0, 11)
      b = rotl((b + F(c, d, a) + X[i + 3]) | 0, 19)
    }
    for (const i of [0, 1, 2, 3]) {
      a = rotl((a + G(b, c, d) + X[i] + 0x5a827999) | 0, 3)
      d = rotl((d + G(a, b, c) + X[i + 4] + 0x5a827999) | 0, 5)
      c = rotl((c + G(d, a, b) + X[i + 8] + 0x5a827999) | 0, 9)
      b = rotl((b + G(c, d, a) + X[i + 12] + 0x5a827999) | 0, 13)
    }
    for (const i of [0, 2, 1, 3]) {
      a = rotl((a + H(b, c, d) + X[i] + 0x6ed9eba1) | 0, 3)
      d = rotl((d + H(a, b, c) + X[i + 8] + 0x6ed9eba1) | 0, 9)
      c = rotl((c + H(d, a, b) + X[i + 4] + 0x6ed9eba1) | 0, 11)
      b = rotl((b + H(c, d, a) + X[i + 12] + 0x6ed9eba1) | 0, 15)
    }
    a = (a + aa) | 0
    b = (b + bb) | 0
    c = (c + cc) | 0
    d = (d + dd) | 0
  }
  return digest([a, b, c, d])
}

const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]
const MD5_K = Array.from(
  { length: 64 },
  (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0,
)

/** @param {Uint8Array} bytes @returns {Uint8Array} 16 bytes */
export function md5(bytes) {
  const view = pad(bytes)
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]
  const M = new Array(16)
  for (let block = 0; block < view.byteLength; block += 64) {
    for (let i = 0; i < 16; i++) M[i] = view.getUint32(block + i * 4, true)
    let [a, b, c, d] = [a0, b0, c0, d0]
    for (let i = 0; i < 64; i++) {
      let f
      let g
      if (i < 16) {
        f = (b & c) | (~b & d)
        g = i
      } else if (i < 32) {
        f = (d & b) | (~d & c)
        g = (5 * i + 1) % 16
      } else if (i < 48) {
        f = b ^ c ^ d
        g = (3 * i + 5) % 16
      } else {
        f = c ^ (b | ~d)
        g = (7 * i) % 16
      }
      const s = MD5_S[(i >> 4) * 4 + (i % 4)]
      const next = (b + rotl((a + f + MD5_K[i] + M[g]) | 0, s)) | 0
      a = d
      d = c
      c = b
      b = next
    }
    a0 = (a0 + a) | 0
    b0 = (b0 + b) | 0
    c0 = (c0 + c) | 0
    d0 = (d0 + d) | 0
  }
  return digest([a0, b0, c0, d0])
}

/** HMAC-MD5 (RFC 2104). */
export function hmacMd5(key, ...parts) {
  const k = key.length > 64 ? md5(key) : key
  const block = new Uint8Array(64)
  block.set(k)
  const inner = new Uint8Array(64)
  const outer = new Uint8Array(64)
  for (let i = 0; i < 64; i++) {
    inner[i] = block[i] ^ 0x36
    outer[i] = block[i] ^ 0x5c
  }
  return md5(concat(outer, md5(concat(inner, ...parts))))
}

/** @param {...Uint8Array} parts */
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}
