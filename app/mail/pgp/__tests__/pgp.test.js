import 'fake-indexeddb/auto'
import { beforeAll, describe, expect, it } from 'vitest'
import * as openpgp from 'openpgp'
import PostalMime from 'postal-mime'
import { createDb } from '~/db.js'
import { assembleMessage, buildMessageParts } from '~/mail/mime/build.js'
import { createKeyring, emailOfUserId, PGP_ERROR_CODES } from '../keyring.js'
import { openMessage, pgpKind, protectContent } from '../mime.js'
import { autocryptFrom, autocryptHeader, parseAutocrypt } from '../autocrypt.js'
import { lookupUrls, zbase32 } from '../wkd.js'
import { lookupKey } from '../lookup.js'
import { parseHeaders, splitEntity, bytesToBinary } from '~/mail/mime/raw.js'
import { envelopeFromRaw } from '~/mail/mime/envelope.js'

const decoder = new TextDecoder()
let n = 0

/** Keys made once: generation is quick, but there are many tests. */
const people = {}
beforeAll(async () => {
  for (const [name, email] of [
    ['Alex', 'alex@example.org'],
    ['Sam', 'sam@example.org'],
    ['Robin', 'robin@example.org'],
  ]) {
    const { privateKey, publicKey } = await openpgp.generateKey({
      type: 'ecc',
      curve: 'curve25519Legacy',
      userIDs: [{ name, email }],
      passphrase: `${name}-pass`,
    })
    people[name] = { email, privateKey, publicKey, passphrase: `${name}-pass` }
  }
})

/** A keyring holding one person's secret key and others' public keys. */
async function keyringOf(owner, others = []) {
  const db = createDb(`test-pgp-${++n}`)
  const keyring = createKeyring(db)
  const [own] = await keyring.import(people[owner].privateKey)
  for (const other of others) await keyring.import(people[other].publicKey)
  return { db, keyring, own }
}

const draft = (extra = {}) => ({
  from: { name: 'Alex', address: 'alex@example.org' },
  to: [{ name: 'Sam', address: 'sam@example.org' }],
  subject: 'Plans',
  text: 'Meet at noon.\nFrom the station.',
  html: '<p>Meet at <b>noon</b>.</p>',
  attachments: [{ filename: 'map.txt', contentType: 'text/plain', content: 'north' }],
  ...extra,
})

async function unlockedKey(name) {
  return openpgp.decryptKey({
    privateKey: await openpgp.readPrivateKey({ armoredKey: people[name].privateKey }),
    passphrase: people[name].passphrase,
  })
}
const publicKey = (name) => openpgp.readKey({ armoredKey: people[name].publicKey })

/** A protected message, as sent. */
async function protectedMessage(options, extra) {
  const { headers, content } = buildMessageParts(draft(extra))
  return assembleMessage(headers, await protectContent(content, options))
}

