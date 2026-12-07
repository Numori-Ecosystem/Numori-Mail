/**
 * The S/MIME libraries, loaded the first time they are needed.
 *
 *   PKI.js + asn1js  CMS structures (RFC 5652), certificates and their
 *                    chains, PKCS#12, and everything WebCrypto can do:
 *                    RSA and ECDSA signatures, ECDH key agreement, AES.
 *   node-forge       What WebCrypto cannot: RSA PKCS#1 v1.5 encryption (the
 *                    key transport nearly all S/MIME mail uses), the older
 *                    content ciphers (3DES, RC2, AES-192) some mail still
 *                    arrives in, and PKCS#12 files protected the old way
 *                    (as the macOS Keychain exports them). Its RSA private
 *                    key operation uses blinding.
 *
 * PKI.js is given a crypto engine (`SmimeEngine`) whose RSAES-PKCS1-v1_5
 * keys and operations are forge's, so its EnvelopedData can encrypt to RSA
 * recipients the way other mail programs expect.
 *
 * One fix to PKI.js: an ECDH recipient without a UKM must leave
 * `entityUInfo` out of the KDF's shared info (RFC 5753 §7.2), not encode it
 * empty; otherwise messages from OpenSSL-based programs cannot be read.
 */
let loading = null

const RSA_V15 = 'RSAES-PKCS1-v1_5'

function toBinary(bytes) {
  let out = ''
  const view = new Uint8Array(bytes)
  for (let i = 0; i < view.length; i += 0x8000)
    out += String.fromCharCode(...view.subarray(i, i + 0x8000))
  return out
}

function fromBinary(text) {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

async function load() {
  const [pkijs, asn1js, forgeModule] = await Promise.all([
    import('pkijs'),
    import('asn1js'),
    import('node-forge'),
  ])
  const forge = forgeModule.default ?? forgeModule

  class SmimeEngine extends pkijs.CryptoEngine {
    async importKey(format, keyData, algorithm, extractable, usages) {
      const name = typeof algorithm === 'string' ? algorithm : algorithm?.name
      if (name !== RSA_V15) return super.importKey(format, keyData, algorithm, extractable, usages)
      const der = toBinary(keyData instanceof ArrayBuffer ? keyData : (keyData.buffer ?? keyData))
      const asn1 = forge.asn1.fromDer(der)
      const key =
        format === 'spki' ? forge.pki.publicKeyFromAsn1(asn1) : forge.pki.privateKeyFromAsn1(asn1)
      return {
        type: format === 'spki' ? 'public' : 'private',
        algorithm: { name: RSA_V15 },
        forgeKey: key,
      }
    }

    async encrypt(algorithm, key, data) {
      if (key?.forgeKey && algorithm?.name === RSA_V15)
        return fromBinary(key.forgeKey.encrypt(toBinary(data), 'RSAES-PKCS1-V1_5')).buffer
      return super.encrypt(algorithm, key, data)
    }
  }

  const engine = new SmimeEngine({ name: 'numori', crypto: globalThis.crypto })
  pkijs.setEngine('numori', engine)

  const toSchema = pkijs.ECCCMSSharedInfo.prototype.toSchema
  pkijs.ECCCMSSharedInfo.prototype.toSchema = function () {
    if (this.entityUInfo && !this.entityUInfo.valueBlock?.valueHexView?.length) {
      const saved = this.entityUInfo
      this.entityUInfo = undefined
      try {
        return toSchema.call(this)
      } finally {
        this.entityUInfo = saved
      }
    }
    return toSchema.call(this)
  }

  return { pkijs, asn1js, forge, engine, toBinary, fromBinary }
}

/** @returns {Promise<{ pkijs: typeof import('pkijs'), asn1js: typeof import('asn1js'), forge: any, engine: any, toBinary: (b: ArrayBuffer | Uint8Array) => string, fromBinary: (s: string) => Uint8Array }>} */
export function loadSmime() {
  loading ??= load().catch((error) => {
    loading = null
    throw error
  })
  return loading
}
