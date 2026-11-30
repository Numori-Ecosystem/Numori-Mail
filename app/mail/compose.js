/**
 * Composing messages: what a reply, a reply-all or a forward starts with, and
 * how a finished draft becomes a message.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE QUOTE STAYS OUT OF THE EDITOR
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The editor holds only what the user writes. The message being replied to or
 * forwarded is kept beside it, sanitised but otherwise untouched, and joined
 * on when the message is built. A rich-text editor would flatten a
 * newsletter's tables and styles into paragraphs; this way the recipient sees
 * the original as it was, and the user's own text cannot be tangled up in it.
 *
 * Everything here is plain functions over `{ name, address }` objects and
 * strings, with no Vue and no database, so it is all unit-tested.
 * ═══════════════════════════════════════════════════════════════════════════
 */

/** Simple, permissive address check: something@something.tld, no spaces. */
const ADDRESS_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/

/**
 * Whether an address looks deliverable. Deliberately loose: the server has
 * the last word, and rejecting a real address is worse than letting a typo
 * through to a clear bounce.
 *
 * @param {string} address
 */
export const isValidAddress = (address) => ADDRESS_RE.test(String(address ?? '').trim())

/**
 * Turn typed or pasted text into an address.
 *
 * Accepts `ana@example.com`, `Ana Silva <ana@example.com>`,
 * `"Silva, Ana" <ana@example.com>` and `<ana@example.com>`. Anything else is
 * kept as the address so it shows as an invalid chip the user can fix.
 *
 * @param {string} text
 * @returns {{ name: string, address: string } | null}
 */
export function parseAddressInput(text) {
  const value = String(text ?? '')
    .trim()
    .replace(/^mailto:/i, '')
  if (!value) return null
  const angle = value.match(/^(.*?)<([^<>]+)>\s*$/)
  if (angle) {
    const name = angle[1]
      .trim()
      .replace(/^"(.*)"$/, '$1')
      .replace(/\\(.)/g, '$1')
      .trim()
    return { name, address: angle[2].trim().toLowerCase() }
  }
  return { name: '', address: value.toLowerCase() }
}

/** Lower-cased address, for comparisons. */
const key = (entry) => String(entry?.address ?? '').toLowerCase()

/**
 * Remove duplicates (by address, first wins) and the excluded addresses.
 *
 * @param {Array<{ name?: string, address: string }>} list
 * @param {Iterable<string>} [exclude] Lower-case addresses to leave out.
 */
export function uniqueAddresses(list, exclude = []) {
  const seen = new Set([...exclude].map((a) => a.toLowerCase()))
  const out = []
  for (const entry of list ?? []) {
    const k = key(entry)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push({ name: entry.name ?? '', address: k })
  }
  return out
}

// ── Subjects ─────────────────────────────────────────────────────────────

/**
 * Reply and forward prefixes used by common clients in several languages.
 * Stripped before one prefix is added, so a long exchange reads
 * "Re: Lunch", not "Re: RE: Re: AW: Lunch".
 */
const PREFIX_RE = /^\s*((re|aw|sv|vs|antw|ref|r|rif|tr|wg|fw|fwd|enc|rv|doorst)(\[\d+\])?\s*:\s*)+/i

/**
 * @param {string} subject
 * @param {'reply' | 'forward'} kind
 */
export function prefixedSubject(subject, kind) {
  const bare = String(subject ?? '')
    .replace(PREFIX_RE, '')
    .trim()
  return `${kind === 'forward' ? 'Fwd' : 'Re'}: ${bare}`
}

// ── Identities ───────────────────────────────────────────────────────────

/**
 * Every address that is "me" for an account: its main address and each
 * identity's.
 *
 * @param {object} account
 * @returns {Set<string>}
 */
export function ownAddresses(account) {
  const out = new Set()
  if (account?.email) out.add(account.email.toLowerCase())
  for (const identity of account?.identities ?? []) {
    if (identity.email) out.add(identity.email.toLowerCase())
  }
  return out
}

/**
 * The identity to reply from: the one the message was sent to, so a message
 * to your work alias is answered from that alias. Falls back to the first.
 *
 * @param {object} account
 * @param {object} [message]
 */
export function pickIdentity(account, message) {
  const identities = account?.identities ?? []
  if (!message) return identities[0] ?? null
  const recipients = new Set([...(message.to ?? []), ...(message.cc ?? [])].map(key))
  return identities.find((i) => recipients.has(i.email?.toLowerCase())) ?? identities[0] ?? null
}

// ── Replies and forwards ─────────────────────────────────────────────────

