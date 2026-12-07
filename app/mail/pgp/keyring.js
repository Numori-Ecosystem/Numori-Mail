/**
 * OpenPGP keys on this device: your own (secret) keys and other people's
 * public keys, in the `keys` table.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * HOW KEYS ARE KEPT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * One row per key, by fingerprint (`pgp:<fingerprint>`). A secret key's row
 * also serves as its public key, so encrypting to yourself needs no second
 * copy. Rows hold the armored key plus what lists and lookups need without
 * parsing it: the e-mail addresses of its user IDs (indexed), the key IDs of
 * the key and its subkeys (to find the key a message was encrypted to or
 * signed with), dates and the algorithm.
 *
 * Secret keys are always stored protected by a passphrase, using the key's
 * own OpenPGP encryption (S2K), so the row on disk is useless without it.
 * A key imported without one has to be given one first. Unlocking keeps the
 * decrypted key in memory only, in this keyring object, until it is locked
 * again or the app closes. Keys never leave the device unless the user
 * exports them; they are not synced to the Numori account.
 *
 * Where a key came from is kept (`source`): made here, imported by the user,
 * found by a lookup (WKD or a keyserver), or learnt from a message's
 * Autocrypt header. Autocrypt keys replace each other as newer messages
 * arrive; keys the user imported are never replaced by them.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { loadOpenpgp } from './openpgp.js'

export const PGP_ERROR_CODES = {
  /** The passphrase did not unlock the key. */
  BAD_PASSPHRASE: 'BAD_PASSPHRASE',
  /** A secret key without a passphrase: give it one to import it. */
  NEEDS_PASSPHRASE: 'NEEDS_PASSPHRASE',
  /** Nothing in the text or file was an OpenPGP key. */
  INVALID_KEY: 'INVALID_KEY',
  /** No such key in the keyring. */
  NOT_FOUND: 'NOT_FOUND',
}

export class PgpError extends Error {
  constructor(code, message = code) {
    super(message)
    this.name = 'PgpError'
    this.code = code
  }
}

const ADDRESS = /<([^<>\s]+@[^<>\s]+)>|([^\s<>"]+@[^\s<>"]+)/

/** The address in a user ID such as `Alex <alex@example.org>`, lower-cased. */
export function emailOfUserId(userId) {
  const m = ADDRESS.exec(userId ?? '')
  return m ? (m[1] ?? m[2]).toLowerCase() : null
}

const lower = (email) =>
  String(email ?? '')
    .trim()
    .toLowerCase()
const rowId = (fingerprint) => `pgp:${fingerprint}`

/**
 * What the keyring keeps about a key besides the key itself.
 *
 * @param {import('openpgp').Key} key
 */
export async function describeKey(key) {
  const userIds = key.getUserIDs()
  const expires = await key.getExpirationTime().catch(() => null)
  let canEncrypt = true
  try {
    await key.getEncryptionKey()
  } catch {
    canEncrypt = false
  }
  const revoked = await key.isRevoked().catch(() => false)
  const info = key.getAlgorithmInfo()
  return {
    fingerprint: key.getFingerprint().toLowerCase(),
    keyId: key.getKeyID().toHex().toLowerCase(),
    keyIds: key.getKeyIDs().map((id) => id.toHex().toLowerCase()),
    userIds,
    emails: [...new Set(userIds.map(emailOfUserId).filter(Boolean))],
    created: key.getCreationTime().getTime(),
    expires: expires instanceof Date ? expires.getTime() : null,
    algorithm: info.curve ? `${info.algorithm} (${info.curve})` : info.algorithm,
    bits: info.bits ?? null,
    revoked,
    canEncrypt,
  }
}

/** Split text into its armored key blocks (a file may hold several). */
function armoredBlocks(text) {
  const blocks =
    text.match(
      /-----BEGIN PGP (?:PUBLIC|PRIVATE) KEY BLOCK-----[\s\S]*?-----END PGP (?:PUBLIC|PRIVATE) KEY BLOCK-----/g,
    ) ?? []
  return blocks
}

/**
 * Every key in armored text or binary data.
 *
 * @param {string | Uint8Array} input
 * @returns {Promise<import('openpgp').Key[]>}
 */
export async function readAnyKeys(input) {
  const openpgp = await loadOpenpgp()
  const keys = []
  try {
    if (typeof input === 'string') {
      for (const armoredKeys of armoredBlocks(input))
        keys.push(...(await openpgp.readKeys({ armoredKeys })))
    } else if (input?.length) {
      const text = new TextDecoder().decode(input.subarray(0, 64))
      if (text.includes('-----BEGIN PGP')) return readAnyKeys(new TextDecoder().decode(input))
      keys.push(...(await openpgp.readKeys({ binaryKeys: input })))
    }
  } catch {
    throw new PgpError(PGP_ERROR_CODES.INVALID_KEY, 'Not an OpenPGP key')
  }
  if (!keys.length) throw new PgpError(PGP_ERROR_CODES.INVALID_KEY, 'No key found')
  return keys
}

