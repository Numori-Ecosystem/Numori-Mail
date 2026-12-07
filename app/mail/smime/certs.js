/**
 * X.509 certificates for S/MIME: reading them, and deciding whether to trust
 * one for an address.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * TRUST
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * A certificate is trusted for email when a chain leads from it to a root
 * that is trusted for email, and every certificate on the way is within its
 * dates, is allowed to sign certificates (CA, key usage), and, if it limits
 * what it may be used for (extended key usage), allows email protection.
 *
 * The roots are Mozilla's, with the Email trust bit (roots.js, refreshed by
 * scripts/smime-roots.mjs), the list Thunderbird uses, honouring Mozilla's
 * "distrust after" dates. Users can add an authority of their own (a company
 * CA) in Settings → Encryption. Intermediate certificates come from the
 * messages themselves and from imported files, and are kept, because a
 * later message may leave them out.
 *
 * Not checked: revocation (CRL, OCSP). Asking the CA whether a certificate
 * was revoked tells it whose mail you are reading, and needs the network
 * each time a message is opened; a revoked certificate still shows as good
 * until it expires. See the README.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { loadSmime } from './lib.js'

const OID = {
  emailAddress: '1.2.840.113549.1.9.1',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  subjectAltName: '2.5.29.17',
  keyUsage: '2.5.29.15',
  extKeyUsage: '2.5.29.37',
  basicConstraints: '2.5.29.19',
  subjectKeyId: '2.5.29.14',
  emailProtection: '1.3.6.1.5.5.7.3.4',
  anyExtendedKeyUsage: '2.5.29.37.0',
  rsa: '1.2.840.113549.1.1.1',
  ec: '1.2.840.10045.2.1',
}

const CURVES = {
  '1.2.840.10045.3.1.7': 'P-256',
  '1.3.132.0.34': 'P-384',
  '1.3.132.0.35': 'P-521',
}

const hex = (bytes) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')

/** DER bytes of a certificate. */
export const certificateDer = (cert) => new Uint8Array(cert.toSchema(true).toBER(false))

/** SHA-256 fingerprint, lower-case hex. */
export async function fingerprintOf(der) {
  return hex(await crypto.subtle.digest('SHA-256', der))
}

/** PEM, DER, or several PEM blocks: every certificate in the input, as DER. */
export function certificateBlocks(input) {
  if (typeof input === 'string' || isPem(input)) {
    const text = typeof input === 'string' ? input : new TextDecoder().decode(input)
    const blocks = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? []
    return blocks.map((b) =>
      Uint8Array.from(atob(b.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0)),
    )
  }
  return [input]
}

function isPem(bytes) {
  return new TextDecoder().decode(bytes.subarray(0, 64)).includes('-----BEGIN')
}

/**
 * Parse a certificate.
 * @param {Uint8Array} der
 */
export async function parseCertificate(der) {
  const { pkijs } = await loadSmime()
  return pkijs.Certificate.fromBER(der)
}

/** The value of one attribute of a name, or null. */
function nameValue(name, oid) {
  const found = name.typesAndValues.find((t) => t.type === oid)
  return found ? String(found.value.valueBlock.value) : null
}

/** A distinguished name as one readable line. */
function nameText(name) {
  return (
    nameValue(name, OID.commonName) ??
    nameValue(name, OID.organization) ??
    name.typesAndValues.map((t) => String(t.value.valueBlock.value)).join(', ')
  )
}

const extension = (cert, oid) => cert.extensions?.find((e) => e.extnID === oid) ?? null

/** Key usage bits, or null when the certificate does not limit them. */
function keyUsage(cert) {
  const ext = extension(cert, OID.keyUsage)
  if (!ext) return null
  const view = ext.parsedValue?.valueBlock?.valueHexView ?? new Uint8Array()
  const byte0 = view[0] ?? 0
  const byte1 = view[1] ?? 0
  return {
    digitalSignature: !!(byte0 & 0x80),
    nonRepudiation: !!(byte0 & 0x40),
    keyEncipherment: !!(byte0 & 0x20),
    keyAgreement: !!(byte0 & 0x08),
    keyCertSign: !!(byte0 & 0x04),
    decipherOnly: !!(byte1 & 0x80),
  }
}

/** Extended key usages, or null when the certificate does not limit them. */
function extendedKeyUsage(cert) {
  const ext = extension(cert, OID.extKeyUsage)
  return ext ? (ext.parsedValue?.keyPurposes ?? []) : null
}

/** Whether a certificate allows email protection (or does not say). */
export function allowsEmail(cert) {
  const purposes = extendedKeyUsage(cert)
  return (
    !purposes ||
    purposes.includes(OID.emailProtection) ||
    purposes.includes(OID.anyExtendedKeyUsage)
  )
}

function isCa(cert) {
  const ext = extension(cert, OID.basicConstraints)
  return !!ext?.parsedValue?.cA
}

/** Addresses a certificate is for: its subjectAltName e-mail entries and the subject's emailAddress. */
function emailsOf(cert) {
  const emails = []
  const san = extension(cert, OID.subjectAltName)
  for (const name of san?.parsedValue?.altNames ?? []) {
    if (name.type === 1) emails.push(String(name.value).toLowerCase())
  }
  const subjectEmail = nameValue(cert.subject, OID.emailAddress)
  if (subjectEmail) emails.push(subjectEmail.toLowerCase())
  return [...new Set(emails)]
}