/**
 * Recipients for a reply.
 *
 * Reply goes to Reply-To when the sender set one, otherwise to the sender.
 * Reply all adds everyone else on To and Cc. Your own addresses are left out,
 * except that replying to a message you sent yourself (from Sent) goes to its
 * original recipients, which is what people mean by it.
 *
 * @param {object} message A cached message row.
 * @param {object} options
 * @param {'reply' | 'replyAll'} options.mode
 * @param {Set<string>} options.own Your addresses (lower case).
 * @returns {{ to: object[], cc: object[] }}
 */
export function replyRecipients(message, { mode, own }) {
  const fromMe = own.has(key(message.from))
  let to
  if (fromMe) to = message.to ?? []
  else if (message.replyTo?.length) to = message.replyTo
  else to = message.from ? [message.from] : []

  to = uniqueAddresses(to, fromMe ? [] : own)
  if (mode !== 'replyAll') return { to, cc: [] }

  const already = new Set(to.map(key))
  const others = fromMe ? (message.cc ?? []) : [...(message.to ?? []), ...(message.cc ?? [])]
  const cc = uniqueAddresses(others, [...own, ...already])
  return { to, cc }
}

/**
 * `References` for a reply: the original's references plus its own
 * Message-ID, trimmed from the front (keeping the first, the thread root) so
 * a long thread cannot make the header unbounded.
 *
 * @param {object} message
 * @param {number} [max]
 */
export function replyReferences(message, max = 20) {
  const list = [...(message.references ?? [])]
  if (message.messageId && !list.includes(message.messageId)) list.push(message.messageId)
  if (list.length <= max) return list
  return [list[0], ...list.slice(list.length - (max - 1))]
}

/**
 * The line above a quoted reply, "On 3 March 2026 at 14:05, Ana wrote:".
 *
 * @param {object} message
 * @param {object} labels
 * @param {(values: { date: string, name: string }) => string} labels.wrote
 * @param {string} [labels.locale]
 */
export function attribution(message, { wrote, locale = 'en-GB' }) {
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeStyle: 'short' }).format(
    new Date(message.date),
  )
  const from = message.from
  const name = from?.name ? `${from.name} <${from.address}>` : (from?.address ?? '')
  return wrote({ date, name })
}

/** Escape text for HTML. */
export const escapeHtml = (text) =>
  String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

/** Plain text as HTML paragraphs, keeping line breaks. */
export function textToHtml(text) {
  const blocks = String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
  return blocks
    .filter((b) => b.length)
    .map((b) => `<p>${escapeHtml(b).replace(/\n/g, '<br>')}</p>`)
    .join('')
}

/** Prefix every line with "> ", as plain-text replies quote. */
export const quoteText = (text) =>
  String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\n+$/, '')
    .split('\n')
    .map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`))
    .join('\n')

/**
 * The block a forward starts with, as text lines.
 *
 * @param {object} message
 * @param {object} labels
 * @param {string} labels.heading "Forwarded message"
 * @param {string} labels.from
 * @param {string} labels.date
 * @param {string} labels.subject
 * @param {string} labels.to
 * @param {string} labels.cc
 * @param {string} [labels.locale]
 */
export function forwardHeader(message, labels) {
  const fmt = (list) =>
    (list ?? []).map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(', ')
  const date = new Intl.DateTimeFormat(labels.locale ?? 'en-GB', {
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(new Date(message.date))
  const lines = [
    `---------- ${labels.heading} ----------`,
    `${labels.from}: ${fmt([message.from].filter(Boolean))}`,
    `${labels.date}: ${date}`,
    `${labels.subject}: ${message.subject ?? ''}`,
    `${labels.to}: ${fmt(message.to)}`,
  ]
  if (message.cc?.length) lines.push(`${labels.cc}: ${fmt(message.cc)}`)
  return lines
}

/**
 * The quoted part of a reply or forward, in both forms.
 *
 * @param {'reply' | 'forward'} kind
 * @param {object} options
 * @param {string[]} options.header Lines above the original (attribution, or
 *   the forward header).
 * @param {string} options.text The original's plain text.
 * @param {string | null} options.html The original's HTML, already sanitised.
 * @returns {{ kind: string, header: string[], text: string, html: string }}
 */
export function makeQuote(kind, { header, text, html }) {
  const headerHtml = header.map(escapeHtml).join('<br>')
  const original = html ?? textToHtml(text)
  const quoteHtml =
    kind === 'forward'
      ? `<div class="numori-forward"><p>${headerHtml}</p>${original}</div>`
      : `<p>${headerHtml}</p><blockquote type="cite" style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">${original}</blockquote>`
  const quoteTextPart =
    kind === 'forward'
      ? `${header.join('\n')}\n\n${text ?? ''}`
      : `${header.join('\n')}\n${quoteText(text)}`
  return { kind, header, text: quoteTextPart, html: quoteHtml }
}

// ── HTML to plain text ───────────────────────────────────────────────────

