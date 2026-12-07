/**
 * S/MIME certificates on this device, in the `keys` table beside the
 * OpenPGP keys (pgp/keyring.js), one row per certificate by fingerprint:
 *
 *   smime-identity      Yours: a certificate with its private key, imported
 *                       from a PKCS#12 file (.p12, .pfx).
 *   smime-cert          Other people's, from their signed messages or
 *                       imported, for encrypting to them.
 *   smime-intermediate  Authorities between a certificate and its root,
 *                       kept so later chains can be completed.
 *   smime-ca            Authorities you chose to trust (a company CA).
 *
 * A private key is stored encrypted with a key derived from its password
 * (PBKDF2-SHA-256, 600,000 rounds, then AES-256-GCM): the same password
 * that protected the file. A file with an empty password has to be given
 * one. Unlocking keeps the key in this object's memory until it is locked
 * or the app closes. Nothing here is synced to the Numori account.
 */
import { loadSmime } from './lib.js'
import {
  certificateBlocks,
  certificateDer,
  describeCertificate,
  parseCertificate,
  verifyCertificate,
} from './certs.js'

export const SMIME_ERROR_CODES = {
  /** The file's password is wrong (or the file is damaged). */
  BAD_PASSWORD: 'BAD_PASSWORD',
  /** A password is needed: the file has none, and keys are only stored protected. */
  NEEDS_PASSWORD: 'NEEDS_PASSWORD',
  /** Not a certificate or PKCS#12 file. */
  INVALID_FILE: 'INVALID_FILE',
  /** A PKCS#12 file without a private key and its certificate. */
  NO_KEY: 'NO_KEY',
  /** An algorithm this app does not support. */
  UNSUPPORTED: 'UNSUPPORTED',
  NOT_FOUND: 'NOT_FOUND',
}

export class SmimeError extends Error {
  constructor(code, message = code) {
    super(message)
    this.name = 'SmimeError'
    this.code = code
  }
}

export const SMIME_TYPES = ['smime-identity', 'smime-cert', 'smime-intermediate', 'smime-ca']
const ITERATIONS = 600_000
const OID_RSA = '1.2.840.113549.1.1.1'
const OID_EC = '1.2.840.10045.2.1'
const rowId = (fingerprint) => `smime:${fingerprint}`
const lower = (email) =>
  String(email ?? '')
    .trim()
    .toLowerCase()
const b64 = (bytes) => {
  let s = ''
  const view = new Uint8Array(bytes)
  for (let i = 0; i < view.length; i += 0x8000)
    s += String.fromCharCode(...view.subarray(i, i + 0x8000))
  return btoa(s)
}
const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

async function passwordKey(password, salt, usage) {
  const material = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  )
}

/** A PKCS#8 private key, encrypted for storage. */
export async function sealPrivateKey(pkcs8, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await passwordKey(password, salt, 'encrypt')
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, pkcs8)
  return {
    kdf: 'PBKDF2-SHA-256',
    iterations: ITERATIONS,
    salt: b64(salt),
    iv: b64(iv),
    data: b64(data),
  }
}

/** @throws {SmimeError} BAD_PASSWORD */
export async function openPrivateKey(sealed, password) {
  try {
    const key = await passwordKey(password, unb64(sealed.salt), 'decrypt')
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: unb64(sealed.iv) },
        key,
        unb64(sealed.data),
      ),
    )
  } catch {
    throw new SmimeError(SMIME_ERROR_CODES.BAD_PASSWORD)
  }
}

