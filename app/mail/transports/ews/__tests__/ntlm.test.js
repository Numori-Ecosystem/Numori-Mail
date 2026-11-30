import { describe, it, expect } from 'vitest'
import { md4, md5, hmacMd5 } from '../hash.js'
import {
  authenticate,
  channelBindingHash,
  fromBase64,
  negotiate,
  ntowfv2,
  parseChallenge,
  pickScheme,
  responses,
  splitUser,
  toBase64,
} from '../ntlm.js'

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
const bytes = (text) => new TextEncoder().encode(text)
const fromHex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16))

describe('hashes', () => {
  it('MD4 matches RFC 1320', () => {
    expect(hex(md4(bytes('')))).toBe('31d6cfe0d16ae931b73c59d7e0c089c0')
    expect(hex(md4(bytes('abc')))).toBe('a448017aaf21d8525fc10ae87aa6729d')
    expect(hex(md4(bytes('message digest')))).toBe('d9130a8164549fe818874806e1c7014b')
    expect(
      hex(
        md4(
          bytes('12345678901234567890123456789012345678901234567890123456789012345678901234567890'),
        ),
      ),
    ).toBe('e33b4ddc9c38f2199c3e7b164fcc0536')
  })

  it('MD5 matches RFC 1321', () => {
    expect(hex(md5(bytes('')))).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(hex(md5(bytes('abc')))).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(hex(md5(bytes('abcdefghijklmnopqrstuvwxyz')))).toBe('c3fcd3d76192e4007dfb496cca67e13b')
    expect(
      hex(
        md5(
          bytes('12345678901234567890123456789012345678901234567890123456789012345678901234567890'),
        ),
      ),
    ).toBe('57edf4a22be3c955ac49da2e2107b67a')
  })

  it('HMAC-MD5 matches RFC 2104', () => {
    expect(hex(hmacMd5(new Uint8Array(16).fill(0x0b), bytes('Hi There')))).toBe(
      '9294727a3638bb1c13f48ef8158bfc9d',
    )
    expect(hex(hmacMd5(bytes('Jefe'), bytes('what do ya want for nothing?')))).toBe(
      '750c783e6ab0b503eaa86e310a5db738',
    )
  })
})

