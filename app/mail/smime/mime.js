/**
 * S/MIME in messages (RFC 8551): signing and encrypting when sending,
 * opening signed and encrypted messages when reading.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * SENDING
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * As with OpenPGP (pgp/mime.js), the content entity is protected whole and
 * the header fields stay outside:
 *
 *   signed     multipart/signed; protocol="application/pkcs7-signature"
 *                ├ the content entity, byte for byte
 *                └ application/pkcs7-signature (smime.p7s: CMS SignedData,
 *                  detached, with your certificate and its chain)
 *   encrypted  application/pkcs7-mime; smime-type=enveloped-data
 *                (smime.p7m: CMS EnvelopedData, AES-256-CBC, around the
 *                signed entity when also signing)
 *
 * Signing then encrypting, the order every S/MIME program reads. RSA
 * recipients get the key by RSAES-PKCS1-v1_5 and EC recipients by ECDH
 * (RFC 5753), as Outlook, Apple Mail and Thunderbird expect. You are always
 * a recipient, so the copy in Sent can be read. An S/MIME message lists its
 * recipients' certificates, so Bcc recipients could not stay hidden; the
 * composer refuses to encrypt with Bcc rather than reveal them.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * READING
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * `openSmime` takes a message's raw bytes and, when its top level is S/MIME
 * (multipart/signed with a PKCS#7 signature, or application/pkcs7-mime with
 * signed or enveloped data), returns the message to show, with the same
 * shape of result as pgp/mime.js `openMessage`. A signature is "good" when
 * it holds and the certificate is trusted for email (smime/certs.js),
 * "untrusted" when it holds but the certificate is not, "bad" when the
 * content changed. Certificates of good and untrusted signatures are kept,
 * so you can encrypt to their senders.
 *
 * Content ciphers read: AES (128, 192, 256), 3DES and RC2, all CBC. AES-GCM
 * (authenticated enveloped data) is not read yet.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { bytesToBase64, multipart } from '../mime/build.js'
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
import { loadSmime } from './lib.js'
import { certificateDer, describeCertificate } from './certs.js'
import { signingAlgorithm } from './store.js'

const CRLF = '\r\n'
const OID = {
  data: '1.2.840.113549.1.7.1',
  signedData: '1.2.840.113549.1.7.2',
  envelopedData: '1.2.840.113549.1.7.3',
  authEnvelopedData: '1.2.840.113549.1.9.16.1.23',
  contentType: '1.2.840.113549.1.9.3',
  messageDigest: '1.2.840.113549.1.9.4',
  signingTime: '1.2.840.113549.1.9.5',
  smimeCapabilities: '1.2.840.113549.1.9.15',
  rsaEncryption: '1.2.840.113549.1.1.1',
  aes128: '2.16.840.1.101.3.4.1.2',
  aes192: '2.16.840.1.101.3.4.1.22',
  aes256: '2.16.840.1.101.3.4.1.42',
  tripleDes: '1.2.840.113549.3.7',
  rc2: '1.2.840.113549.3.2',
}

const SIGNATURE_TYPES = ['application/pkcs7-signature', 'application/x-pkcs7-signature']
const MIME_TYPES = ['application/pkcs7-mime', 'application/x-pkcs7-mime']

const wrap = (base64) => base64.replace(/.{1,76}/g, (line) => line + CRLF).trimEnd()
const hex = (bytes) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')

// ── Sending ──────────────────────────────────────────────────────────────

/**
 * A detached CMS signature over bytes.
 *
 * @param {Uint8Array} content
 * @param {object} signer
 * @param {object} signer.cert pkijs Certificate
 * @param {Uint8Array} signer.privateKey PKCS#8
 * @param {object[]} [signer.chain] Intermediate certificates to include.
 */
