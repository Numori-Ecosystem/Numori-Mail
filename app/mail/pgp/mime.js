/**
 * OpenPGP in messages: PGP/MIME (RFC 3156) when sending, and PGP/MIME plus
 * the older inline form when reading.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * SENDING
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The message's content entity (build.js `buildMessageParts`) is signed or
 * encrypted as a whole, so attachments and the HTML part are covered too,
 * and the header fields (From, To, Subject, …) stay outside it:
 *
 *   signed     multipart/signed; protocol="application/pgp-signature"
 *                ├ the content entity, byte for byte
 *                └ application/pgp-signature (detached, armored)
 *   encrypted  multipart/encrypted; protocol="application/pgp-encrypted"
 *                ├ application/pgp-encrypted ("Version: 1")
 *                └ application/octet-stream (armored OpenPGP message)
 *
 * Encrypting and signing together uses one OpenPGP message that is both
 * signed and encrypted (RFC 3156 §6.2), which every PGP/MIME reader handles.
 * The sender's own key is always among the recipients, so the copy in Sent
 * can be read. With Bcc recipients, key IDs are left out of the message
 * ("anonymous recipients"), so the visible recipients cannot tell who else
 * it was encrypted to.
 *
 * The subject is not encrypted: it is in the message's header, where the
 * mail list and the server need it.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * READING
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `openMessage` takes a message's raw bytes and, when the message (its top
 * level) is OpenPGP, returns the message as it should be shown: the decrypted
 * or verified entity in place of the envelope's content, plus what was found
 * (encrypted, signature good / bad / unknown key, or why it could not be
 * opened). Nothing decrypted is stored; the reader does this each time a
 * message is opened.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { multipart } from '../mime/build.js'
import {
  binaryToBytes,
  bytesToBinary,
  canonicalLines,
  contentTypeOf,
  headerValue,
  multipartParts,
  parseHeaders,
  replaceContent,
  splitEntity,
} from '../mime/raw.js'
import { loadOpenpgp } from './openpgp.js'

const CRLF = '\r\n'
const ENCRYPTED_PREAMBLE = 'This is an OpenPGP/MIME encrypted message (RFC 4880 and 3156)'
const SIGNED_PREAMBLE = 'This is an OpenPGP/MIME signed message (RFC 4880 and 3156)'

// ── Sending ──────────────────────────────────────────────────────────────

/**
 * Sign and/or encrypt a message's content entity.
 *
 * @param {string} content The entity from build.js (7-bit text).
 * @param {object} options
 * @param {import('openpgp').PrivateKey} [options.signingKey] Unlocked.
 * @param {import('openpgp').Key[]} [options.encryptionKeys] Everyone it is
 *   encrypted to, the sender included.
 * @param {boolean} [options.hideRecipients] Leave key IDs out (Bcc).
 * @returns {Promise<string>} The new content entity.
 */
export async function protectContent(content, { signingKey, encryptionKeys, hideRecipients }) {
  if (/[^\t\r\n\x20-\x7e]/.test(content)) throw new Error('Content must be 7-bit before signing')
  const openpgp = await loadOpenpgp()
  const bytes = new TextEncoder().encode(canonicalLines(content))

  if (encryptionKeys?.length) {
    const armored = await openpgp.encrypt({
      message: await openpgp.createMessage({ binary: bytes }),
      encryptionKeys,
      signingKeys: signingKey ?? undefined,
      wildcard: !!hideRecipients,
      format: 'armored',
    })
    const body = multipart(
      'encrypted',
      [
        [
          'Content-Type: application/pgp-encrypted',
          'Content-Description: PGP/MIME version identification',
          '',
          'Version: 1',
          '',
        ].join(CRLF),
        [
          'Content-Type: application/octet-stream; name="encrypted.asc"',
          'Content-Description: OpenPGP encrypted message',
          'Content-Disposition: inline; filename="encrypted.asc"',
          '',
          canonicalLines(armored).trimEnd(),
        ].join(CRLF),
      ],
      { params: 'protocol="application/pgp-encrypted"', preamble: ENCRYPTED_PREAMBLE },
    )
    return `${body.header}${CRLF}${CRLF}${body.body}`
  }

  if (!signingKey) return content
  const signatureArmored = await openpgp.sign({
    message: await openpgp.createMessage({ binary: bytes }),
    signingKeys: signingKey,
    detached: true,
    format: 'armored',
  })
  const signature = await openpgp.readSignature({ armoredSignature: signatureArmored })
  const hash = openpgp.enums.read(openpgp.enums.hash, signature.packets[0].hashAlgorithm)
  const body = multipart(
    'signed',
    [
      canonicalLines(content),
      [
        'Content-Type: application/pgp-signature; name="signature.asc"',
        'Content-Description: OpenPGP digital signature',
        'Content-Disposition: attachment; filename="signature.asc"',
        '',
        canonicalLines(signatureArmored).trimEnd(),
      ].join(CRLF),
    ],
    {
      params: `micalg=pgp-${hash.toLowerCase()}; protocol="application/pgp-signature"`,
      preamble: SIGNED_PREAMBLE,
    },
  )
  return `${body.header}${CRLF}${CRLF}${body.body}`
}