describe('keyring', () => {
  it('makes a passphrase-protected Curve25519 key for an address', async () => {
    const db = createDb(`test-pgp-${++n}`)
    const keyring = createKeyring(db)
    const row = await keyring.generate({
      name: 'Alex',
      email: 'alex@example.org',
      passphrase: 'correct horse',
    })
    expect(row).toMatchObject({
      type: 'pgp-secret',
      emails: ['alex@example.org'],
      source: 'generated',
      canEncrypt: true,
      expires: null,
    })
    expect(row.algorithm).toMatch(/eddsa/i)
    expect(row.armored).toContain('BEGIN PGP PRIVATE KEY BLOCK')
    const stored = await openpgp.readPrivateKey({ armoredKey: row.armored })
    expect(stored.isDecrypted()).toBe(false)
    await expect(keyring.generate({ email: 'a@b.c', passphrase: '' })).rejects.toMatchObject({
      code: PGP_ERROR_CODES.NEEDS_PASSPHRASE,
    })
  })

  it('unlocks with the passphrase only, and locks again', async () => {
    const { keyring, own } = await keyringOf('Alex')
    await expect(keyring.unlock(own.id, 'wrong')).rejects.toMatchObject({ code: 'BAD_PASSPHRASE' })
    expect(keyring.isUnlocked(own.fingerprint)).toBe(false)
    await keyring.unlock(own.id, people.Alex.passphrase)
    expect(keyring.unlockedKey(own).isDecrypted()).toBe(true)
    keyring.lock()
    expect(keyring.unlockedKey(own)).toBeNull()
  })

  it('asks for a passphrase before importing an unprotected secret key', async () => {
    const db = createDb(`test-pgp-${++n}`)
    const keyring = createKeyring(db)
    const { privateKey } = await openpgp.generateKey({
      userIDs: [{ email: 'bare@example.org' }],
      format: 'armored',
    })
    await expect(keyring.import(privateKey)).rejects.toMatchObject({ code: 'NEEDS_PASSPHRASE' })
    const [row] = await keyring.import(privateKey, { passphrase: 'now protected' })
    expect((await openpgp.readPrivateKey({ armoredKey: row.armored })).isDecrypted()).toBe(false)
    await keyring.unlock(row.id, 'now protected')
  })

  it('imports several keys from one text and rejects what is not a key', async () => {
    const db = createDb(`test-pgp-${++n}`)
    const keyring = createKeyring(db)
    const rows = await keyring.import(`${people.Sam.publicKey}\n\n${people.Robin.publicKey}`)
    expect(rows.map((r) => r.emails[0]).sort()).toEqual(['robin@example.org', 'sam@example.org'])
    expect(rows.every((r) => r.type === 'pgp-public' && r.source === 'imported')).toBe(true)
    await expect(keyring.import('hello')).rejects.toMatchObject({ code: 'INVALID_KEY' })
  })

  it('keeps one row per key: a secret key takes over its public one', async () => {
    const db = createDb(`test-pgp-${++n}`)
    const keyring = createKeyring(db)
    await keyring.import(people.Alex.publicKey)
    await keyring.import(people.Alex.privateKey)
    const rows = await keyring.list()
    expect(rows).toHaveLength(1)
    expect(rows[0].type).toBe('pgp-secret')
    // And a public import later does not turn it back.
    await keyring.import(people.Alex.publicKey)
    expect((await keyring.list())[0].type).toBe('pgp-secret')
  })

  it('finds keys by address, preferring your own and imported keys', async () => {
    const { keyring } = await keyringOf('Alex', ['Sam'])
    expect((await keyring.publicKeyFor('SAM@example.org')).emails).toContain('sam@example.org')
    expect((await keyring.publicKeyFor('alex@example.org')).type).toBe('pgp-secret')
    expect(await keyring.publicKeyFor('nobody@example.org')).toBeNull()
    expect(await keyring.secretKeysFor('alex@example.org')).toHaveLength(1)
    expect(await keyring.secretKeysFor('sam@example.org')).toHaveLength(0)
  })

  it('exports the public key, and the secret key still protected', async () => {
    const { keyring, own } = await keyringOf('Alex')
    const pub = await keyring.exportPublic(own.id)
    expect(pub).toContain('BEGIN PGP PUBLIC KEY BLOCK')
    expect((await openpgp.readKey({ armoredKey: pub })).isPrivate()).toBe(false)
    const secret = await keyring.exportSecret(own.id)
    expect((await openpgp.readPrivateKey({ armoredKey: secret })).isDecrypted()).toBe(false)
  })

  it('reads addresses out of user IDs', () => {
    expect(emailOfUserId('Alex Doe <Alex@Example.org>')).toBe('alex@example.org')
    expect(emailOfUserId('alex@example.org')).toBe('alex@example.org')
    expect(emailOfUserId('No address')).toBeNull()
  })
})

