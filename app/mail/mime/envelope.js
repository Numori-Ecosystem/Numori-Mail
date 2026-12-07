/**
 * Envelopes and previews from raw messages.
 *
 * IMAP and JMAP hand the client an envelope without downloading the message;
 * POP3 (and the mock transport) only have the raw bytes. This builds the same
 * Envelope shape from those bytes with postal-mime, so the sync engine sees one
 * format whatever the protocol.
 */
import PostalMime from 'postal-mime'

const PREVIEW_LENGTH = 200

/** An S/MIME encrypted (or opaque signed) message's part: the message itself. */
const ENVELOPES = new Set(['application/pkcs7-mime', 'application/x-pkcs7-mime'])

/** Signature parts (OpenPGP, S/MIME), which are not attachments. */
const SIGNATURES = new Set([
  'application/pgp-signature',
  'application/pkcs7-signature',
  'application/x-pkcs7-signature',
])

/**
 * Whether a message has attachments to show a paperclip for. An encrypted
 * message's parts and a signature are its envelope, not attachments; what is
 * inside is only known once it is opened.
 */
function hasAttachments(attachments) {
  const type = (a) => String(a.mimeType ?? '').toLowerCase()
  if (attachments.some((a) => type(a) === 'application/pgp-encrypted')) return false
  // S/MIME encrypted or opaque signed: the one part is the message itself.
  if (attachments.length === 1 && ENVELOPES.has(type(attachments[0]))) return false
  return attachments.some(
    (a) => (a.disposition !== 'inline' || !a.contentId) && !SIGNATURES.has(type(a)),
  )
}

/**
 * Plain-text preview of a body: the first characters of the text part, or of
 * the HTML with tags, styles and scripts removed. Quoted reply lines are
 * skipped, since the start of a reply is more useful than the quote of the
 * previous message.
 *
 * @param {string | undefined} text
 * @param {string | undefined} html
 * @returns {string}
 */
export function makePreview(text, html) {
  let source = text
  if (!source && html) {
    source = html
      .replace(/<(style|script|head|title)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
  }
  if (!source) return ''
  const lines = source
    .split(/\r?\n/)
    .filter((line) => !/^\s*>/.test(line) && !/^On .+ wrote:\s*$/.test(line))
  return lines.join(' ').replace(/\s+/g, ' ').trim().slice(0, PREVIEW_LENGTH)
}

/** postal-mime's address shape → ours; groups are flattened. */
function toAddress(entry) {
  if (!entry) return null
  if (entry.group) return null
  return { name: entry.name || '', address: (entry.address || '').toLowerCase() }
}

function toAddressList(list) {
  if (!list) return []
  return list
    .flatMap((entry) => (entry.group ? entry.group : [entry]))
    .map(toAddress)
    .filter(Boolean)
}

/** `<a@x> <b@y>` → `['<a@x>', '<b@y>']` */
function parseIdList(value) {
  if (!value) return []
  return String(value).match(/<[^<>]+>/g) ?? []
}

/**
 * Parse a raw message into an Envelope (see app/mail/transport.js).
 *
 * @param {Uint8Array | ArrayBuffer | string} raw
 * @param {object} meta Facts the parser cannot know.
 * @param {string | number} meta.uid
 * @param {import('../transport.js').MessageFlags} [meta.flags]
 * @param {number} [meta.internalDate] Used when the Date header is missing or invalid.
 * @param {string | null} [meta.modseq]
 * @returns {Promise<import('../transport.js').Envelope>}
 */
export async function envelopeFromRaw(raw, { uid, flags, internalDate, modseq = null }) {
  const mail = await PostalMime.parse(raw)
  const parsedDate = mail.date ? Date.parse(mail.date) : NaN
  const size = typeof raw === 'string' ? new TextEncoder().encode(raw).length : raw.byteLength
  return {
    uid,
    messageId: mail.messageId || null,
    inReplyTo: mail.inReplyTo || null,
    references: parseIdList(mail.references),
    subject: mail.subject || '',
    from: toAddress(mail.from),
    to: toAddressList(mail.to),
    cc: toAddressList(mail.cc),
    replyTo: toAddressList(mail.replyTo),
    date: Number.isFinite(parsedDate) ? parsedDate : (internalDate ?? Date.now()),
    size,
    flags: flags ?? { seen: false, flagged: false, answered: false, draft: false, keywords: [] },
    hasAttachments: hasAttachments(mail.attachments),
    preview: makePreview(mail.text, mail.html),
    modseq,
  }
}
