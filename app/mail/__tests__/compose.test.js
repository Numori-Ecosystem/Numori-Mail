// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import PostalMime from 'postal-mime'
import {
  attribution,
  checkDraft,
  draftToMessage,
  envelopeRecipients,
  forwardHeader,
  htmlToText,
  isEmptyHtml,
  isValidAddress,
  makeQuote,
  parseAddressInput,
  parseMailto,
  pickIdentity,
  prefixedSubject,
  quoteText,
  replyRecipients,
  replyReferences,
  textToHtml,
  uniqueAddresses,
} from '../compose.js'
import { buildMessage } from '../mime/build.js'

const toText = (html) => htmlToText(html, { DOMParser })
const ana = { name: 'Ana Silva', address: 'ana@example.com' }
const ben = { name: 'Ben', address: 'ben@example.com' }
const me = { name: 'Alex', address: 'alex@example.org' }
const alias = { name: 'Alex (work)', address: 'alex@work.example' }
const own = new Set([me.address, alias.address])

describe('addresses', () => {
  it('parses the forms people type and paste', () => {
    expect(parseAddressInput('ana@example.com')).toEqual({ name: '', address: 'ana@example.com' })
    expect(parseAddressInput('Ana Silva <Ana@Example.com>')).toEqual(ana)
    expect(parseAddressInput('"Silva, Ana" <ana@example.com>')).toEqual({
      name: 'Silva, Ana',
      address: 'ana@example.com',
    })
    expect(parseAddressInput('<ana@example.com>')).toEqual({ name: '', address: 'ana@example.com' })
    expect(parseAddressInput('mailto:ana@example.com')).toEqual({
      name: '',
      address: 'ana@example.com',
    })
    expect(parseAddressInput('   ')).toBeNull()
  })

  it('keeps invalid text as an address so it can be shown and fixed', () => {
    expect(parseAddressInput('ana at example')).toEqual({ name: '', address: 'ana at example' })
    expect(isValidAddress('ana at example')).toBe(false)
  })

  it('validates loosely', () => {
    for (const ok of ['a@b.co', 'first.last+tag@sub.example.org', 'üser@exämple.de'])
      expect(isValidAddress(ok)).toBe(true)
    for (const bad of ['', 'a@b', '@b.co', 'a@@b.co', 'a b@c.co', 'a@b.c'])
      expect(isValidAddress(bad)).toBe(false)
  })

  it('removes duplicates and excluded addresses', () => {
    expect(
      uniqueAddresses([ana, { name: '', address: 'ANA@example.com' }, me], [me.address]),
    ).toEqual([ana])
  })
})

describe('subjects', () => {
  it('adds one prefix, whatever was there', () => {
    expect(prefixedSubject('Lunch', 'reply')).toBe('Re: Lunch')
    expect(prefixedSubject('Re: RE: AW: Lunch', 'reply')).toBe('Re: Lunch')
    expect(prefixedSubject('Fwd: Re: Lunch', 'forward')).toBe('Fwd: Lunch')
    expect(prefixedSubject('Re[2]: Lunch', 'reply')).toBe('Re: Lunch')
    expect(prefixedSubject('', 'reply')).toBe('Re: ')
  })

  it('leaves words that merely start like a prefix', () => {
    expect(prefixedSubject('Review: Q3', 'reply')).toBe('Re: Review: Q3')
    expect(prefixedSubject('Fwding plans', 'forward')).toBe('Fwd: Fwding plans')
  })
})