// ── Reading ──────────────────────────────────────────────────────────────

const ARMORED_MESSAGE = /-----BEGIN PGP MESSAGE-----[\s\S]*?-----END PGP MESSAGE-----/
const CLEARSIGNED =
  /-----BEGIN PGP SIGNED MESSAGE-----[\s\S]*?-----BEGIN PGP SIGNATURE-----[\s\S]*?-----END PGP SIGNATURE-----/

/**
 * What kind of OpenPGP message this is, from its top level only. Cheap: no
 * OpenPGP library, and only the header (and for inline messages, the body)
 * is looked at.
 *
 * @param {Uint8Array} raw
 * @returns {'encrypted' | 'signed' | 'inline' | null}
 */
export function pgpKind(raw) {
  if (!raw?.length) return null
  // The header is at the start; 64 KB is far more than any header needs.
  const start = bytesToBinary(raw.subarray(0, 65536))
  const { header } = splitEntity(start)
  const type = contentTypeOf(parseHeaders(header))
  const protocol = (type.params.protocol ?? '').toLowerCase()
  if (type.value === 'multipart/encrypted' && protocol === 'application/pgp-encrypted')
    return 'encrypted'
  if (type.value === 'multipart/signed' && protocol === 'application/pgp-signature') return 'signed'
  if (type.value === 'text/plain' && /-----BEGIN PGP (?:MESSAGE|SIGNED MESSAGE)-----/.test(start))
    return 'inline'
  return null
}

/** A part's body with its transfer encoding undone, as a binary string. */
function decodedBody(part) {
  const { header, body } = splitEntity(part)
  const encoding = (headerValue(parseHeaders(header), 'content-transfer-encoding') ?? '')
    .trim()
    .toLowerCase()
  if (encoding === 'base64') {
    try {
      return atob(body.replace(/[^A-Za-z0-9+/=]/g, ''))
    } catch {
      return body
    }
  }
  if (encoding === 'quoted-printable') {
    return body
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-F]{2})/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
  }
  return body
}

/**
 * @typedef {object} SignatureResult
 * @property {'good' | 'bad' | 'unknown' | 'invalid'} status good: made by
 *   the key shown; bad: the message was changed after signing; unknown: no
 *   key here for it; invalid: the key is expired, revoked or not for signing.
 * @property {string} keyId The signing key's ID (hex).
 * @property {string | null} fingerprint The signing key's fingerprint, when known.
 * @property {string | null} signer Its first user ID, when known.
 * @property {boolean} matchesSender The key has a user ID with the From address.
 */

/**
 * @typedef {object} OpenedMessage
 * @property {Uint8Array | null} raw The message to show, or null when it
 *   could not be opened.
 * @property {'encrypted' | 'signed' | 'inline'} kind
 * @property {boolean} encrypted
 * @property {SignatureResult | null} signature
 * @property {'locked' | 'noKey' | 'failed' | null} problem Why it could not
 *   be decrypted: locked (your key needs its passphrase), noKey (it was not
 *   encrypted to any key here), failed (damaged, or not OpenPGP after all).
 * @property {object[]} lockedKeys The rows of your keys it was encrypted to
 *   that are locked.
 */

/** Signature results from openpgp.js, made plain. */
async function readSignatures(signatures, keyring, fromAddress) {
  const first = signatures?.[0]
  if (!first) return null
  const keyId = first.keyID.toHex().toLowerCase()
  const [row] = await keyring.rowsWithKeyIds([keyId])
  let status = 'good'
  try {
    await first.verified
  } catch (error) {
    const message = String(error?.message ?? '')
    if (!row || /could not find signing key/i.test(message)) status = 'unknown'
    else if (
      /digest did not match|signature.*(invalid|incorrect)|verification failed/i.test(message)
    )
      status = 'bad'
    else status = 'invalid'
  }
  if (!row && status === 'good') status = 'unknown'
  const from = String(fromAddress ?? '').toLowerCase()
  return {
    status,
    keyId,
    fingerprint: row?.fingerprint ?? null,
    signer: row?.userIds?.[0] ?? null,
    matchesSender: !!row && !!from && row.emails.includes(from),
  }
}

