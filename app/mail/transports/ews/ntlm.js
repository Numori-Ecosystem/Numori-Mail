/**
 * NTLMv2 for HTTP (MS-NLMP), the sign-in most on-premises Exchange servers
 * expect for EWS.
 *
 * Only what HTTP authentication needs: the NEGOTIATE and AUTHENTICATE
 * messages a client sends and the CHALLENGE it reads. No signing or sealing
 * (HTTPS protects the connection), so no session key exchange. NTLMv1 and LM
 * are never sent.
 *
 * Exchange 2019 and Exchange SE turn on Extended Protection by default, which
 * refuses NTLM unless it is bound to the TLS connection: the client puts a
 * hash of the server's certificate (RFC 5929 "tls-server-end-point") into the
 * response. Pass `tlsServerEndPoint` and it is.
 *
 * The flow over HTTP: send NEGOTIATE in `Authorization: NTLM …`, read
 * CHALLENGE from the 401's `WWW-Authenticate`, send AUTHENTICATE on the same
 * connection. Checked against the MS-NLMP 4.2.4 example (__tests__/ntlm.test.js).
 */
import { concat, hmacMd5, md4, md5 } from './hash.js'

const SIGNATURE = [0x4e, 0x54, 0x4c, 0x4d, 0x53, 0x53, 0x50, 0x00] // "NTLMSSP\0"

const FLAGS = {
  UNICODE: 0x00000001,
  REQUEST_TARGET: 0x00000004,
  NTLM: 0x00000200,
  ALWAYS_SIGN: 0x00008000,
  EXTENDED_SESSIONSECURITY: 0x00080000,
  TARGET_INFO: 0x00800000,
  N128: 0x20000000,
  N56: 0x80000000,
}

const AV = {
  EOL: 0,
  NB_COMPUTER: 1,
  NB_DOMAIN: 2,
  TIMESTAMP: 7,
  TARGET_NAME: 9,
  CHANNEL_BINDINGS: 10,
}

const utf16 = (text) => {
  const out = new Uint8Array(text.length * 2)
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    out[i * 2] = c & 0xff
    out[i * 2 + 1] = c >> 8
  }
  return out
}

export const toBase64 = (bytes) => {
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}
export const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

/** `DOMAIN\user` → { domain, user }; a UPN (user@domain) is sent whole, with no domain. */
export function splitUser(username) {
  const i = username.indexOf('\\')
  return i > 0
    ? { domain: username.slice(0, i), user: username.slice(i + 1) }
    : { domain: '', user: username }
}

/** The NEGOTIATE message, base64. */
export function negotiate() {
  const flags =
    FLAGS.UNICODE |
    FLAGS.REQUEST_TARGET |
    FLAGS.NTLM |
    FLAGS.ALWAYS_SIGN |
    FLAGS.EXTENDED_SESSIONSECURITY |
    FLAGS.TARGET_INFO |
    FLAGS.N128 |
    FLAGS.N56
  const msg = new Uint8Array(32)
  const view = new DataView(msg.buffer)
  msg.set(SIGNATURE)
  view.setUint32(8, 1, true)
  view.setUint32(12, flags >>> 0, true)
  return toBase64(msg)
}

/**
 * Read a CHALLENGE message.
 * @param {string} base64
 * @returns {{ flags: number, serverChallenge: Uint8Array, targetInfo: Uint8Array }}
 */
export function parseChallenge(base64) {
  const msg = fromBase64(base64)
  const view = new DataView(msg.buffer, msg.byteOffset, msg.byteLength)
  if (msg.length < 48 || SIGNATURE.some((b, i) => msg[i] !== b) || view.getUint32(8, true) !== 2) {
    throw new Error('Not an NTLM challenge')
  }
  const flags = view.getUint32(20, true)
  const serverChallenge = msg.slice(24, 32)
  const infoLength = view.getUint16(40, true)
  const infoOffset = view.getUint32(44, true)
  if (infoOffset + infoLength > msg.length) throw new Error('Truncated NTLM challenge')
  return { flags, serverChallenge, targetInfo: msg.slice(infoOffset, infoOffset + infoLength) }
}

/** AV pairs → Map(id → value). */
function readAvPairs(bytes) {
  const pairs = []
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let offset = 0; offset + 4 <= bytes.length;) {
    const id = view.getUint16(offset, true)
    const length = view.getUint16(offset + 2, true)
    if (id === AV.EOL) break
    pairs.push([id, bytes.slice(offset + 4, offset + 4 + length)])
    offset += 4 + length
  }
  return pairs
}

function writeAvPairs(pairs) {
  const parts = []
  for (const [id, value] of [...pairs, [AV.EOL, new Uint8Array(0)]]) {
    const header = new Uint8Array(4)
    const view = new DataView(header.buffer)
    view.setUint16(0, id, true)
    view.setUint16(2, value.length, true)
    parts.push(header, value)
  }
  return concat(...parts)
}

/** MD5 of a gss_channel_bindings_struct holding only the application data. */
export function channelBindingHash(tlsServerEndPoint) {
  const application = concat(new TextEncoder().encode('tls-server-end-point:'), tlsServerEndPoint)
  const header = new Uint8Array(20)
  new DataView(header.buffer).setUint32(16, application.length, true)
  return md5(concat(header, application))
}

/** NTOWFv2 (MS-NLMP 3.3.2). */
export function ntowfv2(password, user, domain) {
  return hmacMd5(md4(utf16(password)), utf16(user.toUpperCase() + domain))
}