describe('NTLMv2 (MS-NLMP 4.2.4)', () => {
  const serverChallenge = fromHex('0123456789abcdef')
  const clientChallenge = new Uint8Array(8).fill(0xaa)
  // MsvAvNbDomainName "Domain", MsvAvNbComputerName "Server", MsvAvEOL
  const targetInfo = fromHex(
    '02000c0044006f006d00610069006e0001000c005300650072007600650072000000' + '0000',
  )

  it('derives the response key', () => {
    expect(hex(ntowfv2('Password', 'User', 'Domain'))).toBe('0c868a403bfd7a93a3001ef22ef02e3f')
  })

  it('computes the NTProofStr and LMv2 response', () => {
    const { ntResponse, lmResponse } = responses({
      responseKey: ntowfv2('Password', 'User', 'Domain'),
      serverChallenge,
      clientChallenge,
      time: new Uint8Array(8),
      targetInfo,
      hasTimestamp: false,
    })
    expect(hex(ntResponse.slice(0, 16))).toBe('68cd0ab851e51c96aabc927bebef6a1c')
    expect(hex(lmResponse)).toBe('86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa')
  })

  /** A CHALLENGE message as a server sends it. */
  function challengeMessage(info = targetInfo, flags = 0xe28a8233) {
    const msg = new Uint8Array(48 + info.length)
    const view = new DataView(msg.buffer)
    msg.set(bytes('NTLMSSP\0'))
    view.setUint32(8, 2, true)
    view.setUint32(20, flags, true)
    msg.set(serverChallenge, 24)
    view.setUint16(40, info.length, true)
    view.setUint16(42, info.length, true)
    view.setUint32(44, 48, true)
    msg.set(info, 48)
    return toBase64(msg)
  }

  it('reads a challenge', () => {
    const c = parseChallenge(challengeMessage())
    expect(hex(c.serverChallenge)).toBe('0123456789abcdef')
    expect(hex(c.targetInfo)).toBe(hex(targetInfo))
    expect(() => parseChallenge(toBase64(bytes('not ntlm at all, not at all')))).toThrow()
  })

  it('builds a NEGOTIATE message', () => {
    const msg = fromBase64(negotiate())
    expect(new TextDecoder().decode(msg.slice(0, 8))).toBe('NTLMSSP\0')
    expect(new DataView(msg.buffer).getUint32(8, true)).toBe(1)
  })

  it('builds an AUTHENTICATE message the server can check', () => {
    const msg = fromBase64(
      authenticate({
        challenge: challengeMessage(),
        username: 'Domain\\User',
        password: 'Password',
        random: () => clientChallenge,
        now: () => 0,
      }),
    )
    const view = new DataView(msg.buffer)
    expect(view.getUint32(8, true)).toBe(3)
    const field = (i) => {
      const length = view.getUint16(12 + i * 8, true)
      const offset = view.getUint32(16 + i * 8, true)
      return msg.slice(offset, offset + length)
    }
    const decode16 = (b) =>
      String.fromCharCode(...new Uint16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)))
    expect(decode16(field(2))).toBe('Domain')
    expect(decode16(field(3))).toBe('User')
    // What a server recomputes from the blob it received.
    const nt = field(1)
    const blob = nt.slice(16)
    expect(hex(nt.slice(0, 16))).toBe(
      hex(hmacMd5(ntowfv2('Password', 'User', 'Domain'), serverChallenge, blob)),
    )
    // No KEY_EXCH, SIGN or SEAL.
    expect(view.getUint32(60, true) & (0x40000000 | 0x10 | 0x20)).toBe(0)
  })

  it('zeroes the LM response and reuses the server time when it sends one', () => {
    const time = fromHex('0090d336b734c301')
    const info = fromHex('070008000090d336b734c3010000' + '0000')
    const msg = fromBase64(
      authenticate({
        challenge: challengeMessage(info),
        username: 'user@example.net',
        password: 'x',
        random: () => clientChallenge,
      }),
    )
    const view = new DataView(msg.buffer)
    const lm = msg.slice(
      view.getUint32(16, true),
      view.getUint32(16, true) + view.getUint16(12, true),
    )
    expect(hex(lm)).toBe('00'.repeat(24))
    const nt = msg.slice(
      view.getUint32(24, true),
      view.getUint32(24, true) + view.getUint16(20, true),
    )
    expect(hex(nt.slice(24, 32))).toBe(hex(time))
  })

  it('binds to the TLS certificate and names the service when asked', () => {
    const endPoint = new Uint8Array(32).fill(7)
    const msg = fromBase64(
      authenticate({
        challenge: challengeMessage(),
        username: 'User',
        password: 'Password',
        host: 'mail.example.net',
        tlsServerEndPoint: endPoint,
        random: () => clientChallenge,
      }),
    )
    const text = hex(msg)
    expect(text).toContain('0a001000' + hex(channelBindingHash(endPoint)))
    expect(text).toContain(
      hex(
        new Uint8Array(
          new Uint16Array([...'HTTP/mail.example.net'].map((c) => c.charCodeAt(0))).buffer,
        ),
      ),
    )
  })

  it('hashes channel bindings as Windows does', () => {
    // gss_channel_bindings_struct: four zero words, then the length and the data.
    const data = bytes('tls-server-end-point:')
    const expected = md5(new Uint8Array([...new Uint8Array(16), data.length, 0, 0, 0, ...data]))
    expect(hex(channelBindingHash(new Uint8Array(0)))).toBe(hex(expected))
  })
})

describe('choosing a scheme', () => {
  it('prefers NTLM, then NTLM inside Negotiate, then Basic', () => {
    expect(pickScheme(['Negotiate', 'NTLM', 'Basic realm="x"'])).toEqual({
      scheme: 'NTLM',
      challenge: null,
    })
    expect(pickScheme('Negotiate')).toEqual({ scheme: 'Negotiate', challenge: null })
    expect(pickScheme('Basic realm="mail"')).toEqual({ scheme: 'Basic', challenge: null })
    expect(pickScheme('NTLM TlRMTVNTUAACAAAA')).toEqual({
      scheme: 'NTLM',
      challenge: 'TlRMTVNTUAACAAAA',
    })
    expect(pickScheme('Bearer')).toBeNull()
  })

  it('splits DOMAIN\\user and keeps a UPN whole', () => {
    expect(splitUser('CORP\\ana')).toEqual({ domain: 'CORP', user: 'ana' })
    expect(splitUser('ana@corp.example')).toEqual({ domain: '', user: 'ana@corp.example' })
  })
})
