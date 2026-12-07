/**
 * Working on the raw bytes of a message, where a parser's view is not enough.
 *
 * Signatures (OpenPGP and S/MIME) cover the exact bytes of a MIME part, and an
 * encrypted part holds a MIME entity that has to be put back in place of the
 * envelope before the message can be shown. postal-mime decodes parts, which
 * loses those bytes, so this module splits messages itself: headers from
 * body, and multipart bodies into their parts, byte for byte, following
 * RFC 2046 §5.1.1 (the line break before a boundary belongs to the boundary).
 *
 * Bytes are handled as "binary strings", one character per byte, so regular
 * expressions can work on them without decoding anything.
 */

const CRLF = '\r\n'

/**
 * Bytes as a binary string (one character per byte, 0–255).
 * @param {Uint8Array} bytes
 */
export function bytesToBinary(bytes) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return out
}

/**
 * A binary string back to bytes.
 * @param {string} text
 */
export function binaryToBytes(text) {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff
  return out
}

/** Every line break as CRLF, the canonical form signatures are made over. */
export const canonicalLines = (text) => text.replace(/\r?\n/g, CRLF)

/**
 * Split an entity (a message or a part) into its header block and its body.
 * The blank line between them belongs to neither.
 *
 * @param {string} text Binary string.
 * @returns {{ header: string, body: string }}
 */
export function splitEntity(text) {
  const match = /\r?\n\r?\n/.exec(text)
  if (!match) {
    // Headers only, or a body with no headers at all.
    return /^[!-9;-~]+:/.test(text) ? { header: text, body: '' } : { header: '', body: text }
  }
  return { header: text.slice(0, match.index), body: text.slice(match.index + match[0].length) }
}

/**
 * Header fields, unfolded, in order. Names are lower-cased.
 *
 * @param {string} header Binary string.
 * @returns {Array<{ name: string, value: string, raw: string }>}
 */
export function parseHeaders(header) {
  const fields = []
  for (const line of header.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && fields.length) {
      const last = fields[fields.length - 1]
      last.value += ` ${line.trim()}`
      last.raw += `${CRLF}${line}`
      continue
    }
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    fields.push({
      name: line.slice(0, colon).trim().toLowerCase(),
      value: line.slice(colon + 1).trim(),
      raw: line,
    })
  }
  return fields
}

/** The first value of a header field, or null. */
export const headerValue = (fields, name) => fields.find((f) => f.name === name)?.value ?? null

/**
 * A structured header value (`Content-Type`, `Content-Disposition`, …): the
 * value before the first `;`, lower-cased, and its parameters. Quoted
 * parameter values are unquoted; names are lower-cased.
 *
 * @param {string | null} value
 * @returns {{ value: string, params: Record<string, string> }}
 */
export function parseStructured(value) {
  const text = value ?? ''
  const semicolon = text.indexOf(';')
  const head = (semicolon < 0 ? text : text.slice(0, semicolon)).trim().toLowerCase()
  const params = {}
  const rest = semicolon < 0 ? '' : text.slice(semicolon + 1)
  const pattern = /\s*([^\s=;]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s]*))\s*;?/g
  for (const m of rest.matchAll(pattern)) {
    params[m[1].toLowerCase()] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : m[3]
  }
  return { value: head, params }
}

/**
 * An entity's content type.
 * @param {Array<{ name: string, value: string }>} fields
 */
export const contentTypeOf = (fields) =>
  parseStructured(headerValue(fields, 'content-type') ?? 'text/plain')

/**
 * The parts of a multipart body, exactly as they are between the boundaries.
 * Returns null when the closing boundary is missing or nothing is there.
 *
 * @param {string} body Binary string.
 * @param {string} boundary
 * @returns {string[] | null}
 */
export function multipartParts(body, boundary) {
  if (!boundary) return null
  const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // A delimiter line: start of body or a line break, then --boundary, then
  // either -- (the close) or optional whitespace and the line break.
  const delimiter = new RegExp(`(?:^|\\r?\\n)--${escaped}(--)?[ \\t]*(?=\\r?\\n|$)`, 'g')
  const parts = []
  let start = -1
  let closed = false
  for (const m of body.matchAll(delimiter)) {
    if (start >= 0) parts.push(body.slice(start, m.index))
    if (m[1]) {
      closed = true
      break
    }
    // The part starts after the line break that ends the delimiter line.
    const after = m.index + m[0].length
    start = body.startsWith(CRLF, after) ? after + 2 : body[after] === '\n' ? after + 1 : after
  }
  return closed && parts.length ? parts : null
}

/** Header fields that describe content, which go with the content. */
const CONTENT_FIELD = /^content-/i

/**
 * A message with its content replaced by another entity: the envelope's
 * own header fields (From, Subject, Date, …) are kept, its `Content-*`
 * fields are dropped, and the entity's header fields and body take their
 * place. Used to show what was inside an encrypted or signed part.
 *
 * @param {string} message Binary string of the whole message.
 * @param {string} entity Binary string of the inner entity.
 * @returns {string}
 */
export function replaceContent(message, entity) {
  const outer = splitEntity(message)
  const inner = splitEntity(entity)
  const keep = parseHeaders(outer.header)
    .filter((f) => !CONTENT_FIELD.test(f.name))
    .map((f) => f.raw)
  const own = parseHeaders(inner.header)
    .filter((f) => CONTENT_FIELD.test(f.name))
    .map((f) => f.raw)
  // An entity with no content type of its own is text/plain (RFC 2045).
  return [...keep, ...own].join(CRLF) + CRLF + CRLF + inner.body
}