/** Windows FILETIME (100 ns since 1601) as 8 little-endian bytes. */
function filetime(ms) {
  const out = new Uint8Array(8)
  const ticks = BigInt(ms) * 10000n + 116444736000000000n
  new DataView(out.buffer).setBigUint64(0, ticks, true)
  return out
}

/**
 * The NTLMv2 responses (MS-NLMP 3.3.2), exposed for the test vectors.
 * @returns {{ ntResponse: Uint8Array, lmResponse: Uint8Array }}
 */
export function responses({
  responseKey,
  serverChallenge,
  clientChallenge,
  time,
  targetInfo,
  hasTimestamp,
}) {
  const temp = concat(
    new Uint8Array([1, 1, 0, 0, 0, 0, 0, 0]),
    time,
    clientChallenge,
    new Uint8Array(4),
    targetInfo,
    new Uint8Array(4),
  )
  const ntProof = hmacMd5(responseKey, serverChallenge, temp)
  // With a server timestamp the LMv2 response MUST be zeros (MS-NLMP 3.1.5.1.2).
  const lmResponse = hasTimestamp
    ? new Uint8Array(24)
    : concat(hmacMd5(responseKey, serverChallenge, clientChallenge), clientChallenge)
  return { ntResponse: concat(ntProof, temp), lmResponse }
}

/**
 * The AUTHENTICATE message, base64.
 *
 * @param {object} options
 * @param {string} options.challenge The server's CHALLENGE, base64.
 * @param {string} options.username `DOMAIN\user`, `user@domain` or `user`.
 * @param {string} options.password
 * @param {string} [options.host] Server name, for the SPN `HTTP/host`.
 * @param {Uint8Array} [options.tlsServerEndPoint] RFC 5929 certificate hash.
 * @param {() => Uint8Array} [options.random] 8 random bytes (tests).
 * @param {() => number} [options.now]
 */
export function authenticate({
  challenge,
  username,
  password,
  host,
  tlsServerEndPoint,
  random,
  now = Date.now,
}) {
  const { flags, serverChallenge, targetInfo } = parseChallenge(challenge)
  const { domain, user } = splitUser(username)
  const pairs = readAvPairs(targetInfo)
  const timestamp = pairs.find(([id]) => id === AV.TIMESTAMP)?.[1]
  const extra = []
  if (host) extra.push([AV.TARGET_NAME, utf16(`HTTP/${host}`)])
  if (tlsServerEndPoint) extra.push([AV.CHANNEL_BINDINGS, channelBindingHash(tlsServerEndPoint)])
  const info = writeAvPairs([
    ...pairs.filter(([id]) => id !== AV.TARGET_NAME && id !== AV.CHANNEL_BINDINGS),
    ...extra,
  ])

  const clientChallenge = random ? random() : crypto.getRandomValues(new Uint8Array(8))
  const { ntResponse, lmResponse } = responses({
    responseKey: ntowfv2(password, user, domain),
    serverChallenge,
    clientChallenge,
    time: timestamp?.length === 8 ? timestamp : filetime(now()),
    targetInfo: info,
    hasTimestamp: !!timestamp,
  })

  const fields = [lmResponse, ntResponse, utf16(domain), utf16(user), utf16(''), new Uint8Array(0)]
  const header = new Uint8Array(64)
  const view = new DataView(header.buffer)
  header.set(SIGNATURE)
  view.setUint32(8, 3, true)
  let offset = 64
  fields.forEach((value, i) => {
    view.setUint16(12 + i * 8, value.length, true)
    view.setUint16(14 + i * 8, value.length, true)
    view.setUint32(16 + i * 8, offset, true)
    offset += value.length
  })
  // Answer with what both sides support; never KEY_EXCH, SIGN or SEAL.
  const answer =
    (flags &
      (FLAGS.UNICODE |
        FLAGS.NTLM |
        FLAGS.ALWAYS_SIGN |
        FLAGS.EXTENDED_SESSIONSECURITY |
        FLAGS.TARGET_INFO |
        FLAGS.N128 |
        FLAGS.N56)) |
    FLAGS.UNICODE
  view.setUint32(60, answer >>> 0, true)
  return toBase64(concat(header, ...fields))
}

/**
 * Which scheme to use, from a 401's WWW-Authenticate header(s): NTLM (or
 * NTLM inside Negotiate), else Basic.
 * @param {string | string[] | undefined} header
 * @returns {{ scheme: 'NTLM' | 'Negotiate' | 'Basic', challenge: string | null } | null}
 */
export function pickScheme(header) {
  const values = (Array.isArray(header) ? header : [header ?? ''])
    .flatMap((h) => String(h).split(/,(?=\s*(?:NTLM|Negotiate|Basic|Bearer|Digest)\b)/i))
    .map((h) => h.trim())
  const find = (name) => values.find((v) => new RegExp(`^${name}(\\s|$)`, 'i').test(v))
  for (const scheme of ['NTLM', 'Negotiate']) {
    const value = find(scheme)
    if (!value) continue
    const token = value.slice(scheme.length).trim()
    // A Negotiate token that is not NTLMSSP is Kerberos, which is not supported.
    if (token && !token.startsWith('TlRMTVNTUA')) continue
    return { scheme, challenge: token || null }
  }
  return find('Basic') ? { scheme: 'Basic', challenge: null } : null
}