async function signDetached(content, { cert, privateKey, chain = [] }) {
  const { pkijs, asn1js } = await loadSmime()
  const algorithm = signingAlgorithm(cert)
  const key = await crypto.subtle.importKey('pkcs8', privateKey, algorithm, false, ['sign'])
  const digest = await crypto.subtle.digest('SHA-256', content)
  const capabilities = new asn1js.Sequence({
    value: [OID.aes256, OID.aes128].map(
      (oid) => new asn1js.Sequence({ value: [new asn1js.ObjectIdentifier({ value: oid })] }),
    ),
  })
  const signed = new pkijs.SignedData({
    version: 1,
    encapContentInfo: new pkijs.EncapsulatedContentInfo({ eContentType: OID.data }),
    signerInfos: [
      new pkijs.SignerInfo({
        version: 1,
        sid: new pkijs.IssuerAndSerialNumber({
          issuer: cert.issuer,
          serialNumber: cert.serialNumber,
        }),
        signedAttrs: new pkijs.SignedAndUnsignedAttributes({
          type: 0,
          attributes: [
            new pkijs.Attribute({
              type: OID.contentType,
              values: [new asn1js.ObjectIdentifier({ value: OID.data })],
            }),
            new pkijs.Attribute({
              type: OID.signingTime,
              values: [new asn1js.UTCTime({ valueDate: new Date() })],
            }),
            new pkijs.Attribute({
              type: OID.messageDigest,
              values: [new asn1js.OctetString({ valueHex: digest })],
            }),
            new pkijs.Attribute({ type: OID.smimeCapabilities, values: [capabilities] }),
          ],
        }),
      }),
    ],
    certificates: [cert, ...chain],
  })
  await signed.sign(key, 0, 'SHA-256', content)
  const info = new pkijs.ContentInfo({
    contentType: OID.signedData,
    content: signed.toSchema(true),
  })
  return new Uint8Array(info.toSchema().toBER(false))
}

/**
 * Sign and/or encrypt a message's content entity.
 *
 * @param {string} content The entity from build.js (7-bit text).
 * @param {object} options
 * @param {{ cert: object, privateKey: Uint8Array, chain?: object[] }} [options.signer]
 * @param {object[]} [options.recipients] pkijs Certificates, yours included.
 * @returns {Promise<string>} The new content entity.
 */
export async function protectSmime(content, { signer, recipients }) {
  if (/[^\t\r\n\x20-\x7e]/.test(content)) throw new Error('Content must be 7-bit before signing')
  let entity = canonicalLines(content)

  if (signer) {
    const signature = await signDetached(new TextEncoder().encode(entity), signer)
    const body = multipart(
      'signed',
      [
        entity,
        [
          'Content-Type: application/pkcs7-signature; name="smime.p7s"',
          'Content-Transfer-Encoding: base64',
          'Content-Disposition: attachment; filename="smime.p7s"',
          'Content-Description: S/MIME Cryptographic Signature',
          '',
          wrap(bytesToBase64(signature)),
        ].join(CRLF),
      ],
      {
        params: 'protocol="application/pkcs7-signature"; micalg=sha-256',
        preamble: 'This is a cryptographically signed message in MIME format.',
      },
    )
    entity = `${body.header}${CRLF}${CRLF}${body.body}`
  }

  if (!recipients?.length) return entity

  const { pkijs } = await loadSmime()
  const env = new pkijs.EnvelopedData()
  for (const cert of recipients) {
    const rsa = cert.subjectPublicKeyInfo.algorithm.algorithmId === OID.rsaEncryption
    env.addRecipientByCertificate(
      cert,
      rsa ? { useOAEP: false } : { kdfAlgorithm: 'SHA-256' },
      rsa ? 1 : 2,
    )
  }
  await env.encrypt({ name: 'AES-CBC', length: 256 }, new TextEncoder().encode(entity))
  const info = new pkijs.ContentInfo({ contentType: OID.envelopedData, content: env.toSchema() })
  const der = new Uint8Array(info.toSchema().toBER(false))
  return [
    'Content-Type: application/pkcs7-mime; smime-type=enveloped-data;',
    ' name="smime.p7m"',
    'Content-Transfer-Encoding: base64',
    'Content-Disposition: attachment; filename="smime.p7m"',
    'Content-Description: S/MIME Encrypted Message',
    '',
    wrap(bytesToBase64(der)),
    '',
  ].join(CRLF)
}

// ── Reading ──────────────────────────────────────────────────────────────

/**
 * What kind of S/MIME message this is, from its top level only. Cheap.
 *
 * @param {Uint8Array} raw
 * @returns {'signed' | 'opaque' | 'enveloped' | null} opaque: signed data
 *   in an application/pkcs7-mime part (the content is inside the signature).
 */
export function smimeKind(raw) {
  if (!raw?.length) return null
  const { header } = splitEntity(bytesToBinary(raw.subarray(0, 65536)))
  return kindOf(contentTypeOf(parseHeaders(header)))
}

