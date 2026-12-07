/**
 * Drafts: creating them (new, reply, reply all, forward, from a mailto: link
 * or from a draft saved on the server), and keeping a copy in the account's
 * Drafts folder.
 *
 * A draft row is what the composer edits. Its fields:
 *   id, accountId, identityId,
 *   to, cc, bcc        — `{ name, address }` lists,
 *   subject, html      — the user's own text, from the editor,
 *   quote              — `{ kind, header, text, html }` or null (see compose.js),
 *   attachments        — `{ id, filename, contentType, size, content }`,
 *   inReplyTo, references,
 *   answering          — the message being replied to, `{ id, path, uid }`,
 *   serverDraft        — the copy in Drafts, `{ path, uid }`, replaced on each save,
 *   mode               — 'new' | 'reply' | 'replyAll' | 'forward',
 *   createdAt, updatedAt, serverSavedAt.
 */
import PostalMime from 'postal-mime'
import { assembleMessage, buildMessageParts } from './mime/build.js'
import {
  attribution,
  draftToMessage,
  forwardHeader,
  makeQuote,
  ownAddresses,
  parseMailto,
  pickIdentity,
  prefixedSubject,
  replyRecipients,
  replyReferences,
  textToHtml,
} from './compose.js'

/** The identity a draft is written as, or the account's own address. */
export function identityOf(account, identityId) {
  const identities = account?.identities ?? []
  return (
    identities.find((i) => i.id === identityId) ??
    identities[0] ?? {
      id: null,
      name: account?.name ?? '',
      email: account?.email ?? '',
      signature: '',
    }
  )
}

/** A blank draft for an account. */
export function blankDraft(account, { identity = identityOf(account), now = Date.now() } = {}) {
  return {
    id: crypto.randomUUID(),
    accountId: account.id,
    identityId: identity?.id ?? null,
    to: [],
    cc: [],
    bcc: [],
    subject: '',
    html: '',
    quote: null,
    attachments: [],
    inReplyTo: null,
    references: [],
    answering: null,
    serverDraft: null,
    mode: 'new',
    createdAt: now,
    updatedAt: now,
    serverSavedAt: null,
  }
}

/**
 * A reply, reply all or forward of a cached message.
 *
 * @param {object} options
 * @param {object} options.account
 * @param {object} options.message The `messages` row.
 * @param {object} options.folder The folder it is in.
 * @param {object} options.body The `bodies` row (downloaded).
 * @param {'reply' | 'replyAll' | 'forward'} options.mode
 * @param {(html: string) => string} options.sanitize Makes the original's HTML safe to quote.
 * @param {object} options.labels Translated strings: `wrote`, and the forward header labels.
 * @param {string} [options.locale]
 */
export async function responseDraft({
  account,
  message,
  folder,
  body,
  mode,
  sanitize,
  labels,
  locale,
}) {
  const identity = pickIdentity(account, message)
  const draft = blankDraft(account, { identity })
  draft.mode = mode
  const forward = mode === 'forward'
  draft.subject = prefixedSubject(message.subject, forward ? 'forward' : 'reply')
  const html = body?.html ? sanitize(body.html) : null
  const text = body?.text ?? ''

  if (forward) {
    draft.quote = makeQuote('forward', {
      header: forwardHeader(message, { ...labels.forward, locale }),
      text,
      html,
    })
    draft.attachments = await originalAttachments(body)
  } else {
    const { to, cc } = replyRecipients(message, { mode, own: ownAddresses(account) })
    draft.to = to
    draft.cc = cc
    draft.inReplyTo = message.messageId ?? null
    draft.references = replyReferences(message)
    draft.answering = { id: message.id, path: folder.path, uid: message.uid }
    draft.quote = makeQuote('reply', {
      header: [attribution(message, { wrote: labels.wrote, locale })],
      text,
      html,
    })
  }
  return draft
}

/** The original's attachments, with their content, for a forward. */
async function originalAttachments(body) {
  if (!body?.raw) return []
  const mail = await PostalMime.parse(body.raw)
  return mail.attachments
    .filter((a) => a.disposition !== 'inline' || !a.contentId || !body.html)
    .map((a) => {
      const content =
        a.content instanceof ArrayBuffer
          ? new Uint8Array(a.content)
          : new Uint8Array(a.content ?? [])
      return {
        id: crypto.randomUUID(),
        filename: a.filename || 'attachment',
        contentType: a.mimeType || 'application/octet-stream',
        size: content.byteLength,
        content,
      }
    })
}