describe('PGP/MIME signed', () => {
  it('builds RFC 3156 multipart/signed that verifies after a round trip', async () => {
    const raw = await protectedMessage({ signingKey: await unlockedKey('Alex') })
    const source = decoder.decode(raw)
    expect(source).toMatch(
      /Content-Type: multipart\/signed; micalg=pgp-sha\d+; protocol="application\/pgp-signature";\r\n boundary="/,
    )
    expect(source).toContain('-----BEGIN PGP SIGNATURE-----')
    expect(source.split('\r\n').every((line) => line.length <= 998)).toBe(true)
    expect(pgpKind(raw)).toBe('signed')

    const { keyring } = await keyringOf('Sam', ['Alex'])
    const opened = await openMessage(raw, keyring, { from: 'alex@example.org' })
    expect(opened).toMatchObject({ kind: 'signed', encrypted: false, problem: null })
    expect(opened.signature).toMatchObject({
      status: 'good',
      signer: 'Alex <alex@example.org>',
      matchesSender: true,
    })

    // What is shown is the signed content, without the signature attachment.
    const mail = await PostalMime.parse(opened.raw)
    expect(mail.subject).toBe('Plans')
    expect(mail.text).toContain('From the station.')
    expect(mail.attachments.map((a) => a.filename)).toEqual(['map.txt'])
  })

  it('protects a line starting "From " so mail stores cannot change it', async () => {
    const raw = await protectedMessage(
      { signingKey: await unlockedKey('Alex') },
      { html: undefined, attachments: [], text: 'From here on' },
    )
    expect(decoder.decode(raw)).toContain('=46rom here on')
  })

  it('reports a changed message as bad', async () => {
    const raw = await protectedMessage({ signingKey: await unlockedKey('Alex') })
    const changed = new TextEncoder().encode(decoder.decode(raw).replace('noon', 'nine'))
    const { keyring } = await keyringOf('Sam', ['Alex'])
    const opened = await openMessage(changed, keyring, { from: 'alex@example.org' })
    expect(opened.signature.status).toBe('bad')
  })

  it('reports a signature by a key it does not have as unknown', async () => {
    const raw = await protectedMessage({ signingKey: await unlockedKey('Alex') })
    const { keyring } = await keyringOf('Sam')
    const opened = await openMessage(raw, keyring, { from: 'alex@example.org' })
    expect(opened.signature).toMatchObject({ status: 'unknown', fingerprint: null })
    expect(opened.signature.keyId).toMatch(/^[0-9a-f]{16}$/)
    expect(opened.raw).not.toBeNull()
  })

  it('says when the signer is not the sender', async () => {
    const raw = await protectedMessage({ signingKey: await unlockedKey('Robin') })
    const { keyring } = await keyringOf('Sam', ['Robin'])
    const opened = await openMessage(raw, keyring, { from: 'alex@example.org' })
    expect(opened.signature).toMatchObject({ status: 'good', matchesSender: false })
  })

  it('verifies messages that arrive with bare LF line breaks', async () => {
    const raw = await protectedMessage({ signingKey: await unlockedKey('Alex') })
    const lf = new TextEncoder().encode(decoder.decode(raw).replace(/\r\n/g, '\n'))
    const { keyring } = await keyringOf('Sam', ['Alex'])
    expect((await openMessage(lf, keyring, { from: 'alex@example.org' })).signature.status).toBe(
      'good',
    )
  })
})

