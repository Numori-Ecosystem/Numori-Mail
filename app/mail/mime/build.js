/**
 * Build RFC 5322 messages as raw bytes.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY BY HAND
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Every transport sends and stores raw bytes, and the composer, the drafts
 * store, OpenPGP and S/MIME all need the same exact bytes, so message building
 * lives in shared JavaScript rather than in each transport. nodemailer's
 * MailComposer would do it on Electron but needs Node streams, which do not
 * exist in the mobile WebView. This module has no dependencies and runs
 * everywhere.
 *
 * Output rules, chosen for compatibility rather than compactness:
 *   • CRLF line endings throughout.
 *   • Non-ASCII header text as RFC 2047 encoded-words (UTF-8, base64), split so
 *     no header line exceeds 78 characters.
 *   • Text parts as quoted-printable (readable in a raw view, safe through any
 *     7-bit hop); attachments as base64 in 76-character lines.
 *   • `text` only → text/plain; `text` and `html` → multipart/alternative;
 *     attachments wrap that in multipart/mixed.
 * ═══════════════════════════════════════════════════════════════════════════
 */

const CRLF = '\r\n'
const encoder = new TextEncoder()

// ── Header encoding ──────────────────────────────────────────────────────

const isAscii = (s) => /^[\x20-\x7e]*$/.test(s)

function base64OfString(s) {
  return bytesToBase64(encoder.encode(s))
}

/**
 * Base64 of bytes, without btoa's string-length limits on large attachments.
 * @param {Uint8Array} bytes
 */
export function bytesToBase64(bytes) {
  let out = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(out)
}

/**
 * Encode header text as RFC 2047 encoded-words when it is not plain ASCII.
 * Words are split on character boundaries so multi-byte characters are never
 * cut in half. Continuation lines start with one space, so later words may use
 * 75 characters; the first shares its line with whatever precedes it.
 *
 * @param {string} text
 * @param {number} [offset] Characters already on the first line, e.g. 9 for
 *   `Subject: `, so the first line also stays within 76.
 * @returns {string}
 */
export function encodeHeaderText(text, offset = 0) {
  if (isAscii(text)) return text
  const words = []
  let current = ''
  let budget = Math.max(16, 76 - offset)
  for (const char of text) {
    const next = current + char
    // 12 = '=?UTF-8?B?' + '?='; base64 is 4 characters per 3 bytes.
    if (current && Math.ceil(encoder.encode(next).length / 3) * 4 + 12 > budget) {
      words.push(current)
      current = char
      budget = 75
    } else {
      current = next
    }
  }
  if (current) words.push(current)
  return words.map((w) => `=?UTF-8?B?${base64OfString(w)}?=`).join(`${CRLF} `)
}