/**
 * A draft prefilled from a mailto: link.
 *
 * @param {object} account
 * @param {string} url
 */
export function mailtoDraft(account, url) {
  const fields = parseMailto(url)
  const draft = blankDraft(account)
  if (!fields) return draft
  draft.to = fields.to
  draft.cc = fields.cc
  draft.bcc = fields.bcc
  draft.subject = fields.subject
  draft.html = textToHtml(fields.body)
  return draft
}

/**
 * Re-open a draft that is saved on the server (from the Drafts folder).
 *
 * @param {object} options
 * @param {object} options.account
 * @param {object} options.message The Drafts folder's `messages` row.
 * @param {object} options.folder
 * @param {object} options.body Its `bodies` row.
 * @param {(html: string) => string} options.sanitize
 */
export async function draftFromServer({ account, message, folder, body, sanitize }) {
  const mail = await PostalMime.parse(body.raw)
  const from = mail.from?.address?.toLowerCase()
  const identity =
    (account.identities ?? []).find((i) => i.email?.toLowerCase() === from) ?? identityOf(account)
  const draft = blankDraft(account, { identity })
  const list = (entries) =>
    (entries ?? []).map((a) => ({ name: a.name ?? '', address: (a.address ?? '').toLowerCase() }))
  draft.to = list(mail.to)
  draft.cc = list(mail.cc)
  draft.bcc = list(mail.bcc)
  draft.subject = mail.subject ?? ''
  draft.html = mail.html ? sanitize(mail.html) : textToHtml(mail.text ?? '')
  draft.inReplyTo = mail.inReplyTo ?? null
  draft.references = (mail.references ?? '').split(/\s+/).filter(Boolean)
  draft.mode = mail.inReplyTo ? 'reply' : 'new'
  draft.serverDraft = { path: folder.path, uid: message.uid }
  draft.attachments = mail.attachments
    .filter((a) => a.disposition !== 'inline')
    .map((a) => {
      const content = new Uint8Array(a.content ?? [])
      return {
        id: crypto.randomUUID(),
        filename: a.filename || 'attachment',
        contentType: a.mimeType,
        size: content.byteLength,
        content,
      }
    })
  return draft
}

/**
 * Build the message for a draft.
 *
 * @param {object} draft
 * @param {object} account
 * @param {object} options
 * @param {typeof DOMParser} options.DOMParser
 * @param {boolean} [options.forDrafts] Keep Bcc in the header, as drafts must.
 * @param {Record<string, string>} [options.headers] More header fields
 *   (Autocrypt), ASCII and already folded.
 */
export function buildDraft(draft, account, options) {
  const { headers, content, messageId, identity } = buildDraftParts(draft, account, options)
  return { raw: assembleMessage(headers, content), messageId, identity }
}

/**
 * The draft's message as header lines and a content entity, for signing or
 * encrypting the content before it is put together (pgp/mime.js).
 *
 * @param {object} draft
 * @param {object} account
 * @param {object} options Those of buildDraft.
 */
export function buildDraftParts(draft, account, { DOMParser, forDrafts = false, headers = {} }) {
  const identity = identityOf(account, draft.identityId)
  const input = draftToMessage({ ...draft, identity }, { DOMParser })
  input.headers = { ...headers, ...(forDrafts ? { 'X-Numori-Draft': draft.id } : {}) }
  return { ...buildMessageParts(input, { includeBcc: forDrafts }), identity }
}

/**
 * Save a copy of the draft in the account's Drafts folder, replacing the
 * previous copy.
 *
 * @param {object} transport
 * @param {object} draft
 * @param {object} account
 * @param {object} options
 * @param {string} options.draftsPath
 * @param {typeof DOMParser} options.DOMParser
 * @returns {Promise<{ path: string, uid: string | number | null }>}
 */
export async function saveDraftToServer(transport, draft, account, { draftsPath, DOMParser }) {
  const { raw } = buildDraft(draft, account, { DOMParser, forDrafts: true })
  const { uid } = await transport.append(draftsPath, raw, { flags: ['\\Draft', '\\Seen'] })
  const previous = draft.serverDraft
  if (previous?.uid !== null && previous?.uid !== undefined) {
    await transport.remove(previous.path, [previous.uid]).catch(() => {})
  }
  return { path: draftsPath, uid }
}