describe('PGP/MIME encrypted', () => {
  const everyone = async () => [await publicKey('Sam'), await publicKey('Alex')]

  it('builds multipart/encrypted that the recipient (and the sender) can read', async () => {
    const raw = await protectedMessage({ encryptionKeys: await everyone() })
    const source = decoder.decode(raw)
    expect(source).toContain('protocol="application/pgp-encrypted"')
    expect(source).toContain('Version: 1')
    expect(source).toContain('-----BEGIN PGP MESSAGE-----')
    expect(source).not.toContain('noon')
    expect(source).toContain('Subject: Plans')
    expect(pgpKind(raw)).toBe('encrypted')

    for (const reader of ['Sam', 'Alex']) {
      const { keyring, own } = await keyringOf(reader, reader === 'Sam' ? ['Alex'] : [])
      await keyring.unlock(own.id, people[reader].passphrase)
      const opened = await openMessage(raw, keyring, { from: 'alex@example.org' })
      expect(opened).toMatchObject({ encrypted: true, problem: null, signature: null })
      const mail = await PostalMime.parse(opened.raw)
      expect(mail.subject).toBe('Plans')
      expect(mail.html).toContain('<b>noon</b>')
      expect(mail.attachments.map((a) => a.filename)).toEqual(['map.txt'])
    }
  })

  it('signs inside the encryption when asked', async () => {
    const raw = await protectedMessage({
      encryptionKeys: await everyone(),
      signingKey: await unlockedKey('Alex'),
    })
    const { keyring, own } = await keyringOf('Sam', ['Alex'])
    await keyring.unlock(own.id, people.Sam.passphrase)
    const opened = await openMessage(raw, keyring, { from: 'alex@example.org' })
    expect(opened.encrypted).toBe(true)
    expect(opened.signature).toMatchObject({ status: 'good', matchesSender: true })
  })

  it('reads sign-then-encrypt (a multipart/signed inside)', async () => {
    const { headers, content } = buildMessageParts(draft())
    const signed = await protectContent(content, { signingKey: await unlockedKey('Alex') })
    const raw = assembleMessage(
      headers,
      await protectContent(signed, { encryptionKeys: await everyone() }),
    )
    const { keyring, own } = await keyringOf('Sam', ['Alex'])
    await keyring.unlock(own.id, people.Sam.passphrase)
    const opened = await openMessage(raw, keyring, { from: 'alex@example.org' })
    expect(opened.signature.status).toBe('good')
    const mail = await PostalMime.parse(opened.raw)
    expect(mail.attachments.map((a) => a.filename)).toEqual(['map.txt'])
  })

  it('needs your key unlocked, and says which', async () => {
    const raw = await protectedMessage({ encryptionKeys: await everyone() })
    const { keyring, own } = await keyringOf('Sam')
    const opened = await openMessage(raw, keyring)
    expect(opened).toMatchObject({ problem: 'locked', raw: null })
    expect(opened.lockedKeys.map((r) => r.id)).toEqual([own.id])
  })

  it('says when it was not encrypted to any key here', async () => {
    const raw = await protectedMessage({ encryptionKeys: await everyone() })
    const { keyring, own } = await keyringOf('Robin')
    await keyring.unlock(own.id, people.Robin.passphrase)
    expect((await openMessage(raw, keyring)).problem).toBe('noKey')
  })

  it('hides recipients (Bcc) and still decrypts', async () => {
    const raw = await protectedMessage({ encryptionKeys: await everyone(), hideRecipients: true })
    const armored = decoder
      .decode(raw)
      .match(/-----BEGIN PGP MESSAGE-----[\s\S]*?-----END PGP MESSAGE-----/)[0]
    const message = await openpgp.readMessage({ armoredMessage: armored })
    expect(message.getEncryptionKeyIDs().every((id) => id.isWildcard())).toBe(true)
    const { keyring, own } = await keyringOf('Sam')
    await keyring.unlock(own.id, people.Sam.passphrase)
    expect((await openMessage(raw, keyring)).problem).toBeNull()
    const robin = await keyringOf('Robin')
    await robin.keyring.unlock(robin.own.id, people.Robin.passphrase)
    expect((await openMessage(raw, robin.keyring)).problem).toBe('noKey')
  })

  it('refuses content that is not 7-bit', async () => {
    await expect(
      protectContent('Content-Type: text/plain\r\n\r\nnaïve', {
        signingKey: await unlockedKey('Alex'),
      }),
    ).rejects.toThrow()
  })
})