/** A display name, quoted when it contains specials, encoded when non-ASCII. */
function encodeDisplayName(name, offset) {
  if (!isAscii(name)) return encodeHeaderText(name, offset)
  return /[()<>[\]:;@\\,."]/.test(name) ? `"${name.replace(/(["\\])/g, '\\$1')}"` : name
}

/**
 * `Name <address>`, or just the address.
 * @param {{ name?: string, address: string }} entry
 */
export function formatAddress({ name, address }, offset = 0) {
  if (!name) return address
  const encoded = encodeDisplayName(name, offset)
  // An encoded name that filled its line puts the address on the next one.
  const lastLine = encoded.split(CRLF).pop()
  const room = (encoded.includes(CRLF) ? 0 : offset) + lastLine.length + address.length + 3 <= 76
  return `${encoded}${room ? ' ' : `${CRLF} `}<${address}>`
}

/** Comma-separated, one address per line after the first. */
function formatAddressList(list, offset) {
  return list.map((entry, i) => formatAddress(entry, i === 0 ? offset : 1)).join(`,${CRLF} `)
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad = (n) => String(n).padStart(2, '0')

/**
 * RFC 5322 date in the sender's local time zone, e.g.
 * `Mon, 30 Nov 2026 14:05:00 +0000`.
 *
 * @param {number | Date} value
 */
export function formatDate(value) {
  const d = new Date(value)
  const offset = -d.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  return (
    `${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ` +
    `${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`
  )
}

// ── Body encoding ────────────────────────────────────────────────────────

/**
 * Quoted-printable (RFC 2045), soft-wrapped at 76 characters, with CRLF line
 * breaks preserved as hard breaks.
 *
 * @param {string} text
 */
export function encodeQuotedPrintable(text) {
  const lines = text.replace(/\r\n|\r|\n/g, '\n').split('\n')
  return lines
    .map((line) => {
      const bytes = encoder.encode(line)
      let out = ''
      let length = 0
      bytes.forEach((byte, i) => {
        const last = i === bytes.length - 1
        // Trailing space or tab must be encoded, or mail servers strip it.
        // A line starting "From " gets a ">" added by some mail stores
        // (mbox), which would break a signature over it.
        const fromLine = i === 0 && byte === 70 && line.startsWith('From ')
        const plain =
          ((byte >= 33 && byte <= 126 && byte !== 61) || ((byte === 32 || byte === 9) && !last)) &&
          !fromLine
        const piece = plain
          ? String.fromCharCode(byte)
          : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`
        if (length + piece.length > 75) {
          out += `=${CRLF}`
          length = 0
        }
        out += piece
        length += piece.length
      })
      return out
    })
    .join(CRLF)
}

/** Base64 wrapped at 76 characters. */
function wrapBase64(b64) {
  return b64.replace(/.{1,76}/g, (line) => line + CRLF).trimEnd()
}

// ── Message ids and boundaries ───────────────────────────────────────────

function randomToken(bytes = 12) {
  const values = crypto.getRandomValues(new Uint8Array(bytes))
  return [...values].map((b) => b.toString(36).padStart(2, '0')).join('')
}

/**
 * A new Message-ID at the sender's domain. Using the sender's own domain, not
 * a Numori one, means sent mail carries no trace of which client wrote it.
 *
 * @param {string} fromAddress
 */
export function createMessageId(fromAddress) {
  const domain = fromAddress.split('@')[1] || 'localhost'
  return `<${randomToken()}@${domain}>`
}

// ── Parts ────────────────────────────────────────────────────────────────

function textPart(content, subtype) {
  return [
    `Content-Type: text/${subtype}; charset=utf-8`,
    'Content-Transfer-Encoding: quoted-printable',
    '',
    encodeQuotedPrintable(content),
  ].join(CRLF)
}

function attachmentPart({
  filename,
  contentType = 'application/octet-stream',
  content,
  inline,
  cid,
}) {
  const bytes = typeof content === 'string' ? encoder.encode(content) : content
  const name = encodeHeaderText(filename)
  const headers = [
    `Content-Type: ${contentType}; name="${name}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: ${inline ? 'inline' : 'attachment'}; filename="${name}"`,
  ]
  if (cid) headers.push(`Content-ID: <${cid}>`)
  return [...headers, '', wrapBase64(bytesToBase64(bytes))].join(CRLF)
}

/**
 * A multipart body around complete parts (each its header lines, a blank
 * line and its body).
 *
 * @param {string} subtype
 * @param {string[]} parts
 * @param {object} [options]
 * @param {string} [options.params] More Content-Type parameters, e.g.
 *   `protocol="application/pgp-signature"; micalg=pgp-sha256`.
 * @param {string} [options.preamble] Text before the first part, which only
 *   mail programs that cannot read the parts show.
 * @returns {{ header: string, body: string }}
 */
export function multipart(subtype, parts, { params, preamble } = {}) {
  const boundary = `----=_numori_${randomToken(8)}`
  // With more parameters the boundary goes on a line of its own, within 78.
  const extra = params ? `; ${params};${CRLF} ` : '; '
  const lines = parts.map((p) => `--${boundary}${CRLF}${p}`)
  if (preamble) lines.unshift(preamble)
  return {
    header: `Content-Type: multipart/${subtype}${extra}boundary="${boundary}"`,
    body: [...lines, `--${boundary}--`, ''].join(CRLF),
  }
}

/** Split a single part's text into its header lines and body. */
function splitPart(part) {
  const index = part.indexOf(CRLF + CRLF)
  return { header: part.slice(0, index), body: part.slice(index + 4) }
}

// ── Message ──────────────────────────────────────────────────────────────

/**
 * @typedef {object} MessageDraft
 * @property {{ name?: string, address: string }} from
 * @property {Array<{ name?: string, address: string }>} [to]
 * @property {Array<{ name?: string, address: string }>} [cc]
 * @property {Array<{ name?: string, address: string }>} [bcc] Written to the
 *   header only when `includeBcc` is set (drafts); never for sending.
 * @property {Array<{ name?: string, address: string }>} [replyTo]
 * @property {string} [subject]
 * @property {string} [text]
 * @property {string} [html]
 * @property {number} [date] Epoch ms; defaults to now.
 * @property {string} [messageId] Defaults to a new one at the sender's domain.
 * @property {string} [inReplyTo]
 * @property {string[]} [references]
 * @property {Array<{ filename: string, contentType?: string, content: Uint8Array | string, inline?: boolean, cid?: string }>} [attachments]
 * @property {Record<string, string>} [headers] Extra headers, ASCII values.
 */

/**
 * Build a message.
 *
 * @param {MessageDraft} draft
 * @param {object} [options]
 * @param {boolean} [options.includeBcc] Keep Bcc in the header (for drafts).
 * @returns {{ raw: Uint8Array, messageId: string }}
 */
export function buildMessage(draft, options = {}) {
  const { headers, content, messageId } = buildMessageParts(draft, options)
  return { raw: assembleMessage(headers, content), messageId }
}

/**
 * A message in two pieces: its header lines, and its content as one complete
 * MIME entity (Content-Type and the other content fields, a blank line, the
 * body). Signing and encryption replace the content and keep the headers.
 *
 * @param {MessageDraft} draft
 * @param {object} [options]
 * @param {boolean} [options.includeBcc]
 * @returns {{ headers: string[], content: string, messageId: string }}
 */
export function buildMessageParts(draft, { includeBcc = false } = {}) {
  const messageId = draft.messageId ?? createMessageId(draft.from.address)
  const headers = [
    `Date: ${formatDate(draft.date ?? Date.now())}`,
    `From: ${formatAddress(draft.from, 6)}`,
  ]
  if (draft.to?.length) headers.push(`To: ${formatAddressList(draft.to, 4)}`)
  if (draft.cc?.length) headers.push(`Cc: ${formatAddressList(draft.cc, 4)}`)
  if (includeBcc && draft.bcc?.length) headers.push(`Bcc: ${formatAddressList(draft.bcc, 5)}`)
  if (draft.replyTo?.length) headers.push(`Reply-To: ${formatAddressList(draft.replyTo, 10)}`)
  headers.push(`Message-ID: ${messageId}`)
  if (draft.inReplyTo) headers.push(`In-Reply-To: ${draft.inReplyTo}`)
  if (draft.references?.length) headers.push(`References: ${draft.references.join(`${CRLF} `)}`)
  headers.push(`Subject: ${encodeHeaderText(draft.subject ?? '', 'Subject: '.length)}`)
  for (const [name, value] of Object.entries(draft.headers ?? {})) headers.push(`${name}: ${value}`)
  headers.push('MIME-Version: 1.0')

  const text = draft.text ?? ''
  let body = draft.html
    ? multipart('alternative', [textPart(text, 'plain'), textPart(draft.html, 'html')])
    : splitPart(textPart(text, 'plain'))

  if (draft.attachments?.length) {
    const inner = `${body.header}${CRLF}${CRLF}${body.body}`
    body = multipart('mixed', [inner, ...draft.attachments.map(attachmentPart)])
  }

  return { headers, content: `${body.header}${CRLF}${CRLF}${body.body}`, messageId }
}

/**
 * Header lines and a content entity joined into the message's bytes.
 *
 * @param {string[]} headers
 * @param {string} content
 * @returns {Uint8Array}
 */
export function assembleMessage(headers, content) {
  const source = `${headers.join(CRLF)}${CRLF}${content}`
  return encoder.encode(source.endsWith(CRLF) ? source : source + CRLF)
}