function kindOf(type) {
  const protocol = (type.params.protocol ?? '').toLowerCase()
  if (type.value === 'multipart/signed' && SIGNATURE_TYPES.includes(protocol)) return 'signed'
  if (
    MIME_TYPES.includes(type.value) ||
    (type.value === 'application/octet-stream' && /\.p7m$/i.test(type.params.name ?? ''))
  ) {
    const smimeType = (type.params['smime-type'] ?? '').toLowerCase()
    if (smimeType === 'signed-data') return 'opaque'
    if (smimeType === 'enveloped-data' || smimeType === 'authenveloped-data' || !smimeType)
      return 'enveloped'
  }
  return null
}

/** A part's body as bytes, its transfer encoding undone. */
function bodyBytes(entity) {
  const { header, body } = splitEntity(entity)
  const encoding = (headerValue(parseHeaders(header), 'content-transfer-encoding') ?? '')
    .trim()
    .toLowerCase()
  if (encoding === 'base64')
    return Uint8Array.from(atob(body.replace(/[^A-Za-z0-9+/=]/g, '')), (c) => c.charCodeAt(0))
  return binaryToBytes(body)
}

/** The bytes of an OCTET STRING, joined when it is split into pieces. */
function octets(os) {
  if (!os) return new Uint8Array()
  if ((os.idBlock?.isConstructed || os.valueBlock?.isConstructed) && os.valueBlock?.value?.length) {
    const parts = os.valueBlock.value.map((p) => octets(p))
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
    let at = 0
    for (const p of parts) {
      out.set(p, at)
      at += p.length
    }
    return out
  }
  return new Uint8Array(os.valueBlock?.valueHexView ?? [])
}

const sameName = (a, b) => hex(a.toSchema().toBER(false)) === hex(b.toSchema().toBER(false))
const sameSerial = (a, b) => hex(a.valueBlock.valueHexView) === hex(b.valueBlock.valueHexView)

/** Whether a recipient identifier names a certificate. */
function ridMatches(rid, cert, ski) {
  if (!rid) return false
  if (rid.issuer && rid.serialNumber)
    return sameName(rid.issuer, cert.issuer) && sameSerial(rid.serialNumber, cert.serialNumber)
  const view =
    rid.valueBlock?.valueHexView ??
    rid.subjectKeyIdentifier?.valueBlock?.valueHexView ??
    rid.keyIdentifier?.valueBlock?.valueHexView
  return !!view && !!ski && hex(view) === ski
}

/** Decrypt content with a content-encryption key, for the ciphers PKI.js leaves out. */
async function decryptContent(info, cek) {
  const { forge, asn1js, toBinary, fromBinary } = await loadSmime()
  const oid = info.contentEncryptionAlgorithm.algorithmId
  const params = info.contentEncryptionAlgorithm.algorithmParams
  const data = octets(info.encryptedContent)
  if (oid === OID.aes128 || oid === OID.aes256 || oid === OID.aes192 || oid === OID.tripleDes) {
    const iv = new Uint8Array(params.valueBlock.valueHexView)
    if (
      (oid === OID.aes128 || oid === OID.aes256) &&
      cek.length === (oid === OID.aes128 ? 16 : 32)
    ) {
      const key = await crypto.subtle.importKey('raw', cek, 'AES-CBC', false, ['decrypt'])
      return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, data))
    }
    const decipher = forge.cipher.createDecipher(
      oid === OID.tripleDes ? '3DES-CBC' : 'AES-CBC',
      toBinary(cek),
    )
    decipher.start({ iv: toBinary(iv) })
    decipher.update(forge.util.createBuffer(toBinary(data)))
    if (!decipher.finish()) throw new Error('Bad padding')
    return fromBinary(decipher.output.getBytes())
  }
  if (oid === OID.rc2) {
    // RC2-CBC parameters: SEQUENCE { version INTEGER OPTIONAL, iv OCTET STRING }.
    const seq = params instanceof asn1js.Sequence ? params.valueBlock.value : [params]
    const ivBlock = seq.find((v) => v instanceof asn1js.OctetString)
    const version = seq.find((v) => v instanceof asn1js.Integer)?.valueBlock.valueDec ?? 32
    const bits = { 160: 40, 120: 64, 58: 128 }[version] ?? version
    const decipher = forge.rc2.createDecryptionCipher(toBinary(cek), bits)
    decipher.start(toBinary(new Uint8Array(ivBlock.valueBlock.valueHexView)))
    decipher.update(forge.util.createBuffer(toBinary(data)))
    if (!decipher.finish()) throw new Error('Bad padding')
    return fromBinary(decipher.output.getBytes())
  }
  throw new Error(`Unsupported content encryption ${oid}`)
}