/** The key's algorithm and size, e.g. `RSA 2048` or `EC P-256`. */
export function keyAlgorithmOf(cert) {
  const spki = cert.subjectPublicKeyInfo
  if (spki.algorithm.algorithmId === OID.rsa) {
    const modulus = spki.parsedKey?.modulus?.valueBlock?.valueHexView
    const bits = modulus ? (modulus.length - (modulus[0] === 0 ? 1 : 0)) * 8 : null
    return { name: 'RSA', bits, curve: null }
  }
  if (spki.algorithm.algorithmId === OID.ec) {
    const curve = CURVES[spki.algorithm.algorithmParams?.valueBlock?.toString()] ?? null
    return { name: 'EC', bits: null, curve }
  }
  return { name: spki.algorithm.algorithmId, bits: null, curve: null }
}

/**
 * What the store keeps about a certificate.
 * @param {object} cert pkijs Certificate
 */
export async function describeCertificate(cert) {
  const der = certificateDer(cert)
  const usage = keyUsage(cert)
  const algorithm = keyAlgorithmOf(cert)
  const ski = extension(cert, OID.subjectKeyId)?.parsedValue?.valueBlock?.valueHexView
  const rsa = algorithm.name === 'RSA'
  return {
    fingerprint: await fingerprintOf(der),
    subject: nameText(cert.subject),
    issuer: nameText(cert.issuer),
    emails: emailsOf(cert),
    serial: hex(cert.serialNumber.valueBlock.valueHexView),
    subjectKeyId: ski ? hex(ski) : null,
    notBefore: cert.notBefore.value.getTime(),
    notAfter: cert.notAfter.value.getTime(),
    algorithm: [algorithm.name, algorithm.bits ?? algorithm.curve].filter(Boolean).join(' '),
    isCa: isCa(cert),
    selfSigned:
      hex(cert.issuer.toSchema().toBER(false)) === hex(cert.subject.toSchema().toBER(false)),
    canSign: !usage || usage.digitalSignature || usage.nonRepudiation,
    canEncrypt: !usage || (rsa ? usage.keyEncipherment : usage.keyAgreement),
    forEmail: allowsEmail(cert),
    der,
  }
}

// ── Roots ───────────────────────────────────────────────────────────────

let rootsLoading = null

/** Mozilla's email roots, parsed once: `[{ cert, sha256, distrustAfter }]`. */
export function builtInRoots() {
  rootsLoading ??= (async () => {
    const [{ default: list }, { pkijs }] = await Promise.all([import('./roots.js'), loadSmime()])
    return list.map((r) => ({
      cert: pkijs.Certificate.fromBER(Uint8Array.from(atob(r.der), (c) => c.charCodeAt(0))),
      sha256: r.sha256,
      distrustAfter: r.distrustAfter,
      name: r.name,
    }))
  })().catch((error) => {
    rootsLoading = null
    throw error
  })
  return rootsLoading
}

/**
 * @typedef {object} Trust
 * @property {boolean} trusted For email, now.
 * @property {'expired' | 'notYetValid' | 'untrusted' | 'selfSigned' | 'notForEmail' | 'distrusted' | null} reason
 *   Why not: expired / not yet valid (the certificate's own dates),
 *   untrusted (no chain to a trusted root), self-signed, not for email
 *   (its usages exclude email), distrusted (its root stopped being trusted
 *   for certificates issued after a date).
 * @property {string | null} root The trusted root's name, when trusted.
 */

/**
 * Whether to trust a certificate for email.
 *
 * @param {object} cert pkijs Certificate
 * @param {object} options
 * @param {object[]} [options.intermediates] pkijs Certificates that may complete the chain.
 * @param {object[]} [options.userRoots] Authorities the user trusts.
 * @param {Date} [options.date]
 * @returns {Promise<Trust>}
 */
export async function verifyCertificate(
  cert,
  { intermediates = [], userRoots = [], date = new Date() } = {},
) {
  const { pkijs } = await loadSmime()
  const time = date.getTime()
  if (cert.notAfter.value.getTime() < time) return { trusted: false, reason: 'expired', root: null }
  if (cert.notBefore.value.getTime() > time)
    return { trusted: false, reason: 'notYetValid', root: null }
  if (!allowsEmail(cert)) return { trusted: false, reason: 'notForEmail', root: null }

  const roots = await builtInRoots()
  const trustedCerts = [...roots.map((r) => r.cert), ...userRoots]
  const engine = new pkijs.CertificateChainValidationEngine({
    trustedCerts,
    certs: [...intermediates, cert],
    checkDate: date,
  })
  let result
  try {
    result = await engine.verify()
  } catch {
    result = { result: false }
  }
  if (!result.result) {
    const self = (await describeCertificate(cert)).selfSigned
    return { trusted: false, reason: self ? 'selfSigned' : 'untrusted', root: null }
  }
  // The chain (end entity first): every CA on the way must allow email too.
  const path = result.certificatePath ?? []
  if (path.some((c) => !allowsEmail(c)))
    return { trusted: false, reason: 'notForEmail', root: null }
  const top = path.at(-1)
  const topDer = top ? hex(certificateDer(top)) : null
  const builtIn = topDer
    ? await (async () => {
        for (const r of roots) if (hex(certificateDer(r.cert)) === topDer) return r
        return null
      })()
    : null
  if (builtIn?.distrustAfter && cert.notBefore.value.getTime() > builtIn.distrustAfter)
    return { trusted: false, reason: 'distrusted', root: null }
  return {
    trusted: true,
    reason: null,
    root: builtIn?.name ?? (top ? nameText(top.subject) : null),
  }
}