describe('inline OpenPGP', () => {
  const plainMessage = (body) =>
    new TextEncoder().encode(
      [
        'From: Alex <alex@example.org>',
        'Subject: Old style',
        'Content-Type: text/plain; charset=utf-8',
        '',
        body,
      ].join('\r\n'),
    )

  it('decrypts an armored message in a text/plain body', async () => {
    const armored = await openpgp.encrypt({
      message: await openpgp.createMessage({ text: 'Secret café' }),
      encryptionKeys: await publicKey('Sam'),
    })
    const raw = plainMessage(`Hi,\r\n\r\n${armored}`)
    expect(pgpKind(raw)).toBe('inline')
    const { keyring, own } = await keyringOf('Sam')
    await keyring.unlock(own.id, people.Sam.passphrase)
    const opened = await openMessage(raw, keyring)
    expect(opened.encrypted).toBe(true)
    const mail = await PostalMime.parse(opened.raw)
    expect(mail.text).toContain('Hi,')
    expect(mail.text).toContain('Secret café')
    expect(mail.text).not.toContain('BEGIN PGP')
  })

  it('verifies a clear-signed text', async () => {
    const signed = await openpgp.sign({
      message: await openpgp.createCleartextMessage({ text: 'I agree.' }),
      signingKeys: await unlockedKey('Alex'),
    })
    const raw = plainMessage(signed)
    const { keyring } = await keyringOf('Sam', ['Alex'])
    const opened = await openMessage(raw, keyring, { from: 'alex@example.org' })
    expect(opened.signature).toMatchObject({ status: 'good', matchesSender: true })
    expect((await PostalMime.parse(opened.raw)).text.trim()).toBe('I agree.')
  })

  it('leaves ordinary messages alone, without loading anything', async () => {
    const { keyring } = await keyringOf('Sam')
    expect(await openMessage(plainMessage('Hello'), keyring)).toBeNull()
    expect(pgpKind(new Uint8Array())).toBeNull()
  })
})

describe('Autocrypt', () => {
  it('writes a header others can read back', async () => {
    const key = (await publicKey('Alex')).write()
    const value = autocryptHeader('alex@example.org', key)
    expect(value.split('\r\n').every((l) => l.length <= 78)).toBe(true)
    const parsed = parseAutocrypt(parseHeaders(`Autocrypt: ${value}`)[0].value)
    expect(parsed).toEqual({ addr: 'alex@example.org', preferEncrypt: true, keydata: key })
  })

  it('rejects headers with unknown critical attributes or no key', () => {
    expect(parseAutocrypt('addr=a@b.c; keydata=AAAA')).toMatchObject({ addr: 'a@b.c' })
    expect(parseAutocrypt('addr=a@b.c; _extra=1; keydata=AAAA')).not.toBeNull()
    expect(parseAutocrypt('addr=a@b.c; type=2; keydata=AAAA')).toBeNull()
    expect(parseAutocrypt('addr=a@b.c')).toBeNull()
    expect(parseAutocrypt('keydata=AAAA')).toBeNull()
  })

  it('takes only the header for the From address, and only one', () => {
    const fields = [
      { name: 'autocrypt', value: 'addr=other@b.c; keydata=AAAA' },
      { name: 'autocrypt', value: 'addr=a@b.c; keydata=AAAA' },
    ]
    expect(autocryptFrom(fields, 'A@b.c').addr).toBe('a@b.c')
    expect(autocryptFrom([...fields, fields[1]], 'a@b.c')).toBeNull()
  })

  it('learns the newest key per sender and leaves imported keys and your own alone', async () => {
    const { keyring } = await keyringOf('Alex')
    const sam = (await publicKey('Sam')).write()
    const robin = (await publicKey('Robin')).write()
    const first = await keyring.learnAutocrypt({
      addr: 'sam@example.org',
      keydata: sam,
      preferEncrypt: true,
      date: 1000,
    })
    expect(first).toMatchObject({
      source: 'autocrypt',
      autocrypt: { lastSeen: 1000, preferEncrypt: true },
    })
    // An older message does not bring an older key back.
    expect(
      await keyring.learnAutocrypt({ addr: 'sam@example.org', keydata: robin, date: 500 }),
    ).toBeNull()
    // A newer one replaces it, filed under the sender's address.
    const second = await keyring.learnAutocrypt({
      addr: 'sam@example.org',
      keydata: robin,
      preferEncrypt: false,
      date: 2000,
    })
    expect(second.emails).toContain('sam@example.org')
    expect((await keyring.publicKeyFor('sam@example.org')).fingerprint).toBe(second.fingerprint)
    expect((await keyring.list()).filter((r) => r.source === 'autocrypt')).toHaveLength(1)
    // Your own address is never learnt.
    expect(
      await keyring.learnAutocrypt({ addr: 'alex@example.org', keydata: sam, date: 3000 }),
    ).toBeNull()
    // A key you imported keeps its source.
    await keyring.import(people.Sam.publicKey)
    const again = await keyring.learnAutocrypt({
      addr: 'sam@example.org',
      keydata: sam,
      date: 4000,
    })
    expect(again.source).toBe('imported')
  })
})