describe('replies', () => {
  const message = {
    from: ana,
    to: [me, ben],
    cc: [{ name: '', address: 'cara@example.com' }],
    replyTo: [],
  }

  it('reply goes to the sender', () => {
    expect(replyRecipients(message, { mode: 'reply', own })).toEqual({ to: [ana], cc: [] })
  })

  it('reply goes to Reply-To when there is one', () => {
    const list = { ...message, replyTo: [{ name: 'List', address: 'list@example.com' }] }
    expect(replyRecipients(list, { mode: 'reply', own }).to).toEqual([
      { name: 'List', address: 'list@example.com' },
    ])
  })

  it('reply all adds everyone else, without me', () => {
    const { to, cc } = replyRecipients(message, { mode: 'replyAll', own })
    expect(to).toEqual([ana])
    expect(cc.map((a) => a.address)).toEqual(['ben@example.com', 'cara@example.com'])
  })

  it('replying to my own sent message goes to its recipients', () => {
    const sent = { from: me, to: [ana], cc: [ben], replyTo: [] }
    expect(replyRecipients(sent, { mode: 'reply', own })).toEqual({ to: [ana], cc: [] })
    expect(replyRecipients(sent, { mode: 'replyAll', own })).toEqual({ to: [ana], cc: [ben] })
  })

  it('answers from the identity the message was sent to', () => {
    const account = {
      identities: [
        { id: '1', email: me.address },
        { id: '2', email: alias.address },
      ],
    }
    expect(pickIdentity(account, { to: [alias], cc: [] }).id).toBe('2')
    expect(pickIdentity(account, { to: [ana], cc: [] }).id).toBe('1')
  })

  it('keeps the thread root when references grow long', () => {
    const refs = Array.from({ length: 30 }, (_, i) => `<r${i}@x>`)
    const out = replyReferences({ references: refs, messageId: '<last@x>' }, 20)
    expect(out).toHaveLength(20)
    expect(out[0]).toBe('<r0@x>')
    expect(out.at(-1)).toBe('<last@x>')
  })

  it('writes the attribution line', () => {
    const line = attribution(
      { from: ana, date: Date.UTC(2026, 2, 3, 14, 5) },
      { wrote: ({ date, name }) => `On ${date}, ${name} wrote:`, locale: 'en-GB' },
    )
    expect(line).toMatch(/^On 3 March 2026 at \d\d:05, Ana Silva <ana@example.com> wrote:$/)
  })
})

describe('quotes', () => {
  it('quotes plain text with >', () => {
    expect(quoteText('Hi\n\n> earlier\nBye\n')).toBe('> Hi\n> \n>> earlier\n> Bye')
  })

  it('a reply quote has the attribution and the original in a blockquote', () => {
    const q = makeQuote('reply', {
      header: ['On …, Ana wrote:'],
      text: 'Hello',
      html: '<p>Hello</p>',
    })
    expect(q.html).toContain('<blockquote type="cite"')
    expect(q.html).toContain('<p>Hello</p>')
    expect(q.text).toBe('On …, Ana wrote:\n> Hello')
  })

  it('a forward carries the header and the original', () => {
    const header = forwardHeader(
      { from: ana, to: [me], cc: [], subject: 'Plans', date: Date.UTC(2026, 0, 2, 10) },
      {
        heading: 'Forwarded message',
        from: 'From',
        date: 'Date',
        subject: 'Subject',
        to: 'To',
        cc: 'Cc',
      },
    )
    expect(header[0]).toBe('---------- Forwarded message ----------')
    expect(header).toContain('Subject: Plans')
    const q = makeQuote('forward', { header, text: 'Hello', html: null })
    expect(q.html).toContain('<p>Hello</p>')
    expect(q.text).toContain('From: Ana Silva <ana@example.com>')
  })

  it('escapes the header in HTML', () => {
    const q = makeQuote('reply', { header: ['<b>x</b>'], text: '', html: '' })
    expect(q.html).toContain('&lt;b&gt;x&lt;/b&gt;')
  })
})

describe('htmlToText', () => {
  it('turns paragraphs, breaks and lists into text', () => {
    expect(
      toText(
        '<p>One</p><p>Two<br>lines</p><ul><li>a</li><li>b</li></ul><ol><li>x</li><li>y</li></ol>',
      ),
    ).toBe('One\n\nTwo\nlines\n\n- a\n- b\n\n1. x\n2. y')
  })

  it('quotes blockquotes and writes out links', () => {
    expect(
      toText(
        '<p>See <a href="https://example.com/x">this</a></p><blockquote><p>old</p></blockquote>',
      ),
    ).toBe('See this (https://example.com/x)\n\n> old')
    expect(toText('<a href="https://example.com">https://example.com</a>')).toBe(
      'https://example.com',
    )
  })

  it('ignores styles and scripts and keeps preformatted text', () => {
    expect(toText('<style>p{}</style><pre>a  b\nc</pre>')).toBe('a  b\nc')
  })

  it('knows when the editor is empty', () => {
    expect(isEmptyHtml('<p></p>')).toBe(true)
    expect(isEmptyHtml('<p><br></p>')).toBe(true)
    expect(isEmptyHtml('<p>x</p>')).toBe(false)
  })

  it('textToHtml escapes and keeps lines', () => {
    expect(textToHtml('a <b>\nc\n\nd')).toBe('<p>a &lt;b&gt;<br>c</p><p>d</p>')
  })
})