/** The content key length each cipher needs (for the RSA countermeasure below). */
const KEY_LENGTH = {
  [OID.aes128]: 16,
  [OID.aes192]: 24,
  [OID.aes256]: 32,
  [OID.tripleDes]: 24,
  [OID.rc2]: 16,
}

/**
 * Decrypt EnvelopedData with your identities here.
 * @returns {Promise<{ data?: Uint8Array, problem?: string, lockedKeys?: object[] }>}
 */
async function decryptEnveloped(der, store) {
  const { pkijs, forge, toBinary, fromBinary } = await loadSmime()
  let info
  try {
    info = pkijs.ContentInfo.fromBER(der)
  } catch {
    return { problem: 'failed' }
  }
  if (info.contentType === OID.authEnvelopedData) return { problem: 'unsupported' }
  if (info.contentType !== OID.envelopedData) return { problem: 'failed' }
  const env = new pkijs.EnvelopedData({ schema: info.content })

  // Which of the recipients are you, and with which identity.
  const matches = []
  for (const row of await store.identities()) {
    const cert = await store.certOf(row)
    env.recipientInfos.forEach((ri, index) => {
      const value = ri.value
      const rids =
        ri.variant === 2
          ? (value.recipientEncryptedKeys?.encryptedKeys ?? []).map((k) => k.rid?.value ?? k.rid)
          : [value.rid]
      if (rids.some((rid) => ridMatches(rid, cert, row.subjectKeyId)))
        matches.push({ row, cert, index, ri })
    })
  }
  if (!matches.length) return { problem: 'noKey' }
  const usable = matches.filter((m) => store.privateKeyOf(m.row))
  if (!usable.length)
    return { problem: 'locked', lockedKeys: [...new Set(matches.map((m) => m.row))] }

  const { row, cert, index, ri } = usable[0]
  const pkcs8 = store.privateKeyOf(row)
  try {
    if (ri.variant === 1 && ri.value.keyEncryptionAlgorithm.algorithmId === OID.rsaEncryption) {
      // RSAES-PKCS1-v1_5. A padding failure becomes a random key, so a
      // damaged or forged message fails at the content like any other and
      // cannot be told apart (RFC 3218 §2.3, against Bleichenbacher).
      const key = forge.pki.privateKeyFromAsn1(forge.asn1.fromDer(toBinary(pkcs8)))
      const wanted =
        KEY_LENGTH[env.encryptedContentInfo.contentEncryptionAlgorithm.algorithmId] ?? 32
      let cek
      try {
        cek = fromBinary(key.decrypt(toBinary(octets(ri.value.encryptedKey)), 'RSAES-PKCS1-V1_5'))
        if (cek.length !== wanted) throw new Error('length')
      } catch {
        cek = crypto.getRandomValues(new Uint8Array(wanted))
      }
      return { data: await decryptContent(env.encryptedContentInfo, cek) }
    }
    const data = await env.decrypt(index, {
      recipientCertificate: cert,
      recipientPrivateKey: pkcs8,
    })
    return { data: new Uint8Array(data) }
  } catch (error) {
    if (/Unsupported content encryption/.test(String(error?.message)))
      return { problem: 'unsupported' }
    return { problem: 'failed' }
  }
}

/**
 * Check a CMS SignedData. `content` is the signed bytes for a detached
 * signature, or null when the content is inside.
 *
 * @returns {Promise<{ signature: object, content: Uint8Array | null }>}
 */