describe('key lookup', () => {
  it('hashes local parts as WKD does', async () => {
    // The example from draft-koch-openpgp-webkey-service.
    const urls = await lookupUrls('Joe.Doe@Example.ORG')
    expect(urls[0].url).toBe(
      'https://openpgpkey.example.org/.well-known/openpgpkey/example.org/hu/iy9q119eutrkn8s1mk4r39qejnbu3n5q?l=Joe.Doe',
    )
    expect(urls[1].url).toBe(
      'https://example.org/.well-known/openpgpkey/hu/iy9q119eutrkn8s1mk4r39qejnbu3n5q?l=Joe.Doe',
    )
    expect(urls).toHaveLength(2)
    expect((await lookupUrls('a@example.org', { keyserver: true }))[2]).toEqual({
      url: 'https://keys.openpgp.org/vks/v1/by-email/a%40example.org',
      source: 'keyserver',
    })
    expect(await lookupUrls('a@localhost')).toEqual([])
    expect(await lookupUrls('a@exa mple.org')).toEqual([])
    expect(zbase32(new Uint8Array([0xf0, 0xbf, 0xc7]))).toBe('6n9hq')
  })

  it('keeps a found key only when it is for that address', async () => {
    const db = createDb(`test-pgp-${++n}`)
    const keyring = createKeyring(db)
    const bytes = (await publicKey('Sam')).write()
    const base64 = btoa(String.fromCharCode(...bytes))
    const bridge = { lookupKey: async () => ({ ok: true, value: { source: 'wkd', data: base64 } }) }
    expect(await lookupKey('robin@example.org', { bridge, keyring })).toBeNull()
    const row = await lookupKey('Sam@Example.org', { bridge, keyring })
    expect(row).toMatchObject({ source: 'wkd', emails: ['sam@example.org'] })
    const none = { lookupKey: async () => ({ ok: true, value: null }) }
    expect(await lookupKey('x@example.org', { bridge: none, keyring })).toBeNull()
  })
})

describe('message parts', () => {
  it('keeps the header and content apart until assembled', () => {
    const { headers, content } = buildMessageParts(
      draft({ headers: { Autocrypt: 'addr=a@b.c; keydata=\r\n AAAA' } }),
    )
    expect(headers.at(-1)).toBe('MIME-Version: 1.0')
    expect(headers.some((h) => h.startsWith('Autocrypt: addr=a@b.c'))).toBe(true)
    expect(content).toMatch(/^Content-Type: multipart\/mixed; boundary=/)
    const raw = bytesToBinary(assembleMessage(headers, content))
    expect(splitEntity(raw).header).toContain('MIME-Version: 1.0\r\nContent-Type: multipart/mixed')
  })
})

describe('the message list', () => {
  const paperclip = async (raw) => (await envelopeFromRaw(raw, { uid: 1 })).hasAttachments

  it('shows no paperclip for an encrypted message or a signature', async () => {
    const encryptionKeys = [await publicKey('Sam')]
    expect(await paperclip(await protectedMessage({ encryptionKeys }))).toBe(false)
    const signingKey = await unlockedKey('Alex')
    expect(await paperclip(await protectedMessage({ signingKey }, { attachments: [] }))).toBe(false)
    expect(await paperclip(await protectedMessage({ signingKey }))).toBe(true)
  })
})
