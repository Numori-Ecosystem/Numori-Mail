/**
 * SOAP for EWS: building requests and reading responses.
 *
 * Requests are built as strings from small helpers, and every value that
 * comes from outside (ids, search text, addresses) goes through `esc`.
 * Element order follows the EWS schema (Types.xsd, Messages.xsd), which
 * Exchange enforces.
 *
 * Responses are parsed with fast-xml-parser, namespaces dropped (EWS names
 * do not clash). A DOCTYPE is refused outright: EWS never sends one, and it
 * is how entity-expansion attacks arrive.
 */
import { XMLParser } from 'fast-xml-parser'
import { MailError, MAIL_ERROR_CODES as E } from '../../errors.js'

export const NS = {
  soap: 'http://schemas.xmlsoap.org/soap/envelope/',
  t: 'http://schemas.microsoft.com/exchange/services/2006/types',
  m: 'http://schemas.microsoft.com/exchange/services/2006/messages',
}

/** Exchange 2013 SP1 is the oldest version with everything used here (Preview). */
export const SERVER_VERSION = 'Exchange2013_SP1'

/** Escape text for an XML element or attribute. */
export const esc = (value) =>
  String(value)
    // Characters XML 1.0 cannot carry at all.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

export function envelope(body) {
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    `<soap:Envelope xmlns:soap="${NS.soap}" xmlns:t="${NS.t}" xmlns:m="${NS.m}">` +
    `<soap:Header><t:RequestServerVersion Version="${SERVER_VERSION}"/></soap:Header>` +
    `<soap:Body>${body}</soap:Body></soap:Envelope>`
  )
}

// ── Building blocks ──

export const fieldUri = (uri) => `<t:FieldURI FieldURI="${esc(uri)}"/>`

/** A MAPI property by tag, e.g. extended(0x1090, 'Integer'). */
export const extendedUri = (tag, type) =>
  `<t:ExtendedFieldURI PropertyTag="0x${tag.toString(16).padStart(4, '0')}" PropertyType="${type}"/>`

export const extendedValue = (tag, type, value) =>
  `<t:ExtendedProperty>${extendedUri(tag, type)}<t:Value>${esc(value)}</t:Value></t:ExtendedProperty>`

export const itemId = (id) => `<t:ItemId Id="${esc(id)}"/>`
export const folderId = (id) => `<t:FolderId Id="${esc(id)}"/>`
export const distinguished = (id) => `<t:DistinguishedFolderId Id="${esc(id)}"/>`

/** <t:Mailbox> for an address. */
export const mailbox = (address) =>
  `<t:Mailbox><t:EmailAddress>${esc(address)}</t:EmailAddress></t:Mailbox>`

// ── Reading ──

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: true,
  htmlEntities: true,
  trimValues: false,
})

/** Parse XML text; refuses DOCTYPEs. */
export function parseXml(text) {
  if (/<!DOCTYPE/i.test(text)) throw new MailError(E.PROTOCOL_ERROR, 'The server sent a DOCTYPE')
  try {
    return parser.parse(text)
  } catch {
    throw new MailError(E.PROTOCOL_ERROR, 'The server sent XML that could not be read')
  }
}

/** The children named `name` (always an array). */
export const all = (node, name) => {
  const value = node?.[name]
  return value === undefined ? [] : Array.isArray(value) ? value : [value]
}
export const one = (node, name) => all(node, name)[0]

/** Text content of an element (or of a child). */
export function text(node, name) {
  const value = name === undefined ? node : one(node, name)
  if (value === undefined || value === null) return undefined
  if (typeof value === 'object') return value['#text'] !== undefined ? String(value['#text']) : ''
  return String(value)
}

/** Every element child of a node, as [name, value] pairs (attributes left out). */
export function elements(node) {
  if (!node || typeof node !== 'object') return []
  return Object.entries(node)
    .filter(([key]) => !key.startsWith('@') && key !== '#text')
    .flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map((v) => [key, v]))
}

/**
 * Map an EWS response code onto a MailError.
 * @param {string} code e.g. ErrorItemNotFound
 * @param {string} [message]
 */
export function errorFor(code, message) {
  const description = message || code
  switch (code) {
    case 'ErrorItemNotFound':
    case 'ErrorInvalidId':
    case 'ErrorInvalidIdMalformed':
    case 'ErrorInvalidIdNotAnItemAttachmentId':
    case 'ErrorInvalidIdEmpty':
    case 'ErrorInvalidIdMonikerTooLong':
    case 'ErrorInvalidIdTooManyAttachmentLevels':
    case 'ErrorInvalidItemForOperationSendItem':
    case 'ErrorChangeKeyRequiredForWriteOperations':
      return new MailError(E.MESSAGE_NOT_FOUND, description, { ews: code })
    case 'ErrorFolderNotFound':
    case 'ErrorInvalidFolderId':
    case 'ErrorInvalidIdMalformedEwsLegacyIdFormat':
      return new MailError(E.FOLDER_NOT_FOUND, description, { ews: code })
    case 'ErrorQuotaExceeded':
    case 'ErrorFolderFull':
      return new MailError(E.QUOTA_EXCEEDED, description, { ews: code })
    case 'ErrorSendAsDenied':
    case 'ErrorInvalidRecipients':
    case 'ErrorMessageSizeExceeded':
    case 'ErrorRecipientTypeNotSupported':
    case 'ErrorMissingRecipients':
    case 'ErrorMessageSubmissionBlocked':
    case 'ErrorSubmissionQuotaExceeded':
      return new MailError(E.SEND_REJECTED, description, { ews: code })
    case 'ErrorNonExistentMailbox':
    case 'ErrorAccessDenied':
    case 'ErrorAccountDisabled':
    case 'ErrorMailboxMoveInProgress':
      return new MailError(E.AUTH_FAILED, description, { ews: code })
    case 'ErrorSchemaValidation':
    case 'ErrorInvalidRequest':
    case 'ErrorInvalidPropertyRequest':
    case 'ErrorInvalidRestriction':
    case 'ErrorInvalidServerVersion':
    case 'ErrorUnsupportedPathForQuery':
    case 'ErrorUnsupportedPathForSortGroup':
      return new MailError(E.PROTOCOL_ERROR, description, { ews: code })
    default:
      return new MailError(E.SERVER_ERROR, description, { ews: code })
  }
}

/**
 * The response messages of an EWS operation, each `{ ok, code, message, node }`.
 * A SOAP fault becomes a thrown MailError.
 */
export function responseMessages(xml) {
  const root = parseXml(xml)
  const body = one(one(root, 'Envelope'), 'Body')
  if (!body) throw new MailError(E.PROTOCOL_ERROR, 'Not a SOAP response')
  const fault = one(body, 'Fault')
  if (fault) {
    const detail = one(fault, 'detail')
    const code =
      text(detail, 'ResponseCode') ?? text(fault, 'faultcode') ?? 'ErrorInternalServerError'
    throw errorFor(code.replace(/^\w+:/, ''), text(fault, 'faultstring'))
  }
  const [, response] = elements(body)[0] ?? []
  const messages = elements(one(response, 'ResponseMessages'))
  return messages.map(([, node]) => {
    const code = text(node, 'ResponseCode') ?? 'NoError'
    return {
      ok: node?.['@ResponseClass'] !== 'Error' && code === 'NoError',
      warning: node?.['@ResponseClass'] === 'Warning',
      code,
      message: text(node, 'MessageText') ?? '',
      node,
    }
  })
}