/** Keys that might verify signatures with these key IDs. */
async function verificationKeys(keyring, keyIds) {
  const rows = await keyring.rowsWithKeyIds(keyIds)
  return Promise.all(rows.map(async (r) => (await keyring.keyOf(r)).toPublic()))
}

/** Verify a detached signature over an entity (multipart/signed). */
async function verifyDetached(entity, armoredSignature, keyring, fromAddress) {
  const openpgp = await loadOpenpgp()
  let signature
  try {
    signature = await openpgp.readSignature({ armoredSignature })
  } catch {
    return { status: 'bad', keyId: '', fingerprint: null, signer: null, matchesSender: false }
  }
  const keyIds = signature.getSigningKeyIDs().map((id) => id.toHex())
  const keys = await verificationKeys(keyring, keyIds)
  // Signatures over MIME are made on the canonical (CRLF) form. A text-mode
  // signature canonicalises by itself; a binary one needs it done here.
  const textMode = signature.packets[0]?.signatureType === openpgp.enums.signature.text
  const canonical = canonicalLines(entity)
  const message = textMode
    ? await openpgp.createMessage({ text: new TextDecoder().decode(binaryToBytes(canonical)) })
    : await openpgp.createMessage({ binary: binaryToBytes(canonical) })
  if (!keys.length) {
    return {
      status: 'unknown',
      keyId: (keyIds[0] ?? '').toLowerCase(),
      fingerprint: null,
      signer: null,
      matchesSender: false,
    }
  }
  const result = await openpgp.verify({ message, signature, verificationKeys: keys })
  return readSignatures(result.signatures, keyring, fromAddress)
}

/** Decrypt an OpenPGP message (armored or binary) with your keys here. */
async function decryptPayload(payload, keyring, fromAddress) {
  const openpgp = await loadOpenpgp()
  let message
  try {
    message = /-----BEGIN PGP MESSAGE-----/.test(payload)
      ? await openpgp.readMessage({
          armoredMessage: payload.match(ARMORED_MESSAGE)?.[0] ?? payload,
        })
      : await openpgp.readMessage({ binaryMessage: binaryToBytes(payload) })
  } catch {
    return { problem: 'failed' }
  }
  const ids = message.getEncryptionKeyIDs().map((id) => id.toHex().toLowerCase())
  const anonymous = ids.includes('0000000000000000')
  const rows = (await keyring.list()).filter(
    (r) => r.type === 'pgp-secret' && (anonymous || r.keyIds.some((id) => ids.includes(id))),
  )
  const keys = rows.map((r) => keyring.unlockedKey(r)).filter(Boolean)
  if (!keys.length) {
    const locked = rows.filter((r) => !keyring.isUnlocked(r.fingerprint))
    return locked.length ? { problem: 'locked', lockedKeys: locked } : { problem: 'noKey' }
  }
  try {
    // First without verification keys, to learn who signed; then again with
    // theirs, if it was signed by a key here.
    let result = await openpgp.decrypt({ message, decryptionKeys: keys, format: 'binary' })
    // These cannot verify yet (no keys given); only their key IDs are wanted.
    for (const s of result.signatures) s.verified.catch(() => {})
    const signerIds = result.signatures.map((s) => s.keyID.toHex())
    const verifiers = signerIds.length ? await verificationKeys(keyring, signerIds) : []
    if (verifiers.length) {
      result = await openpgp.decrypt({
        message: await openpgp.readMessage(
          /-----BEGIN PGP MESSAGE-----/.test(payload)
            ? { armoredMessage: payload.match(ARMORED_MESSAGE)?.[0] ?? payload }
            : { binaryMessage: binaryToBytes(payload) },
        ),
        decryptionKeys: keys,
        verificationKeys: verifiers,
        format: 'binary',
      })
    }
    return {
      data: bytesToBinary(result.data),
      signature: await readSignatures(result.signatures, keyring, fromAddress),
    }
  } catch {
    // A wildcard message not meant for any of these keys ends here too.
    return { problem: anonymous ? 'noKey' : 'failed' }
  }
}

/** A multipart/signed entity: the signed part and its verification. */
async function openSigned(entity, keyring, fromAddress) {
  const { header, body } = splitEntity(entity)
  const type = contentTypeOf(parseHeaders(header))
  const parts = multipartParts(body, type.params.boundary)
  if (!parts || parts.length !== 2) return null
  const armored = decodedBody(parts[1])
  const signature = await verifyDetached(parts[0], armored, keyring, fromAddress)
  return { entity: parts[0], signature }
}

