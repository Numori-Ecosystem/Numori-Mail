import { describe, expect, it } from 'vitest'
import {
  binaryToBytes,
  bytesToBinary,
  canonicalLines,
  contentTypeOf,
  multipartParts,
  parseHeaders,
  parseStructured,
  replaceContent,
  splitEntity,
} from '../raw.js'

const CRLF = '\r\n'

describe('binary strings', () => {
  it('round-trips every byte value', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
    const text = bytesToBinary(bytes)
    expect(text.length).toBe(256)
    expect(binaryToBytes(text)).toEqual(bytes)
  })

  it('canonicalises line breaks without doubling CRLF', () => {
    expect(canonicalLines('a\nb\r\nc')).toBe('a\r\nb\r\nc')
  })
})

describe('headers', () => {
  it('splits header from body at the first blank line', () => {
    const { header, body } = splitEntity(`A: 1${CRLF}B: 2${CRLF}${CRLF}body${CRLF}${CRLF}more`)
    expect(header).toBe(`A: 1${CRLF}B: 2`)
    expect(body).toBe(`body${CRLF}${CRLF}more`)
  })

  it('accepts bare LF messages', () => {
    expect(splitEntity('A: 1\n\nbody')).toEqual({ header: 'A: 1', body: 'body' })
  })

  it('unfolds continuation lines and keeps the raw text', () => {
    const fields = parseHeaders(
      `Content-Type: multipart/signed;${CRLF}\tboundary="x"${CRLF}Subject: Hi`,
    )
    expect(fields[0]).toMatchObject({
      name: 'content-type',
      value: 'multipart/signed; boundary="x"',
    })
    expect(fields[0].raw).toBe(`Content-Type: multipart/signed;${CRLF}\tboundary="x"`)
    expect(fields[1]).toMatchObject({ name: 'subject', value: 'Hi' })
  })

  it('reads structured values with quoted and bare parameters', () => {
    expect(
      parseStructured(
        'Multipart/Signed; micalg=pgp-sha256; protocol="application/pgp-signature"; boundary="a\\"b"',
      ),
    ).toEqual({
      value: 'multipart/signed',
      params: { micalg: 'pgp-sha256', protocol: 'application/pgp-signature', boundary: 'a"b' },
    })
  })

  it('defaults to text/plain', () => {
    expect(contentTypeOf([]).value).toBe('text/plain')
  })
})

describe('multipartParts', () => {
  const body = [
    'preamble',
    '--b',
    'Content-Type: text/plain',
    '',
    'one',
    '',
    '--b  ',
    'Content-Type: text/plain',
    '',
    'two',
    '--b--',
    'epilogue',
  ].join(CRLF)

  it('returns each part exactly, without the line break before a boundary', () => {
    expect(multipartParts(body, 'b')).toEqual([
      `Content-Type: text/plain${CRLF}${CRLF}one${CRLF}`,
      `Content-Type: text/plain${CRLF}${CRLF}two`,
    ])
  })

  it('does not take a longer boundary for this one', () => {
    const tricky = ['--b', '', 'x', '--bb', '', '--b--'].join(CRLF)
    expect(multipartParts(tricky, 'b')).toEqual([`${CRLF}x${CRLF}--bb${CRLF}`])
  })

  it('escapes boundaries with regex characters', () => {
    expect(multipartParts(['--a.+b', '', 'x', '--a.+b--'].join(CRLF), 'a.+b')).toEqual([`${CRLF}x`])
  })

  it('needs the closing boundary', () => {
    expect(multipartParts(['--b', '', 'x'].join(CRLF), 'b')).toBeNull()
    expect(multipartParts('x', '')).toBeNull()
  })
})

describe('replaceContent', () => {
  it('keeps envelope fields, drops its content fields and adds the inner ones', () => {
    const message = [
      'From: a@example.org',
      'Subject: Hi',
      'Content-Type: multipart/encrypted;',
      ' boundary="x"',
      'MIME-Version: 1.0',
      '',
      'ciphertext',
    ].join(CRLF)
    const inner = ['Content-Type: text/plain', 'Subject: inner', '', 'hello'].join(CRLF)
    expect(replaceContent(message, inner)).toBe(
      [
        'From: a@example.org',
        'Subject: Hi',
        'MIME-Version: 1.0',
        'Content-Type: text/plain',
        '',
        'hello',
      ].join(CRLF),
    )
  })
})
