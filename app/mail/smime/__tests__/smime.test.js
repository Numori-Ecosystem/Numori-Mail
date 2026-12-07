import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import PostalMime from 'postal-mime'
import { createDb } from '~/db.js'
import { assembleMessage, buildMessageParts } from '~/mail/mime/build.js'
import { createCertStore, SMIME_ERROR_CODES } from '../store.js'
import { builtInRoots, parseCertificate, verifyCertificate } from '../certs.js'
import { chainFor, openSmime, protectSmime, smimeKind } from '../mime.js'
import { envelopeFromRaw } from '~/mail/mime/envelope.js'

const dir = join(import.meta.dirname, 'fixtures')
const file = (name) => new Uint8Array(readFileSync(join(dir, name)))
const text = (name) => readFileSync(join(dir, name), 'utf8')
const der = (name) =>
  Uint8Array.from(atob(text(name).replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0))
let n = 0

/** A store with the test root trusted, and optionally some identities. */
async function storeWith({ identities = [], trustRoot = true } = {}) {
  const store = createCertStore(createDb(`test-smime-${++n}`))
  if (trustRoot) await store.importCertificates(text('root.pem'), { asAuthority: true })
  const rows = {}
  for (const who of identities) {
    ;[rows[who]] = await store.importPkcs12(file(`${who}.p12`), `${who}-p12`)
  }
  return { store, rows }
}

const opensslAvailable = (() => {
  try {
    execFileSync('openssl', ['version'])
    return true
  } catch {
    return false
  }
})()

const draft = (extra = {}) => ({
  from: { name: 'Alice', address: 'alice@example.org' },
  to: [{ name: 'Bob', address: 'bob@example.org' }],
  subject: 'Plans',
  text: 'Meet at noon.',
  html: '<p>Meet at <b>noon</b>.</p>',
  attachments: [{ filename: 'map.txt', contentType: 'text/plain', content: 'north' }],
  ...extra,
})