/** The WebCrypto parameters for signing with a key of this algorithm. */
export function signingAlgorithm(cert) {
  const spki = cert.subjectPublicKeyInfo.algorithm
  if (spki.algorithmId === OID_RSA) return { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
  if (spki.algorithmId === OID_EC) {
    const curve = {
      '1.2.840.10045.3.1.7': 'P-256',
      '1.3.132.0.34': 'P-384',
      '1.3.132.0.35': 'P-521',
    }[spki.algorithmParams?.valueBlock?.toString()]
    if (!curve) throw new SmimeError(SMIME_ERROR_CODES.UNSUPPORTED, 'Unsupported curve')
    return { name: 'ECDSA', namedCurve: curve, hash: 'SHA-256' }
  }
  throw new SmimeError(SMIME_ERROR_CODES.UNSUPPORTED, `Unsupported key ${spki.algorithmId}`)
}

/** Whether a PKCS#8 private key belongs to a certificate: sign with one, verify with the other. */
async function keyMatches(pkcs8, cert) {
  try {
    const algorithm = signingAlgorithm(cert)
    const priv = await crypto.subtle.importKey('pkcs8', pkcs8, algorithm, false, ['sign'])
    const challenge = crypto.getRandomValues(new Uint8Array(32))
    const params = algorithm.name === 'ECDSA' ? { name: 'ECDSA', hash: 'SHA-256' } : algorithm
    const signature = await crypto.subtle.sign(params, priv, challenge)
    const spki = cert.subjectPublicKeyInfo.toSchema().toBER(false)
    const pub = await crypto.subtle.importKey('spki', spki, algorithm, false, ['verify'])
    return crypto.subtle.verify(params, pub, signature, challenge)
  } catch {
    return false
  }
}

/**
 * Read a PKCS#12 file: its private key (PKCS#8) and certificates (DER).
 * Modern files (PBES2, AES) through PKI.js; older ones (3DES, RC2, as the
 * macOS Keychain exports) through forge, which reads RSA keys only.
 *
 * @param {Uint8Array} bytes
 * @param {string} password
 * @returns {Promise<{ keys: Uint8Array[], certs: Uint8Array[] }>}
 */
export async function readPkcs12(bytes, password) {
  const { pkijs, forge, toBinary, fromBinary } = await loadSmime()
  let pfx
  try {
    pfx = pkijs.PFX.fromBER(bytes)
  } catch {
    throw new SmimeError(SMIME_ERROR_CODES.INVALID_FILE)
  }
  const pw = new TextEncoder().encode(password).buffer
  try {
    await pfx.parseInternalValues({ password: pw, checkIntegrity: true })
  } catch (error) {
    if (/integrity|mac/i.test(String(error?.message)))
      throw new SmimeError(SMIME_ERROR_CODES.BAD_PASSWORD)
    throw new SmimeError(SMIME_ERROR_CODES.INVALID_FILE)
  }
  const keys = []
  const certs = []
  try {
    const safe = pfx.parsedValue.authenticatedSafe
    await safe.parseInternalValues({
      safeContents: safe.safeContents.map(() => ({ password: pw })),
    })
    for (const contents of safe.parsedValue.safeContents) {
      for (const bag of contents.value.safeBags) {
        if (bag.bagId === '1.2.840.113549.1.12.10.1.2') {
          await bag.bagValue.parseInternalValues({ password: pw })
          keys.push(new Uint8Array(bag.bagValue.parsedValue.toSchema().toBER(false)))
        } else if (bag.bagId === '1.2.840.113549.1.12.10.1.1') {
          keys.push(new Uint8Array(bag.bagValue.toSchema().toBER(false)))
        } else if (bag.bagId === '1.2.840.113549.1.12.10.1.3' && bag.bagValue.parsedValue) {
          certs.push(certificateDer(bag.bagValue.parsedValue))
        }
      }
    }
    return { keys, certs }
  } catch (error) {
    if (
      !/contentEncryptionAlgorithm|Unknown|not supported|Unsupported/i.test(String(error?.message))
    )
      throw new SmimeError(SMIME_ERROR_CODES.BAD_PASSWORD)
  }
  // An older file: forge.
  try {
    const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(toBinary(bytes)), true, password)
    const oids = forge.pki.oids
    for (const type of [oids.pkcs8ShroudedKeyBag, oids.keyBag]) {
      for (const bag of p12.getBags({ bagType: type })[type] ?? []) {
        if (!bag.key)
          throw new SmimeError(SMIME_ERROR_CODES.UNSUPPORTED, 'Only RSA keys in older files')
        const info = forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(bag.key))
        keys.push(fromBinary(forge.asn1.toDer(info).getBytes()))
      }
    }
    for (const bag of p12.getBags({ bagType: oids.certBag })[oids.certBag] ?? []) {
      if (bag.cert)
        certs.push(fromBinary(forge.asn1.toDer(forge.pki.certificateToAsn1(bag.cert)).getBytes()))
      else if (bag.asn1)
        certs.push(fromBinary(forge.asn1.toDer(bag.asn1.value[1].value[0]).getBytes()))
    }
  } catch (error) {
    if (error instanceof SmimeError) throw error
    if (/mac|password|invalid/i.test(String(error?.message)))
      throw new SmimeError(SMIME_ERROR_CODES.BAD_PASSWORD)
    throw new SmimeError(SMIME_ERROR_CODES.UNSUPPORTED, String(error?.message))
  }
  return { keys, certs }
}