const BLOCK = new Set([
  'P',
  'DIV',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'TABLE',
  'TR',
  'UL',
  'OL',
  'PRE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'HR',
])

/**
 * The plain-text alternative of an HTML body: paragraphs separated by blank
 * lines, list items with "- " or "1. ", quotes with "> ", and links written
 * as "text (url)" when the text is not the url itself.
 *
 * @param {string} html
 * @param {object} options
 * @param {typeof DOMParser} options.DOMParser
 * @returns {string}
 */
export function htmlToText(html, { DOMParser }) {
  const doc = new DOMParser().parseFromString(`<body>${html ?? ''}</body>`, 'text/html')
  const out = []
  let line = ''
  const flush = () => {
    out.push(line)
    line = ''
  }
  const blank = () => {
    if (line) flush()
    if (out.length && out[out.length - 1] !== '') out.push('')
  }

  function walk(node, ctx) {
    if (node.nodeType === 3) {
      const text = ctx.pre ? node.textContent : node.textContent.replace(/\s+/g, ' ')
      if (!ctx.pre && !line && text === ' ') return
      if (ctx.pre) {
        const parts = text.split('\n')
        parts.forEach((part, i) => {
          if (i > 0) flush()
          line += part
        })
      } else line += line ? text : text.replace(/^ /, '')
      return
    }
    if (node.nodeType !== 1) return
    const tag = node.tagName
    if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'HEAD' || tag === 'TITLE') return
    if (tag === 'BR') {
      flush()
      return
    }
    if (tag === 'HR') {
      blank()
      out.push('---')
      out.push('')
      return
    }
    if (tag === 'IMG') {
      const alt = node.getAttribute('alt')
      if (alt) line += `[${alt}]`
      return
    }
    if (tag === 'BLOCKQUOTE') {
      blank()
      const inner = htmlToText(node.innerHTML, { DOMParser })
      for (const l of inner.split('\n')) out.push(l ? `> ${l}` : '>')
      out.push('')
      return
    }
    if (tag === 'LI') {
      if (line) flush()
      const marker = ctx.list?.type === 'OL' ? `${++ctx.list.n}. ` : '- '
      line += marker
      for (const child of node.childNodes) walk(child, { ...ctx, list: null })
      flush()
      return
    }
    if (tag === 'UL' || tag === 'OL') {
      blank()
      const list = { type: tag, n: 0 }
      for (const child of node.childNodes) walk(child, { ...ctx, list })
      blank()
      return
    }
    if (tag === 'TD' || tag === 'TH') {
      if (line && !line.endsWith(' ')) line += ' '
      for (const child of node.childNodes) walk(child, ctx)
      return
    }
    const block = BLOCK.has(tag)
    if (block) blank()
    for (const child of node.childNodes) walk(child, { ...ctx, pre: ctx.pre || tag === 'PRE' })
    if (tag === 'A') {
      const href = node.getAttribute('href') ?? ''
      const text = node.textContent.trim()
      const shown = href.replace(/^mailto:/i, '')
      if (href && text && shown !== text && !/^(javascript|data):/i.test(href))
        line += ` (${shown})`
    }
    if (block) blank()
  }

  for (const child of doc.body.childNodes) walk(child, { pre: false, list: null })
  if (line) flush()
  return out
    .map((l) => l.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Whether editor HTML has any content worth sending (not just empty paragraphs). */
export function isEmptyHtml(html) {
  return !String(html ?? '')
    .replace(/<(p|br|div)[^>]*>|<\/(p|div)>/gi, '')
    .replace(/&nbsp;/g, ' ')
    .trim()
}

// ── mailto: ──────────────────────────────────────────────────────────────

/**
 * Parse a mailto: URL (RFC 6068) into compose fields. Only the fields that
 * make sense to prefill are read; headers such as `From` or `In-Reply-To` in
 * a link are ignored, since a web page must not be able to set them.
 *
 * @param {string} url
 * @returns {{ to: object[], cc: object[], bcc: object[], subject: string, body: string } | null}
 */
export function parseMailto(url) {
  const match = String(url ?? '').match(/^mailto:([^?#]*)(?:\?([^#]*))?/i)
  if (!match) return null
  const decode = (s) => {
    try {
      return decodeURIComponent(s.replace(/\+/g, '%2B'))
    } catch {
      return s
    }
  }
  const list = (s) => decode(s).split(',').map(parseAddressInput).filter(Boolean)
  const fields = { to: list(match[1]), cc: [], bcc: [], subject: '', body: '' }
  for (const pair of (match[2] ?? '').split('&')) {
    if (!pair) continue
    const [rawName, rawValue = ''] = pair.split('=')
    const name = decode(rawName).toLowerCase()
    if (name === 'to') fields.to.push(...list(rawValue))
    else if (name === 'cc') fields.cc.push(...list(rawValue))
    else if (name === 'bcc') fields.bcc.push(...list(rawValue))
    else if (name === 'subject') fields.subject = decode(rawValue).slice(0, 998)
    else if (name === 'body') fields.body = decode(rawValue).slice(0, 100_000)
  }
  fields.to = uniqueAddresses(fields.to)
  fields.cc = uniqueAddresses(fields.cc)
  fields.bcc = uniqueAddresses(fields.bcc)
  return fields
}

// ── Checking and building ────────────────────────────────────────────────

/**
 * What stops a draft from being sent, and what deserves a second look.
 *
 * @param {object} draft
 * @returns {{ errors: string[], warnings: string[], invalid: string[] }}
 *   errors: 'noRecipients', 'invalidRecipients', 'noSender'.
 *   warnings: 'noSubject', 'mentionsAttachment' (the text says "attached" but
 *   nothing is).
 */
export function checkDraft(draft, { attachmentWords = [] } = {}) {
  const all = [...(draft.to ?? []), ...(draft.cc ?? []), ...(draft.bcc ?? [])]
  const invalid = all.filter((a) => !isValidAddress(a.address)).map((a) => a.address)
  const errors = []
  const warnings = []
  if (!draft.identity?.email) errors.push('noSender')
  if (all.length === 0) errors.push('noRecipients')
  if (invalid.length) errors.push('invalidRecipients')
  if (!String(draft.subject ?? '').trim()) warnings.push('noSubject')
  if (!draft.attachments?.length && attachmentWords.length) {
    const words = attachmentWords.map((w) => w.toLowerCase())
    const text = String(draft.text ?? '').toLowerCase()
    if (words.some((w) => text.includes(w))) warnings.push('mentionsAttachment')
  }
  return { errors, warnings, invalid }
}

/**
 * The signature as HTML, separated from the text by the conventional "-- "
 * line in the plain-text version.
 *
 * @param {string} signature Plain text.
 */
export const signatureHtml = (signature) =>
  signature?.trim()
    ? `<div class="numori-signature">${textToHtml(`-- \n${signature.trim()}`)}</div>`
    : ''

/**
 * Turn a draft into the input of `buildMessage`.
 *
 * @param {object} draft
 * @param {{ name: string, email: string }} draft.identity
 * @param {object[]} [draft.to]
 * @param {object[]} [draft.cc]
 * @param {object[]} [draft.bcc]
 * @param {string} [draft.subject]
 * @param {string} draft.html The user's text, from the editor.
 * @param {boolean} [draft.includeSignature] Default true: the identity's
 *   signature goes between the user's text and the quote. It is kept out of
 *   the editor, like the quote, so changing identity changes it cleanly.
 * @param {{ text: string, html: string } | null} [draft.quote]
 * @param {string} [draft.inReplyTo]
 * @param {string[]} [draft.references]
 * @param {Array<{ filename: string, contentType: string, content: Uint8Array }>} [draft.attachments]
 * @param {object} options
 * @param {typeof DOMParser} options.DOMParser
 * @returns {import('./mime/build.js').MessageDraft}
 */
export function draftToMessage(draft, { DOMParser }) {
  const own = isEmptyHtml(draft.html) ? '' : (draft.html ?? '')
  const signature = draft.includeSignature === false ? '' : (draft.identity.signature ?? '').trim()
  const html = [own, signatureHtml(signature), draft.quote?.html ?? ''].filter(Boolean).join('')
  const ownText = htmlToText(own, { DOMParser })
  const text = [ownText, signature ? `-- \n${signature}` : '', draft.quote?.text ?? '']
    .filter(Boolean)
    .join('\n\n')
  return {
    from: { name: draft.identity.name ?? '', address: draft.identity.email },
    to: draft.to ?? [],
    cc: draft.cc ?? [],
    bcc: draft.bcc ?? [],
    replyTo: draft.identity.replyTo ? [{ name: '', address: draft.identity.replyTo }] : [],
    subject: draft.subject ?? '',
    text,
    html: `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${html}</body></html>`,
    inReplyTo: draft.inReplyTo ?? undefined,
    references: draft.references ?? [],
    attachments: (draft.attachments ?? []).map((a) => ({
      filename: a.filename,
      contentType: a.contentType || 'application/octet-stream',
      content: a.content,
    })),
  }
}

/**
 * SMTP envelope recipients: every To, Cc and Bcc address once.
 *
 * @param {object} draft
 * @returns {string[]}
 */
export const envelopeRecipients = (draft) =>
  uniqueAddresses([...(draft.to ?? []), ...(draft.cc ?? []), ...(draft.bcc ?? [])]).map(
    (a) => a.address,
  )