describe('certificates', () => {
  it('imports a PKCS#12 identity, keeping the key sealed with its password', async () => {
    const { store, rows } = await storeWith({ identities: ['alice'] })
    expect(rows.alice).toMatchObject({
      type: 'smime-identity',
      emails: ['alice@example.org'],
      subject: 'Alice Example',
      issuer: 'Numori Test Intermediate',
      algorithm: 'RSA 2048',
      canSign: true,
      canEncrypt: true,
      forEmail: true,
      isCa: false,
    })
    expect(rows.alice.key).toMatchObject({ kdf: 'PBKDF2-SHA-256', iterations: 600000 })
    expect(JSON.stringify(rows.alice)).not.toContain(text('alice.key').split('\n')[1].slice(0, 20))
    // The intermediate came with it.
    const types = (await store.list()).map((r) => `${r.type}:${r.subject}`)
    expect(types).toContain('smime-intermediate:Numori Test Intermediate')
    // Imported means unlocked; locking and unlocking need the password.
    expect(store.isUnlocked(rows.alice.fingerprint)).toBe(true)
    store.lock()
    await expect(store.unlock(rows.alice.id, 'wrong')).rejects.toMatchObject({
      code: 'BAD_PASSWORD',
    })
    await store.unlock(rows.alice.id, 'alice-p12')
    expect(store.privateKeyOf(rows.alice)).toBeInstanceOf(Uint8Array)
  })

  it('reads EC identities and files protected the old way (3DES, RC2)', async () => {
    const { rows } = await storeWith({ identities: ['bob'] })
    expect(rows.bob).toMatchObject({
      algorithm: 'EC P-256',
      canEncrypt: true,
      emails: ['bob@example.org'],
    })
    const store = createCertStore(createDb(`test-smime-${++n}`))
    const [legacy] = await store.importPkcs12(file('alice-legacy.p12'), 'alice-p12')
    expect(legacy.subject).toBe('Alice Example')
  })

  it('refuses a wrong password and files that are not PKCS#12', async () => {
    const store = createCertStore(createDb(`test-smime-${++n}`))
    await expect(store.importPkcs12(file('alice.p12'), 'nope')).rejects.toMatchObject({
      code: SMIME_ERROR_CODES.BAD_PASSWORD,
    })
    await expect(store.importPkcs12(file('alice-legacy.p12'), 'nope')).rejects.toMatchObject({
      code: 'BAD_PASSWORD',
    })
    await expect(store.importPkcs12(file('alice.p12'), '')).rejects.toMatchObject({
      code: 'NEEDS_PASSWORD',
    })
    await expect(store.importPkcs12(new TextEncoder().encode('hello'), 'x')).rejects.toMatchObject({
      code: 'INVALID_FILE',
    })
    await expect(store.importCertificates('not a certificate')).rejects.toMatchObject({
      code: 'INVALID_FILE',
    })
  })

  it('trusts a certificate only through a chain to a trusted root, for email, in its dates', async () => {
    const alice = await parseCertificate(der('alice.pem'))
    const inter = await parseCertificate(der('inter.pem'))
    const root = await parseCertificate(der('root.pem'))
    expect(
      await verifyCertificate(alice, { intermediates: [inter], userRoots: [root] }),
    ).toMatchObject({ trusted: true, root: 'Numori Test Root' })
    expect(await verifyCertificate(alice, { intermediates: [inter] })).toMatchObject({
      trusted: false,
      reason: 'untrusted',
    })
    expect(await verifyCertificate(alice, { userRoots: [root] })).toMatchObject({
      trusted: false,
      reason: 'untrusted',
    })
    const carol = await parseCertificate(der('carol.pem'))
    expect(
      await verifyCertificate(carol, { intermediates: [inter], userRoots: [root] }),
    ).toMatchObject({ reason: 'notForEmail' })
    const dave = await parseCertificate(der('self.pem'))
    expect(await verifyCertificate(dave, {})).toMatchObject({ reason: 'selfSigned' })
    const later = new Date(Date.now() + 200 * 365 * 86400000)
    expect(
      await verifyCertificate(alice, { intermediates: [inter], userRoots: [root], date: later }),
    ).toMatchObject({ reason: 'expired' })
  })

  it('has Mozilla’s email roots', async () => {
    const roots = await builtInRoots()
    expect(roots.length).toBeGreaterThan(40)
    expect(roots.every((r) => /^[0-9a-f]{64}$/.test(r.sha256))).toBe(true)
  })

  it('finds a certificate to encrypt to only when it is trusted', async () => {
    const { store } = await storeWith({ trustRoot: false })
    await store.importCertificates(`${text('bob.pem')}\n${text('inter.pem')}`)
    expect(await store.certificateFor('bob@example.org')).toBeNull()
    await store.importCertificates(text('root.pem'), { asAuthority: true })
    expect((await store.certificateFor('BOB@example.org')).subject).toBe('Bob Example')
    expect(await store.certificateFor('carol@example.org')).toBeNull()
  })

  it('exports a certificate as PEM', async () => {
    const { store, rows } = await storeWith({ identities: ['alice'] })
    const pem = await store.exportCertificate(rows.alice.id)
    expect(pem).toMatch(
      /^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n$/,
    )
    expect((await parseCertificate(der('alice.pem'))).serialNumber.valueBlock.valueHexView).toEqual(
      (
        await parseCertificate(
          Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0)),
        )
      ).serialNumber.valueBlock.valueHexView,
    )
  })
})

