import { describe, it, expect } from 'vitest'
import PostalMime from 'postal-mime'
import { buildMessage, encodeHeaderText, encodeQuotedPrintable, formatDate } from '../build.js'

const decode = (bytes) => new TextDecoder().decode(bytes)
const parse = (raw) => PostalMime.parse(raw)

const from = { name: 'Alex Morgan', address: 'alex@example.org' }

describe('buildMessage', () => {
  it('builds a plain-text message that parses back to the same content', async () => {
    const { raw, messageId } = buildMessage({
      from,
      to: [{ name: 'Priya Raman', address: 'priya@example.com' }],
      subject: 'Dinner on Saturday?',
      text: 'Hi Priya,\n\nAre you free?\n',
      date: Date.UTC(2026, 10, 30, 14, 5),
    })
    const source = decode(raw)
    expect(source).toMatch(/\r\n\r\n/)
    expect(source.replace(/\r\n/g, '')).not.toMatch(/\n/)
    expect(messageId).toMatch(/^<[a-z0-9]+@example\.org>$/)
    const mail = await parse(raw)
    expect(mail.subject).toBe('Dinner on Saturday?')
    expect(mail.from).toEqual({ name: 'Alex Morgan', address: 'alex@example.org' })
    expect(mail.to[0].address).toBe('priya@example.com')
    expect(mail.text.replace(/\r\n/g, '\n')).toBe('Hi Priya,\n\nAre you free?\n')
    expect(mail.messageId).toBe(messageId)
  })

  it('encodes non-ASCII names, subjects and bodies', async () => {
    const subject =
      'Reunión — café ☕ y más cosas que decir sobre el próximo trimestre del proyecto'
    const { raw } = buildMessage({
      from: { name: 'Sofía Navarro', address: 'sofia@example.com' },
      to: [{ name: 'Ølga, "the" Ünal', address: 'olga@example.net' }],
      subject,
      text: 'Señora, ¿qué tal? 🌍',
    })
    const source = decode(raw)
    for (const line of source.split('\r\n\r\n')[0].split('\r\n')) {
      expect(line.length, line).toBeLessThanOrEqual(78)
      expect(isAscii(line), line).toBe(true)
    }
    const mail = await parse(raw)
    expect(mail.subject).toBe(subject)
    expect(mail.from.name).toBe('Sofía Navarro')
    expect(mail.to[0].name).toBe('Ølga, "the" Ünal')
    // A message must end in CRLF, so a body without a final newline gains one.
    expect(mail.text.trimEnd()).toBe('Señora, ¿qué tal? 🌍')
  })

  it('builds multipart/alternative with html', async () => {
    const { raw } = buildMessage({
      from,
      to: [from],
      subject: 'Hi',
      text: 'plain',
      html: '<p>rich</p>',
    })
    expect(decode(raw)).toMatch(/multipart\/alternative/)
    const mail = await parse(raw)
    expect(mail.text.trimEnd()).toBe('plain')
    expect(mail.html.trimEnd()).toBe('<p>rich</p>')
  })

  it('wraps attachments in multipart/mixed and round-trips their bytes', async () => {
    const bytes = new Uint8Array(5000).map((_, i) => (i * 7) % 256)
    const { raw } = buildMessage({
      from,
      to: [from],
      subject: 'Files',
      text: 'see attached',
      html: '<p>see attached</p>',
      attachments: [
        { filename: 'data.bin', content: bytes },
        { filename: 'notas año.txt', contentType: 'text/plain', content: 'hola' },
      ],
    })
    const mail = await parse(raw)
    expect(mail.attachments).toHaveLength(2)
    expect(new Uint8Array(mail.attachments[0].content)).toEqual(bytes)
    expect(mail.attachments[1].filename).toBe('notas año.txt')
    expect(mail.html.trimEnd()).toBe('<p>see attached</p>')
  })

  it('writes threading headers and keeps Bcc out unless asked', async () => {
    const draft = {
      from,
      to: [from],
      bcc: [{ address: 'secret@example.com' }],
      subject: 'Re: Plans',
      text: 'ok',
      inReplyTo: '<a@example.com>',
      references: ['<root@example.com>', '<a@example.com>'],
    }
    const sent = decode(buildMessage(draft).raw)
    expect(sent).not.toMatch(/Bcc:/i)
    expect(sent).toMatch(/In-Reply-To: <a@example\.com>/)
    const kept = await parse(buildMessage(draft, { includeBcc: true }).raw)
    expect(kept.bcc[0].address).toBe('secret@example.com')
    expect(kept.inReplyTo).toBe('<a@example.com>')
  })
})

describe('encodeQuotedPrintable', () => {
  it('soft-wraps long lines and encodes trailing whitespace and =', () => {
    const encoded = encodeQuotedPrintable(`${'x'.repeat(200)}\na = b \n`)
    for (const line of encoded.split('\r\n')) expect(line.length).toBeLessThanOrEqual(76)
    expect(encoded).toContain('a =3D b=20')
  })
})

describe('encodeHeaderText', () => {
  it('leaves ASCII alone', () => {
    expect(encodeHeaderText('Plain subject')).toBe('Plain subject')
  })
})

describe('formatDate', () => {
  it('produces an RFC 5322 date', () => {
    expect(formatDate(Date.UTC(2026, 10, 30, 14, 5))).toMatch(
      /^[A-Z][a-z]{2}, \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} [+-]\d{4}$/,
    )
  })
})

function isAscii(s) {
  return /^[\x20-\x7e]*$/.test(s)
}