/** Whether a secret key has any secret material stored without a passphrase. */
function hasUnprotectedSecret(key) {
  return key.getKeys().some((k) => k.keyPacket.isDecrypted?.() && !k.keyPacket.isDummy?.())
}

/**
 * @param {import('dexie').Dexie} db
 * @param {object} [options]
 * @param {() => number} [options.now]
 */
export function createKeyring(db, { now = Date.now } = {}) {
  /** fingerprint → decrypted secret key, in memory only. */
  const unlocked = new Map()
  /** row id + updatedAt → parsed key, so rows are not parsed on every message. */
  const parsed = new Map()
  const listeners = new Set()
  const changed = () => listeners.forEach((fn) => fn())

  async function keyOf(row) {
    const cacheKey = `${row.id}|${row.updatedAt}`
    if (!parsed.has(cacheKey)) {
      const openpgp = await loadOpenpgp()
      const key =
        row.type === 'pgp-secret'
          ? await openpgp.readPrivateKey({ armoredKey: row.armored })
          : await openpgp.readKey({ armoredKey: row.armored })
      parsed.set(cacheKey, key)
    }
    return parsed.get(cacheKey)
  }

  const pgpRows = () => db.keys.where('type').anyOf('pgp-secret', 'pgp-public').toArray()

  async function store(key, { source, existing, extra = {} }) {
    const info = await describeKey(key)
    const time = now()
    const row = {
      id: rowId(info.fingerprint),
      type: key.isPrivate() ? 'pgp-secret' : 'pgp-public',
      ...info,
      // Autocrypt keys are filed under the address that sent them, whatever
      // their user IDs say.
      emails: [...new Set([...info.emails, ...(extra.emails ?? [])])],
      armored: key.armor(),
      source: existing?.source && existing.source !== 'autocrypt' ? existing.source : source,
      addedAt: existing?.addedAt ?? time,
      updatedAt: time,
      autocrypt: extra.autocrypt ?? existing?.autocrypt ?? null,
    }
    await db.keys.put(row)
    changed()
    return row
  }

  /**
   * Add a key, merging it with the copy already here (new user IDs, subkeys,
   * revocations). A public key never replaces a secret one; a secret key
   * takes the place of its public key.
   */
  async function add(key, { source, extra } = {}) {
    const fingerprint = key.getFingerprint().toLowerCase()
    const existing = await db.keys.get(rowId(fingerprint))
    let merged = key
    if (existing) {
      const current = await keyOf(existing)
      if (current.isPrivate() || !key.isPrivate()) merged = await current.update(key)
      else merged = await key.update(current)
    }
    return store(merged, { source, existing, extra })
  }

  return {
    /** Call `fn` whenever keys are added, removed, unlocked or locked. */
    onChange(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },

    list: pgpRows,

    get: (id) => db.keys.get(id),

    /** The parsed key of a row. */
    keyOf,

    /**
     * Make a new key pair for an address: Curve25519 (EdDSA for signing,
     * ECDH for encryption), which every current OpenPGP program reads.
     *
     * @param {object} options
     * @param {string} [options.name]
     * @param {string} options.email
     * @param {string} options.passphrase
     */
    async generate({ name, email, passphrase }) {
      if (!passphrase) throw new PgpError(PGP_ERROR_CODES.NEEDS_PASSPHRASE)
      const openpgp = await loadOpenpgp()
      const { privateKey } = await openpgp.generateKey({
        type: 'ecc',
        curve: 'curve25519Legacy',
        userIDs: [name ? { name, email } : { email }],
        passphrase,
        format: 'object',
      })
      const row = await store(privateKey, { source: 'generated' })
      return row
    },

    /**
     * Import keys from armored text or a binary file.
     *
     * @param {string | Uint8Array} input
     * @param {object} [options]
     * @param {string} [options.passphrase] For a secret key that has none:
     *   protect it with this.
     * @param {string} [options.source]
     * @returns {Promise<object[]>} The rows added or updated.
     */
    async import(input, { passphrase, source = 'imported' } = {}) {
      const openpgp = await loadOpenpgp()
      const keys = await readAnyKeys(input)
      const prepared = []
      for (const key of keys) {
        if (key.isPrivate() && hasUnprotectedSecret(key)) {
          if (!passphrase) throw new PgpError(PGP_ERROR_CODES.NEEDS_PASSPHRASE)
          prepared.push(await openpgp.encryptKey({ privateKey: key, passphrase }))
        } else {
          prepared.push(key)
        }
      }
      const rows = []
      for (const key of prepared) rows.push(await add(key, { source }))
      return rows
    },

    /** The armored public key of a row, to give to others. */
    async exportPublic(id) {
      const row = await db.keys.get(id)
      if (!row) throw new PgpError(PGP_ERROR_CODES.NOT_FOUND)
      return (await keyOf(row)).toPublic().armor()
    },

    /** The armored secret key, still protected by its passphrase (a backup). */
    async exportSecret(id) {
      const row = await db.keys.get(id)
      if (row?.type !== 'pgp-secret') throw new PgpError(PGP_ERROR_CODES.NOT_FOUND)
      return row.armored
    },

    async remove(id) {
      const row = await db.keys.get(id)
      if (!row) return
      unlocked.delete(row.fingerprint)
      await db.keys.delete(id)
      changed()
    },

    // ── Unlocking ──

    isUnlocked: (fingerprint) => unlocked.has(fingerprint),

    unlockedFingerprints: () => [...unlocked.keys()],

    /**
     * Unlock a secret key for this session.
     * @throws {PgpError} BAD_PASSPHRASE
     */
    async unlock(id, passphrase) {
      const row = await db.keys.get(id)
      if (row?.type !== 'pgp-secret') throw new PgpError(PGP_ERROR_CODES.NOT_FOUND)
      const openpgp = await loadOpenpgp()
      try {
        const key = await openpgp.decryptKey({ privateKey: await keyOf(row), passphrase })
        unlocked.set(row.fingerprint, key)
      } catch {
        throw new PgpError(PGP_ERROR_CODES.BAD_PASSPHRASE)
      }
      changed()
    },

    /** Forget every unlocked key. */
    lock() {
      unlocked.clear()
      changed()
    },

    /** The unlocked key of a row, or null. */
    unlockedKey: (row) => unlocked.get(row?.fingerprint) ?? null,

    // ── Finding keys ──

    /**
     * Your usable secret keys for an address, newest first.
     * @param {string} email
     */
    async secretKeysFor(email) {
      const rows = await db.keys.where('emails').equals(lower(email)).toArray()
      return rows
        .filter((r) => r.type === 'pgp-secret' && usable(r, now()))
        .sort((a, b) => b.created - a.created)
    },

    /**
     * The key to encrypt to for an address: a usable key, preferring your
     * own, then ones you imported or looked up, then Autocrypt; the newest
     * of those.
     *
     * @param {string} email
     * @returns {Promise<object | null>} The row.
     */
    async publicKeyFor(email) {
      const rows = (await db.keys.where('emails').equals(lower(email)).toArray()).filter(
        (r) => (r.type === 'pgp-secret' || r.type === 'pgp-public') && usable(r, now()),
      )
      const rank = (r) => (r.type === 'pgp-secret' ? 2 : r.source === 'autocrypt' ? 0 : 1)
      rows.sort((a, b) => rank(b) - rank(a) || b.created - a.created)
      return rows[0] ?? null
    },

    /**
     * Rows whose key or subkeys have one of these key IDs.
     * @param {string[]} keyIds Hex, any case.
     */
    async rowsWithKeyIds(keyIds) {
      const wanted = new Set(keyIds.map((id) => id.toLowerCase()))
      return (await pgpRows()).filter((r) => r.keyIds.some((id) => wanted.has(id)))
    },

    // ── Autocrypt ──

    /**
     * Keep the key from a message's Autocrypt header, if it is newer than
     * what this address last sent (Autocrypt Level 1, simplified: the latest
     * header wins, and keys the user imported are left alone).
     *
     * @param {object} header
     * @param {string} header.addr
     * @param {Uint8Array} header.keydata
     * @param {boolean} header.preferEncrypt
     * @param {number} header.date The message's date.
     * @returns {Promise<object | null>} The row stored, or null.
     */
    async learnAutocrypt({ addr, keydata, preferEncrypt, date }) {
      const email = lower(addr)
      const known = await db.keys.where('emails').equals(email).toArray()
      // Your own address: your keys are managed in Settings.
      if (known.some((r) => r.type === 'pgp-secret')) return null
      const latest = known
        .filter((r) => r.autocrypt)
        .reduce((max, r) => Math.max(max, r.autocrypt.lastSeen), -Infinity)
      if (date <= latest) return null
      let key
      try {
        ;[key] = await readAnyKeys(keydata)
      } catch {
        return null
      }
      if (key.isPrivate()) return null
      const fingerprint = key.getFingerprint().toLowerCase()
      // Older Autocrypt keys of this address make way for the new one.
      for (const r of known)
        if (r.source === 'autocrypt' && r.fingerprint !== fingerprint) await db.keys.delete(r.id)
      return add(key, {
        source: 'autocrypt',
        extra: { emails: [email], autocrypt: { lastSeen: date, preferEncrypt } },
      })
    },
  }
}

/** A key that can still be used: not revoked, not expired, can encrypt. */
function usable(row, time) {
  return !row.revoked && row.canEncrypt && (row.expires === null || row.expires > time)
}