describe('reading what OpenSSL made', () => {
  it('recognises the kinds', () => {
    expect(smimeKind(file('ossl-signed-alice.eml'))).toBe('signed')
    expect(smimeKind(file('ossl-opaque-alice.eml'))).toBe('opaque')
    expect(smimeKind(file('ossl-enc-alice.eml'))).toBe('enveloped')
    expect(smimeKind(new TextEncoder().encode('Content-Type: text/plain\r\n\r\nhi'))).toBeNull()
  })

  it.each([
    ['ossl-signed-alice.eml', 'alice@example.org'],
    ['ossl-signed-bob.eml', 'bob@example.org'],
    ['ossl-opaque-alice.eml', 'alice@example.org'],
  ])('verifies %s, and keeps the signer’s certificate', async (name, from) => {
    const { store } = await storeWith()
    const opened = await openSmime(file(name), store, { from, learn: true, date: 1000 })
    expect(opened).toMatchObject({ technology: 'smime', encrypted: false, problem: null })
    expect(opened.signature).toMatchObject({
      status: 'good',
      matchesSender: true,
      issuer: 'Numori Test Intermediate',
    })
    const mail = await PostalMime.parse(opened.raw)
    expect(mail.text.trim()).toBe('Signed by OpenSSL.')
    expect(mail.attachments).toHaveLength(0)
    expect((await store.certificateFor(from))?.source).toBe('message')
  })

  it('says untrusted when the chain leads nowhere trusted, and bad when changed', async () => {
    const { store } = await storeWith({ trustRoot: false })
    const opened = await openSmime(file('ossl-signed-alice.eml'), store, {
      from: 'alice@example.org',
    })
    expect(opened.signature).toMatchObject({ status: 'untrusted', trust: 'untrusted' })
    const changed = new TextEncoder().encode(
      text('ossl-signed-alice.eml').replace('Signed by OpenSSL.', 'Signed by someone.'),
    )
    expect((await openSmime(changed, store, { from: 'alice@example.org' })).signature.status).toBe(
      'bad',
    )
    expect(
      (await openSmime(file('ossl-signed-alice.eml'), store, { from: 'mallory@example.org' }))
        .signature.matchesSender,
    ).toBe(false)
  })

  it.each([
    ['ossl-enc-alice.eml', 'alice'],
    ['ossl-enc-alice-3des.eml', 'alice'],
    ['ossl-enc-bob.eml', 'bob'],
  ])('decrypts %s', async (name, who) => {
    const { store } = await storeWith({ identities: [who] })
    const opened = await openSmime(file(name), store)
    expect(opened).toMatchObject({ encrypted: true, problem: null, signature: null })
    expect((await PostalMime.parse(opened.raw)).text.trim()).toBe('Signed by OpenSSL.')
  })

  it('decrypts and verifies signed-then-encrypted', async () => {
    const { store } = await storeWith({ identities: ['alice'] })
    const opened = await openSmime(file('ossl-signed-enc.eml'), store, { from: 'bob@example.org' })
    expect(opened).toMatchObject({ encrypted: true, problem: null })
    expect(opened.signature).toMatchObject({ status: 'good', matchesSender: true })
  })

  it('needs your key unlocked, or says it is not for you', async () => {
    const { store, rows } = await storeWith({ identities: ['alice', 'bob'] })
    store.lock()
    const locked = await openSmime(file('ossl-enc-alice.eml'), store)
    expect(locked).toMatchObject({ problem: 'locked', raw: null })
    expect(locked.lockedKeys.map((r) => r.id)).toEqual([rows.alice.id])
    const other = await storeWith({ identities: ['bob'] })
    expect((await openSmime(file('ossl-enc-alice.eml'), other.store)).problem).toBe('noKey')
  })

  it('cannot be told a damaged RSA key apart from a damaged message', async () => {
    const { store } = await storeWith({ identities: ['alice'] })
    const source = text('ossl-enc-alice.eml')
    const [head, body] = source.split(/\r\n\r\n/)
    const bytes = Uint8Array.from(atob(body.replace(/\s/g, '')), (c) => c.charCodeAt(0))
    // Flip a byte inside the RSA-encrypted key (near the start of the recipient info).
    bytes[200] ^= 0xff
    const damaged = new TextEncoder().encode(
      `${head}\r\n\r\n${btoa(String.fromCharCode(...bytes))}\r\n`,
    )
    expect((await openSmime(damaged, store)).problem).toBe('failed')
  })
})

