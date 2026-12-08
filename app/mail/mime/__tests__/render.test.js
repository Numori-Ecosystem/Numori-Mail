// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { buildMessage } from '../build.js'
import {
  frameDocument,
  linkify,
  linkMismatch,
  listedAttachments,
  parseForReading,
  sanitizeMail,
  textBlocks,
} from '../render.js'

const clean = (html, options = {}) => sanitizeMail(html, { window, ...options })

describe('sanitizeMail: active content', () => {
  const attacks = [
    '<script>alert(1)</script>',
    '<img src=x onerror="alert(1)">',
    '<a href="javascript:alert(1)">x</a>',
    '<a href="JaVaScRiPt:alert(1)">x</a>',
    '<a href="data:text/html,<script>alert(1)</script>">x</a>',
    '<iframe src="https://evil.example"></iframe>',
    '<object data="x"></object><embed src="x">',
    '<form action="https://evil.example"><input name=p></form>',
    '<base href="https://evil.example/">',
    '<meta http-equiv="refresh" content="0;url=https://evil.example">',
    '<link rel="stylesheet" href="https://evil.example/s.css">',
    '<svg><script>alert(1)</script></svg>',
    '<math><mtext><img src=x onerror=alert(1)></mtext></math>',
    '<div style="background:url(javascript:alert(1))">x</div>',
    '<div style="width: expression(alert(1))">x</div>',
    '<a href="#" ping="https://evil.example/track">x</a>',
    '<details open ontoggle=alert(1)>',
    '<body onload=alert(1)>',
    '<noscript><img src=x onerror=alert(1)></noscript>',
  ]
  for (const attack of attacks) {
    it(`neutralises ${attack.slice(0, 50)}`, () => {
      const { html } = clean(attack)
      expect(html).not.toMatch(
        /<script|onerror|onload|ontoggle|javascript:|<iframe|<object|<embed|<form|<input|<base|<meta|<link|expression\(|ping=|data:text/i,
      )
    })
  }

  it('keeps ordinary formatting, tables and safe links', () => {
    const { html } = clean(
      '<table bgcolor="#fff" cellpadding="4"><tr><td align="center"><b>Hi</b> <a href="https://example.com/a" target="_blank">link</a></td></tr></table>',
    )
    expect(html).toContain('<b>Hi</b>')
    expect(html).toContain('bgcolor="#fff"')
    expect(html).toContain('href="https://example.com/a"')
    expect(html).not.toContain('target=')
    expect(html).toContain('rel="noopener noreferrer"')
  })
})

describe('sanitizeMail: remote content', () => {
  it('blocks remote images and tracking pixels, and counts them', () => {
    const { html, blockedRemote } = clean(
      '<img src="https://tracker.example/p.gif" width=1 height=1><img src="http://x.example/a.png"><img src="//x.example/b.png">',
    )
    expect(html).not.toMatch(/tracker\.example|x\.example/)
    expect(blockedRemote).toBe(3)
  })

  it('blocks remote CSS: url() in styles, @import, srcset and background', () => {
    const { html, blockedRemote } = clean(`
      <style>@import url(https://evil.example/a.css); .a { background: url("https://evil.example/b.png") }</style>
      <div style="background-image: url(https://evil.example/c.png)">x</div>
      <img srcset="https://evil.example/d.png 2x">
      <table><tr><td background="https://evil.example/e.png">x</td></tr></table>`)
    expect(html).not.toContain('evil.example')
    expect(blockedRemote).toBe(5)
    expect(html).toContain('<td>x</td>')
  })

  it('keeps https images once allowed, without a referrer, and still never http', () => {
    const { html, blockedRemote } = clean(
      '<img src="https://cdn.example/a.png"><img src="http://cdn.example/b.png">',
      {
        allowRemote: true,
      },
    )
    expect(html).toContain('src="https://cdn.example/a.png"')
    expect(html).toContain('referrerpolicy="no-referrer"')
    expect(html).not.toContain('http://cdn.example/b.png')
    expect(blockedRemote).toBe(1)
  })

  it('keeps data images and resolves cid: references', () => {
    const { html } = clean(
      '<img src="data:image/png;base64,iVBORw0KGgo="><img src="cid:logo@x"><img src="cid:missing@x">',
      {
        resolveCid: (cid) => (cid === 'logo@x' ? 'blob:app/123' : null),
      },
    )
    expect(html).toContain('data:image/png;base64')
    expect(html).toContain('src="blob:app/123"')
    expect((html.match(/<img/g) ?? []).length).toBe(3)
  })
})

describe('frameDocument', () => {
  it('forbids scripts and connections, and only allows https images when asked', () => {
    const blocked = frameDocument('<p>x</p>')
    expect(blocked).toContain("default-src 'none'")
    expect(blocked).toContain('img-src data: blob:;')
    expect(blocked).not.toContain('script-src')
    expect(frameDocument('<p>x</p>', { allowRemote: true })).toContain('img-src data: blob: https:')
  })

  it('never scrolls vertically, since the frame grows to fit', () => {
    expect(frameDocument('<p>x</p>')).toMatch(/html \{[^}]*overflow-y: hidden;/)
  })
})

describe('plain text', () => {
  it('linkifies URLs and addresses without swallowing punctuation', () => {
    expect(linkify('See https://example.com/a?b=1. Or mail priya@example.com, thanks')).toEqual([
      { text: 'See ' },
      { text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
      { text: '. Or mail ' },
      { text: 'priya@example.com', href: 'mailto:priya@example.com' },
      { text: ', thanks' },
    ])
    expect(linkify('www.example.org')).toEqual([
      { text: 'www.example.org', href: 'https://www.example.org' },
    ])
  })

  it('separates quoted text, with its attribution line', () => {
    const blocks = textBlocks(
      'Sounds good.\n\nOn Mon, 30 Nov 2026, Priya wrote:\n> Are you free?\n> Let me know\n',
    )
    expect(blocks.map((b) => b.quoted)).toEqual([false, true])
    expect(blocks[1].lines.map((l) => l.map((s) => s.text).join(''))).toEqual([
      'On Mon, 30 Nov 2026, Priya wrote:',
      'Are you free?',
      'Let me know',
    ])
  })
})

describe('linkMismatch', () => {
  it('flags text naming a different site', () => {
    expect(linkMismatch('https://evil.example/login', 'paypal.com')).toEqual({
      shown: 'paypal.com',
      actual: 'evil.example',
    })
    expect(linkMismatch('https://evil.example/', 'https://www.mybank.co.uk/login')).toEqual({
      shown: 'mybank.co.uk',
      actual: 'evil.example',
    })
  })
  it('accepts matching hosts, subdomains and ordinary link text', () => {
    expect(linkMismatch('https://www.example.com/a', 'example.com')).toBeNull()
    expect(linkMismatch('https://mail.example.com/a', 'example.com')).toBeNull()
    expect(linkMismatch('https://evil.example/', 'Click here')).toBeNull()
    expect(linkMismatch('mailto:a@example.com', 'paypal.com')).toBeNull()
  })
})

describe('parseForReading', () => {
  it('returns attachment bytes and hides inline images the HTML uses', async () => {
    const png = new Uint8Array([137, 80, 78, 71])
    const { raw } = buildMessage({
      from: { address: 'a@example.com' },
      to: [{ address: 'b@example.com' }],
      subject: 'x',
      text: 'x',
      html: '<p><img src="cid:logo@example.com"></p>',
      attachments: [
        {
          filename: 'logo.png',
          contentType: 'image/png',
          content: png,
          inline: true,
          cid: 'logo@example.com',
        },
        {
          filename: 'report.pdf',
          contentType: 'application/pdf',
          content: new Uint8Array([37, 80, 68, 70]),
        },
      ],
    })
    const parsed = await parseForReading(raw)
    expect(parsed.attachments).toHaveLength(2)
    expect(parsed.attachments[0].content).toEqual(png)
    expect(listedAttachments(parsed.attachments, parsed.html).map((a) => a.filename)).toEqual([
      'report.pdf',
    ])
  })
})