async function verifySigned(der, content, store, { from, date, learn }) {
  const { pkijs } = await loadSmime()
  const unknown = {
    status: 'unknown',
    keyId: '',
    fingerprint: null,
    signer: null,
    matchesSender: false,
    technology: 'smime',
  }
  let signed
  try {
    const info = pkijs.ContentInfo.fromBER(der)
    if (info.contentType !== OID.signedData)
      return { signature: { ...unknown, status: 'bad' }, content: null }
    signed = new pkijs.SignedData({ schema: info.content })
  } catch {
    return { signature: { ...unknown, status: 'bad' }, content: null }
  }
  const inner =
    content ?? (signed.encapContentInfo.eContent ? octets(signed.encapContentInfo.eContent) : null)
  const certs = (signed.certificates ?? []).filter((c) => c instanceof pkijs.Certificate)
  const sid = signed.signerInfos[0]?.sid
  let signerCert = certs.find((c) => ridMatches(sid, c, null))
  if (!signerCert && sid) {
    // Not carried: perhaps a certificate already here.
    for (const row of await store.list()) {
      const c = await store.certOf(row)
      if (ridMatches(sid, c, row.subjectKeyId)) {
        signerCert = c
        break
      }
    }
  }
  const keyId = sid?.serialNumber ? hex(sid.serialNumber.valueBlock.valueHexView) : ''
  if (!signerCert || !inner) return { signature: { ...unknown, keyId }, content: inner }

  // PKI.js looks for the signer among the message's own certificates.
  if (!certs.includes(signerCert))
    signed.certificates = [...(signed.certificates ?? []), signerCert]
  let verified
  try {
    const result = await signed.verify({
      signer: 0,
      data: content ?? undefined,
      checkChain: false,
      extendedMode: true,
      trustedCerts: [],
    })
    verified = !!result.signatureVerified
  } catch {
    verified = false
  }
  const info = await describeCertificate(signerCert)
  const sender = String(from ?? '').toLowerCase()
  const base = {
    keyId,
    fingerprint: info.fingerprint,
    signer: info.emails[0] ? `${info.subject} <${info.emails[0]}>` : info.subject,
    issuer: info.issuer,
    matchesSender: !!sender && info.emails.includes(sender),
    technology: 'smime',
  }
  if (!verified) return { signature: { ...base, status: 'bad', trust: null }, content: inner }
  const trust = await store.trust(signerCert, certs)
  if (learn && base.matchesSender && info.canEncrypt)
    await store.learn(signerCert, certs, date ?? Date.now()).catch(() => {})
  return {
    signature: { ...base, status: trust.trusted ? 'good' : 'untrusted', trust: trust.reason },
    content: inner,
  }
}

/** A multipart/signed entity: the signed part and its verification. */
async function openDetached(entity, store, options) {
  const { header, body } = splitEntity(entity)
  const parts = multipartParts(body, contentTypeOf(parseHeaders(header)).params.boundary)
  if (!parts || parts.length !== 2) return null
  const signed = binaryToBytes(canonicalLines(parts[0]))
  const { signature } = await verifySigned(bodyBytes(parts[1]), signed, store, options)
  return { entity: parts[0], signature }
}

/** Opaque signed data: the content is inside the signature. */
async function openOpaque(entity, store, options) {
  const { signature, content } = await verifySigned(bodyBytes(entity), null, store, options)
  return content ? { entity: bytesToBinary(content), signature } : null
}

/**
 * Open an S/MIME message for reading.
 *
 * @param {Uint8Array} raw
 * @param {ReturnType<import('./store.js').createCertStore>} store
 * @param {object} [options]
 * @param {string} [options.from] The From address.
 * @param {number} [options.date] The message's date, for keeping certificates.
 * @param {boolean} [options.learn] Keep the certificates of signatures that hold.
 * @returns {Promise<import('../pgp/mime.js').OpenedMessage & { technology: 'smime' } | null>}
 */
export async function openSmime(raw, store, options = {}) {
  const kind = smimeKind(raw)
  if (!kind) return null
  const text = bytesToBinary(raw)
  const result = {
    raw: null,
    kind,
    technology: 'smime',
    encrypted: false,
    signature: null,
    problem: null,
    lockedKeys: [],
  }
  let entity = text
  let level = kind

  if (level === 'enveloped') {
    result.encrypted = true
    const decrypted = await decryptEnveloped(bodyBytes(text), store)
    if (decrypted.problem)
      return { ...result, problem: decrypted.problem, lockedKeys: decrypted.lockedKeys ?? [] }
    entity = bytesToBinary(decrypted.data)
    level = kindOf(contentTypeOf(parseHeaders(splitEntity(entity).header)))
  }

  if (level === 'signed' || level === 'opaque') {
    const opened =
      level === 'signed'
        ? await openDetached(entity, store, options)
        : await openOpaque(entity, store, options)
    if (!opened)
      return result.encrypted
        ? { ...result, raw: binaryToBytes(replaceContent(text, entity)) }
        : { ...result, problem: 'failed' }
    result.signature = opened.signature
    entity = opened.entity
  }

  result.raw = binaryToBytes(replaceContent(text, entity))
  return result
}

/** The certificates of your identity's chain, to include with a signature. */
export async function chainFor(cert, store) {
  const intermediates = await store.intermediates()
  const chain = []
  let current = cert
  for (let i = 0; i < 5; i++) {
    const issuer = intermediates.find(
      (c) => sameName(c.subject, current.issuer) && !sameName(c.subject, c.issuer),
    )
    if (!issuer || chain.includes(issuer)) break
    chain.push(issuer)
    current = issuer
  }
  return chain
}

export { certificateDer }