describe('sending', () => {
  async function sent(options, extra) {
    const { headers, content } = buildMessageParts(draft(extra))
    return assembleMessage(headers, await protectSmime(content, options))
  }

  it('signs with the chain, and reads back as good', async () => {
    const { store, rows } = await storeWith({ identities: ['alice'] })
    const cert = await store.certOf(rows.alice)
    const raw = await sent({
      signer: {
        cert,
        privateKey: store.privateKeyOf(rows.alice),
        chain: await chainFor(cert, store),
      },
    })
    expect(new TextDecoder().decode(raw)).toMatch(
      /multipart\/signed; protocol="application\/pkcs7-signature"; micalg=sha-256;/,
    )
    const reader = await storeWith()
    const opened = await openSmime(raw, reader.store, { from: 'alice@example.org' })
    expect(opened.signature).toMatchObject({ status: 'good', matchesSender: true })
    expect((await PostalMime.parse(opened.raw)).attachments.map((a) => a.filename)).toEqual([
      'map.txt',
    ])
  })

  it('signs with an EC key', async () => {
    const { store, rows } = await storeWith({ identities: ['bob'] })
    const cert = await store.certOf(rows.bob)
    const raw = await sent(
      {
        signer: {
          cert,
          privateKey: store.privateKeyOf(rows.bob),
          chain: await chainFor(cert, store),
        },
      },
      { from: { address: 'bob@example.org' } },
    )
    const opened = await openSmime(raw, (await storeWith()).store, { from: 'bob@example.org' })
    expect(opened.signature.status).toBe('good')
  })

  it('encrypts to RSA and EC recipients alike, signed inside', async () => {
    const { store, rows } = await storeWith({ identities: ['alice', 'bob'] })
    const alice = await store.certOf(rows.alice)
    const bob = await store.certOf(rows.bob)
    const raw = await sent({
      signer: { cert: alice, privateKey: store.privateKeyOf(rows.alice) },
      recipients: [bob, alice],
    })
    const source = new TextDecoder().decode(raw)
    expect(source).toContain('application/pkcs7-mime; smime-type=enveloped-data')
    expect(source).not.toContain('noon')
    for (const who of ['alice', 'bob']) {
      const reader = await storeWith({ identities: [who] })
      const opened = await openSmime(raw, reader.store, { from: 'alice@example.org' })
      expect(opened).toMatchObject({ encrypted: true, problem: null })
      expect(opened.signature.status).toBe('good')
      expect((await PostalMime.parse(opened.raw)).html).toContain('<b>noon</b>')
    }
  })

  it.skipIf(!opensslAvailable)('makes messages OpenSSL verifies and decrypts', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'numori-smime-'))
    const { store, rows } = await storeWith({ identities: ['alice', 'bob'] })
    const alice = await store.certOf(rows.alice)
    const bob = await store.certOf(rows.bob)
    const signer = {
      cert: alice,
      privateKey: store.privateKeyOf(rows.alice),
      chain: await chainFor(alice, store),
    }
    writeFileSync(join(tmp, 'signed.eml'), await sent({ signer }))
    execFileSync(
      'openssl',
      [
        'cms',
        '-verify',
        '-in',
        join(tmp, 'signed.eml'),
        '-CAfile',
        join(dir, 'root.pem'),
        '-purpose',
        'smimesign',
        '-out',
        join(tmp, 'out.txt'),
      ],
      { stdio: 'pipe' },
    )
    expect(readFileSync(join(tmp, 'out.txt'), 'utf8')).toContain('Meet at noon.')
    writeFileSync(join(tmp, 'enc.eml'), await sent({ recipients: [bob, alice] }))
    for (const who of ['alice', 'bob']) {
      const out = execFileSync('openssl', [
        'cms',
        '-decrypt',
        '-in',
        join(tmp, 'enc.eml'),
        '-recip',
        join(dir, `${who}.pem`),
        '-inkey',
        join(dir, `${who}.key`),
      ]).toString()
      expect(out).toContain('multipart/mixed')
    }
  })
})

describe('the message list', () => {
  it('shows no paperclip for an S/MIME signature or encrypted message', async () => {
    const clip = async (name) => (await envelopeFromRaw(file(name), { uid: 1 })).hasAttachments
    for (const name of [
      'ossl-signed-alice.eml',
      'ossl-opaque-alice.eml',
      'ossl-enc-alice.eml',
      'ossl-signed-enc.eml',
    ])
      expect(await clip(name)).toBe(false)
  })
})