/**
 * @param {import('dexie').Dexie} db
 * @param {object} [options]
 * @param {() => number} [options.now]
 */
export function createCertStore(db, { now = Date.now } = {}) {
  /** fingerprint → PKCS#8 bytes, in memory only. */
  const unlocked = new Map()
  const parsed = new Map()
  const listeners = new Set()
  const changed = () => listeners.forEach((fn) => fn())

  async function certOf(row) {
    if (!parsed.has(row.id)) parsed.set(row.id, await parseCertificate(unb64(row.der)))
    return parsed.get(row.id)
  }

  const rows = () => db.keys.where('type').anyOf(SMIME_TYPES).toArray()

  /** Store a certificate as a type, keeping a stronger type already there. */
  async function storeCert(cert, type, { source, extra = {} }) {
    const info = await describeCertificate(cert)
    const id = rowId(info.fingerprint)
    const existing = await db.keys.get(id)
    const rank = { 'smime-intermediate': 0, 'smime-cert': 1, 'smime-ca': 2, 'smime-identity': 3 }
    if (existing && rank[existing.type] >= rank[type] && !extra.key) {
      if (existing.type === type && extra.lastSeen)
        await db.keys.update(id, { lastSeen: Math.max(existing.lastSeen ?? 0, extra.lastSeen) })
      return existing
    }
    const time = now()
    const { der, ...described } = info
    const row = {
      id,
      type,
      ...described,
      der: b64(der),
      source: existing?.source && existing.source !== 'message' ? existing.source : source,
      addedAt: existing?.addedAt ?? time,
      updatedAt: time,
      ...extra,
    }
    await db.keys.put(row)
    parsed.delete(id)
    changed()
    return row
  }

  async function intermediates() {
    const list = (await rows()).filter(
      (r) => r.type === 'smime-intermediate' || (r.isCa && r.type !== 'smime-ca'),
    )
    return Promise.all(list.map(certOf))
  }

  async function userRoots() {
    return Promise.all((await rows()).filter((r) => r.type === 'smime-ca').map(certOf))
  }

  const store = {
    onChange(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },

    list: rows,
    get: (id) => db.keys.get(id),
    certOf,

    /**
     * Import your certificate and key from a PKCS#12 file.
     *
     * @param {Uint8Array} bytes
     * @param {string} password The file's password; it also protects the key here.
     * @returns {Promise<object[]>} The identity rows added.
     */
    async importPkcs12(bytes, password) {
      if (!password) throw new SmimeError(SMIME_ERROR_CODES.NEEDS_PASSWORD)
      const { keys, certs } = await readPkcs12(bytes, password)
      const parsedCerts = await Promise.all(certs.map(parseCertificate))
      const added = []
      for (const pkcs8 of keys) {
        const cert = await (async () => {
          for (const c of parsedCerts) if (await keyMatches(pkcs8, c)) return c
          return null
        })()
        if (!cert) continue
        const sealed = await sealPrivateKey(pkcs8, password)
        const chain = parsedCerts.filter((c) => c !== cert)
        for (const c of chain) await storeCert(c, 'smime-intermediate', { source: 'imported' })
        const row = await storeCert(cert, 'smime-identity', {
          source: 'imported',
          extra: { key: sealed },
        })
        unlocked.set(row.fingerprint, pkcs8)
        added.push(row)
      }
      if (!added.length) throw new SmimeError(SMIME_ERROR_CODES.NO_KEY)
      changed()
      return added
    },

    /**
     * Import certificates (PEM or DER): someone's certificate, or an
     * authority to trust (`asAuthority`).
     *
     * @param {string | Uint8Array} input
     * @param {object} [options]
     * @param {boolean} [options.asAuthority]
     */
    async importCertificates(input, { asAuthority = false } = {}) {
      let certs
      try {
        certs = await Promise.all(certificateBlocks(input).map(parseCertificate))
      } catch {
        throw new SmimeError(SMIME_ERROR_CODES.INVALID_FILE)
      }
      if (!certs.length) throw new SmimeError(SMIME_ERROR_CODES.INVALID_FILE)
      const out = []
      for (const cert of certs) {
        const info = await describeCertificate(cert)
        const type = asAuthority ? 'smime-ca' : info.isCa ? 'smime-intermediate' : 'smime-cert'
        if (asAuthority && !info.isCa)
          throw new SmimeError(SMIME_ERROR_CODES.INVALID_FILE, 'Not an authority')
        out.push(await storeCert(cert, type, { source: 'imported' }))
      }
      return out
    },

    /**
     * Keep the certificates a signed message carried: the signer's (for
     * encrypting to them later) and the authorities with it.
     */
    async learn(signer, others, date) {
      for (const c of others) {
        if (c === signer) continue
        const info = await describeCertificate(c)
        if (info.isCa) await storeCert(c, 'smime-intermediate', { source: 'message' })
      }
      return storeCert(signer, 'smime-cert', { source: 'message', extra: { lastSeen: date } })
    },

    async exportCertificate(id) {
      const row = await db.keys.get(id)
      if (!row) throw new SmimeError(SMIME_ERROR_CODES.NOT_FOUND)
      return `-----BEGIN CERTIFICATE-----\n${row.der.match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`
    },

    async remove(id) {
      const row = await db.keys.get(id)
      if (!row) return
      unlocked.delete(row.fingerprint)
      parsed.delete(id)
      await db.keys.delete(id)
      changed()
    },

    // ── Unlocking ──

    isUnlocked: (fingerprint) => unlocked.has(fingerprint),
    unlockedFingerprints: () => [...unlocked.keys()],

    async unlock(id, password) {
      const row = await db.keys.get(id)
      if (row?.type !== 'smime-identity') throw new SmimeError(SMIME_ERROR_CODES.NOT_FOUND)
      unlocked.set(row.fingerprint, await openPrivateKey(row.key, password))
      changed()
    },

    lock() {
      unlocked.clear()
      changed()
    },

    /** The unlocked PKCS#8 key of an identity row, or null. */
    privateKeyOf: (row) => unlocked.get(row?.fingerprint) ?? null,

    // ── Trust and lookup ──

    /** The intermediate authorities and your own trusted authorities, parsed. */
    intermediates,
    userRoots,

    /** Whether a certificate is trusted for email now. */
    async trust(cert, extraIntermediates = []) {
      return verifyCertificate(cert, {
        intermediates: [...extraIntermediates, ...(await intermediates())],
        userRoots: await userRoots(),
        date: new Date(now()),
      })
    },

    /** Your identities for an address that can still be used, newest first. */
    async identitiesFor(email) {
      const list = await db.keys.where('emails').equals(lower(email)).toArray()
      return list
        .filter((r) => r.type === 'smime-identity' && r.notAfter > now() && r.forEmail)
        .sort((a, b) => b.notBefore - a.notBefore)
    },

    /**
     * The certificate to encrypt to for an address: valid now, for email,
     * able to encrypt, and trusted; the newest of those (yours first).
     */
    async certificateFor(email) {
      const list = (await db.keys.where('emails').equals(lower(email)).toArray()).filter(
        (r) =>
          (r.type === 'smime-cert' || r.type === 'smime-identity') &&
          r.canEncrypt &&
          r.forEmail &&
          r.notBefore <= now() &&
          r.notAfter > now(),
      )
      list.sort(
        (a, b) =>
          (b.type === 'smime-identity') - (a.type === 'smime-identity') ||
          b.notBefore - a.notBefore,
      )
      for (const row of list) if ((await store.trust(await certOf(row))).trusted) return row
      return null
    },

    /** Identity rows (yours), for finding the one a message was encrypted to. */
    identities: async () => (await rows()).filter((r) => r.type === 'smime-identity'),
  }
  return store
}