/**
 * Open an OpenPGP message for reading.
 *
 * @param {Uint8Array} raw
 * @param {ReturnType<import('./keyring.js').createKeyring>} keyring
 * @param {object} [options]
 * @param {string} [options.from] The From address, to check the signer against.
 * @returns {Promise<OpenedMessage | null>} null when the message is not OpenPGP.
 */
export async function openMessage(raw, keyring, { from } = {}) {
  const kind = pgpKind(raw)
  if (!kind) return null
  const text = bytesToBinary(raw)
  const { header, body } = splitEntity(text)
  const type = contentTypeOf(parseHeaders(header))
  const result = {
    raw: null,
    kind,
    encrypted: false,
    signature: null,
    problem: null,
    lockedKeys: [],
  }

  if (kind === 'encrypted') {
    result.encrypted = true
    const parts = multipartParts(body, type.params.boundary)
    if (!parts || parts.length < 2) return { ...result, problem: 'failed' }
    const decrypted = await decryptPayload(decodedBody(parts[1]), keyring, from)
    if (decrypted.problem)
      return { ...result, problem: decrypted.problem, lockedKeys: decrypted.lockedKeys ?? [] }
    let entity = decrypted.data
    result.signature = decrypted.signature
    // Signed, then encrypted (RFC 3156 §6.1): the signature is inside.
    const innerType = contentTypeOf(parseHeaders(splitEntity(entity).header))
    if (
      innerType.value === 'multipart/signed' &&
      (innerType.params.protocol ?? '').toLowerCase() === 'application/pgp-signature'
    ) {
      const signed = await openSigned(entity, keyring, from)
      if (signed) {
        entity = signed.entity
        result.signature = signed.signature
      }
    }
    result.raw = binaryToBytes(replaceContent(text, entity))
    return result
  }

  if (kind === 'signed') {
    const signed = await openSigned(text, keyring, from)
    if (!signed) return { ...result, problem: 'failed' }
    result.signature = signed.signature
    result.raw = binaryToBytes(replaceContent(text, signed.entity))
    return result
  }

  // Inline: a text/plain body holding an armored message or a clear-signed text.
  return openInline(text, keyring, from, result)
}

async function openInline(text, keyring, from, result) {
  const openpgp = await loadOpenpgp()
  const { header } = splitEntity(text)
  const fields = parseHeaders(header)
  const charset = (contentTypeOf(fields).params.charset ?? 'utf-8').toLowerCase()
  const bodyBinary = decodedBody(text)
  let decoder
  try {
    decoder = new TextDecoder(charset)
  } catch {
    decoder = new TextDecoder('utf-8')
  }
  let plain = decoder.decode(binaryToBytes(bodyBinary))

  const armored = plain.match(ARMORED_MESSAGE)?.[0]
  if (armored) {
    result.encrypted = true
    const decrypted = await decryptPayload(armored, keyring, from)
    if (decrypted.problem)
      return { ...result, problem: decrypted.problem, lockedKeys: decrypted.lockedKeys ?? [] }
    plain = plain.replace(armored, new TextDecoder().decode(binaryToBytes(decrypted.data)))
    result.signature = decrypted.signature
  }

  const clear = plain.match(CLEARSIGNED)?.[0]
  if (clear) {
    try {
      const message = await openpgp.readCleartextMessage({ cleartextMessage: clear })
      const keyIds = message.getSigningKeyIDs().map((id) => id.toHex())
      const keys = await verificationKeys(keyring, keyIds)
      if (keys.length) {
        const verified = await openpgp.verify({ message, verificationKeys: keys })
        result.signature = await readSignatures(verified.signatures, keyring, from)
      } else {
        result.signature = {
          status: 'unknown',
          keyId: (keyIds[0] ?? '').toLowerCase(),
          fingerprint: null,
          signer: null,
          matchesSender: false,
        }
      }
      plain = plain.replace(clear, message.getText())
    } catch {
      result.signature = {
        status: 'bad',
        keyId: '',
        fingerprint: null,
        signer: null,
        matchesSender: false,
      }
    }
  }

  const entity =
    `Content-Type: text/plain; charset=utf-8${CRLF}Content-Transfer-Encoding: 8bit${CRLF}${CRLF}` +
    bytesToBinary(new TextEncoder().encode(plain))
  result.raw = binaryToBytes(replaceContent(text, entity))
  return result
}