describe('mailto', () => {
  it('reads recipients, subject and body', () => {
    const f = parseMailto(
      'mailto:ana@example.com,ben@example.com?cc=cara@example.com&subject=Hello%20there&body=Line%201%0ALine%202',
    )
    expect(f.to.map((a) => a.address)).toEqual(['ana@example.com', 'ben@example.com'])
    expect(f.cc.map((a) => a.address)).toEqual(['cara@example.com'])
    expect(f.subject).toBe('Hello there')
    expect(f.body).toBe('Line 1\nLine 2')
  })

  it('keeps a literal + and ignores headers a page must not set', () => {
    const f = parseMailto('mailto:a+tag@example.com?from=evil@example.com&in-reply-to=%3Cx%3E')
    expect(f.to[0].address).toBe('a+tag@example.com')
    expect(Object.keys(f)).toEqual(['to', 'cc', 'bcc', 'subject', 'body'])
  })

  it('rejects anything that is not mailto', () => {
    expect(parseMailto('https://example.com')).toBeNull()
  })
})

describe('checking and building', () => {
  const identity = { name: 'Alex', email: me.address }

  it('needs a recipient and valid addresses', () => {
    expect(checkDraft({ identity, to: [] }).errors).toEqual(['noRecipients'])
    const bad = checkDraft({ identity, to: [{ name: '', address: 'nope' }], subject: 'x' })
    expect(bad.errors).toEqual(['invalidRecipients'])
    expect(bad.invalid).toEqual(['nope'])
  })

  it('warns about a missing subject and a forgotten attachment', () => {
    const { errors, warnings } = checkDraft(
      { identity, to: [ana], subject: '', text: 'I have attached the file', attachments: [] },
      { attachmentWords: ['attached'] },
    )
    expect(errors).toEqual([])
    expect(warnings).toEqual(['noSubject', 'mentionsAttachment'])
  })

  it('builds a message with both parts, the quote and threading headers', async () => {
    const input = draftToMessage(
      {
        identity,
        to: [ana],
        cc: [],
        bcc: [ben],
        subject: 'Re: Plans',
        html: '<p>Sounds <strong>good</strong></p>',
        quote: makeQuote('reply', {
          header: ['Ana wrote:'],
          text: 'Shall we?',
          html: '<p>Shall we?</p>',
        }),
        inReplyTo: '<orig@example.com>',
        references: ['<orig@example.com>'],
        attachments: [
          { filename: 'a.txt', contentType: 'text/plain', content: new TextEncoder().encode('hi') },
        ],
      },
      { DOMParser },
    )
    const { raw } = buildMessage(input)
    const mail = await PostalMime.parse(raw)
    expect(mail.from.address).toBe(me.address)
    expect(mail.inReplyTo).toBe('<orig@example.com>')
    expect(mail.text).toBe('Sounds good\n\nAna wrote:\n> Shall we?')
    expect(mail.html).toContain('<strong>good</strong>')
    expect(mail.html).toContain('<blockquote')
    expect(mail.attachments.map((a) => a.filename)).toEqual(['a.txt'])
    // Bcc never appears in a sent message's header.
    expect(new TextDecoder().decode(raw)).not.toMatch(/^Bcc:/m)
  })

  it('the SMTP envelope includes Bcc, once each', () => {
    expect(
      envelopeRecipients({
        to: [ana],
        cc: [ana, ben],
        bcc: [{ name: '', address: 'z@example.com' }],
      }),
    ).toEqual(['ana@example.com', 'ben@example.com', 'z@example.com'])
  })
})
