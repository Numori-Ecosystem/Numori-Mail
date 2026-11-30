/**
 * MailTransport over Exchange Web Services, for on-premises Exchange Server
 * (2016, 2019, Subscription Edition) and Exchange-compatible servers.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * SCOPE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Microsoft turned EWS off for Exchange Online (Microsoft 365) on 1 October
 * 2026, so those accounts are refused here; they connect over IMAP. Exchange
 * ActiveSync needs a licence from Microsoft and is not implemented.
 *
 * Like the JMAP transport this is plain JavaScript shared by every platform,
 * given an `http` object (electron/mail/http.js on the desktop) that can
 * reach the server, verify or pin its certificate, and keep requests on one
 * connection (`channel`) for NTLM.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * MAPPING EWS ONTO THE CONTRACT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   • Folders are the mail folders (FolderClass IPF.Note) under the message
 *     folder root. A folder's path is its FolderId, except the inbox, which
 *     is `INBOX`. Hierarchy comes from ParentFolderId.
 *   • UIDs are ItemIds. Exchange gives an item a new id when it moves, which
 *     the sync engine sees as one message gone and another arrived.
 *   • Flags: \Seen is IsRead; \Flagged is PR_FLAG_STATUS; \Answered and
 *     $Forwarded are PR_LAST_VERB_EXECUTED (what Outlook shows as "You
 *     replied"); \Draft is the unsent bit of PR_MESSAGE_FLAGS and cannot be
 *     changed after creation. Other keywords are not stored.
 *   • Raw bytes are MimeContent. Exchange keeps messages as MAPI objects and
 *     writes MIME out again when asked, so the bytes can differ from what
 *     arrived (`capabilities.exactRaw` is false); the content does not.
 *   • Sending is CreateItem with SendAndSaveCopy: the server sends and files
 *     the copy in Sent (`sendStoresCopy`). Bcc recipients are given as
 *     BccRecipients, because EWS has no SMTP envelope.
 *   • Push is a streaming subscription per watched folder; events are passed
 *     on as `exists` / `flags`, and the sync engine works out what changed.
 *
 * Sign-in is Basic, or NTLMv2 (ntlm.js) bound to the TLS connection when the
 * server asks for it, which on-premises Exchange usually does.
 *
 * Not yet used: SyncFolderItems. Like JMAP, a folder's ids and flags are
 * compared in full on each sync; the server's sync state would make that one
 * small request.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { MailError, MAIL_ERROR_CODES as E } from '../../errors.js'
import { fromBase64 } from './ntlm.js'
import { createEwsClient } from './client.js'
import {
  all,
  distinguished,
  elements,
  envelope,
  errorFor,
  esc,
  extendedUri,
  extendedValue,
  fieldUri,
  folderId,
  itemId,
  mailbox,
  one,
  responseMessages,
  text,
} from './soap.js'

const INBOX = 'INBOX'
const UID_VALIDITY = 'ews'
/** Items per GetItem / FindItem page. */
const PAGE = 200
const FIND_PAGE = 1000

// MAPI properties
const PR_MESSAGE_FLAGS = 0x0e07 // MSGFLAG_READ 0x1, MSGFLAG_UNSENT 0x8
const PR_FLAG_STATUS = 0x1090 // 2 = flagged, 1 = complete
const PR_LAST_VERB_EXECUTED = 0x1081 // 102 reply, 103 reply all, 104 forward
const PR_LAST_VERB_EXECUTION_TIME = 0x1082
const PR_BODY = 0x1000
const PR_SENDER_EMAIL_ADDRESS = 0x0c1f
const PR_SENT_REPRESENTING_EMAIL_ADDRESS = 0x0065
const VERB_REPLY = 102
const VERB_REPLY_ALL = 103
const VERB_FORWARD = 104

/** Distinguished folders → RFC 6154 special use. */
const SPECIAL = {
  inbox: '\\Inbox',
  sentitems: '\\Sent',
  drafts: '\\Drafts',
  deleteditems: '\\Trash',
  junkemail: '\\Junk',
  archive: '\\Archive',
}

/** Exchange Online hosts: EWS is switched off there. */
const EXCHANGE_ONLINE =
  /(^|\.)(outlook\.office365\.com|outlook\.office\.com|office365\.com|outlook\.com|office\.com|microsoft365\.com)$/i

const FLAG_PROPS =
  fieldUri('message:IsRead') +
  extendedUri(PR_FLAG_STATUS, 'Integer') +
  extendedUri(PR_LAST_VERB_EXECUTED, 'Integer') +
  extendedUri(PR_MESSAGE_FLAGS, 'Integer')

const ENVELOPE_FIELDS = [
  'item:Subject',
  'item:DateTimeReceived',
  'item:DateTimeSent',
  'item:Size',
  'item:HasAttachments',
  'item:ParentFolderId',
  'message:From',
  'message:ToRecipients',
  'message:CcRecipients',
  'message:ReplyTo',
  'message:InternetMessageId',
  'message:InReplyTo',
  'message:References',
]

const tagOf = (node) => Number(node?.['@PropertyTag'])

/** Extended property values of an item, by tag. */
function extended(item) {
  const out = new Map()
  for (const prop of all(item, 'ExtendedProperty')) {
    const uri = one(prop, 'ExtendedFieldURI')
    out.set(tagOf(uri), text(prop, 'Value'))
  }
  return out
}

function flagsOf(item) {
  const props = extended(item)
  const verb = Number(props.get(PR_LAST_VERB_EXECUTED) ?? 0)
  const messageFlags = Number(props.get(PR_MESSAGE_FLAGS) ?? 0)
  return {
    seen: text(item, 'IsRead') === 'true',
    flagged: Number(props.get(PR_FLAG_STATUS) ?? 0) === 2,
    answered: verb === VERB_REPLY || verb === VERB_REPLY_ALL,
    draft: (messageFlags & 0x8) !== 0,
    keywords: verb === VERB_FORWARD ? ['$Forwarded'] : [],
  }
}

const addressOf = (node) => {
  const box = one(node, 'Mailbox')
  if (!box) return null
  const address = String(text(box, 'EmailAddress') ?? '').toLowerCase()
  const name = text(box, 'Name') ?? ''
  // Servers fill in the address as the name when there is none.
  return { name: name.toLowerCase() === address ? '' : name, address }
}
const addressesOf = (node) =>
  all(node, 'Mailbox')
    .map((box) => ({ Mailbox: box }))
    .map(addressOf)
    .filter(Boolean)

/** xs:dateTime → epoch ms; servers may send up to 7 fractional digits. */
const parseTime = (value) => Date.parse(String(value ?? '').replace(/(\.\d{3})\d+/, '$1'))

const angle = (id) => (id ? `<${String(id).trim().replace(/^<|>$/g, '')}>` : null)

/** Base64 of bytes, in chunks (large messages). */
function bytesToBase64(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** Header addresses of a raw message (To, Cc), lower-cased, for working out Bcc. */
function headerRecipients(raw) {
  const head = new TextDecoder('latin1').decode(raw.subarray(0, Math.min(raw.length, 256 * 1024)))
  const end = head.search(/\r?\n\r?\n/)
  const unfolded = (end >= 0 ? head.slice(0, end) : head).replace(/\r?\n[ \t]+/g, ' ')
  const found = new Set()
  for (const line of unfolded.split(/\r?\n/)) {
    const m = line.match(/^(to|cc)\s*:(.*)$/i)
    if (!m) continue
    for (const address of m[2].match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? [])
      found.add(address.toLowerCase())
  }
  return found
}

/**
 * @param {object} config
 * @param {{ ewsUrl: string, username: string }} config.incoming
 * @param {{ method: 'password', password: string } | { method: 'oauth2', accessToken: string }} config.auth
 * @param {object} deps
 * @param {import('../jmap.js').JmapHttp & { close?: () => void }} deps.http
 * @returns {import('../../transport.js').MailTransport}
 */
export function createEwsTransport({ incoming, auth }, { http }) {
  const url = incoming.ewsUrl
  const closeHandlers = new Set()

  let connected = false
  /** path ↔ folder id */
  let idOf = new Map()
  let pathOf = new Map()
  /** distinguished name → folder id */
  let special = new Map()
  let rootId = null
  let outboxId = null
  let withPreview = true

  const capabilities = {
    folders: true,
    idle: true,
    orderedUids: false,
    condstore: false,
    move: true,
    search: true,
    append: true,
    send: true,
    manageFolders: false,
    sendStoresCopy: true,
    exactRaw: false,
  }

  const client = createEwsClient({ url, username: incoming.username, auth, http })
  const post = (xml, options) => client.post(xml, options)

  /** Call an operation; returns its response messages (errors included). */
  const call = async (body, options) => responseMessages(await post(envelope(body), options))

  /** Call an operation whose response messages must all succeed. */
  async function callOk(body, options, errorOptions = {}) {
    const messages = await call(body, options)
    for (const m of messages)
      if (!m.ok && !errorOptions.ignore?.has(m.code)) throw errorFor(m.code, m.message)
    return messages
  }

  // ── Folders ──

  async function loadFolders() {
    const [found] = await callOk(
      '<m:FindFolder Traversal="Deep"><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>' +
        fieldUri('folder:DisplayName') +
        fieldUri('folder:ParentFolderId') +
        fieldUri('folder:FolderClass') +
        '</t:AdditionalProperties></m:FolderShape>' +
        `<m:ParentFolderIds>${rootId ? folderId(rootId) : distinguished('msgfolderroot')}</m:ParentFolderIds></m:FindFolder>`,
    )
    const folders = elements(one(one(found.node, 'RootFolder'), 'Folders'))
      .map(([, f]) => f)
      .filter((f) => {
        const cls = text(f, 'FolderClass')
        return cls === undefined || cls === '' || cls === 'IPF.Note' || cls.startsWith('IPF.Note.')
      })
      .map((f) => ({
        id: one(f, 'FolderId')?.['@Id'],
        parent: one(f, 'ParentFolderId')?.['@Id'] ?? null,
        name: text(f, 'DisplayName') ?? '',
      }))
      .filter((f) => f.id && f.id !== outboxId)
    const inboxId = special.get('inbox')
    idOf = new Map()
    pathOf = new Map()
    for (const f of folders) {
      const path = f.id === inboxId ? INBOX : f.id
      idOf.set(path, f.id)
      pathOf.set(f.id, path)
    }
    if (inboxId && !pathOf.has(inboxId)) {
      idOf.set(INBOX, inboxId)
      pathOf.set(inboxId, INBOX)
    }
    return folders
  }

  async function folderIdOf(path) {
    if (!idOf.has(path)) await loadFolders()
    const id = idOf.get(path)
    if (!id) throw new MailError(E.FOLDER_NOT_FOUND, `No folder ${path}`)
    return id
  }

  // ── Items ──

  /** All item ids in a folder, sorted by received time. */
  async function allIds(folder, { ascending = false, restriction = '' } = {}) {
    const ids = []
    for (let offset = 0; ;) {
      const [m] = await callOk(
        '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape></m:ItemShape>' +
          `<m:IndexedPageItemView MaxEntriesReturned="${FIND_PAGE}" Offset="${offset}" BasePoint="Beginning"/>` +
          restriction +
          `<m:SortOrder><t:FieldOrder Order="${ascending ? 'Ascending' : 'Descending'}">${fieldUri('item:DateTimeReceived')}</t:FieldOrder></m:SortOrder>` +
          `<m:ParentFolderIds>${folderId(folder)}</m:ParentFolderIds></m:FindItem>`,
      )
      const root = one(m.node, 'RootFolder')
      const page = elements(one(root, 'Items'))
        .map(([, item]) => one(item, 'ItemId')?.['@Id'])
        .filter(Boolean)
      ids.push(...page)
      offset += page.length
      if (!page.length || root?.['@IncludesLastItemInRange'] === 'true') return ids
    }
  }

  /** GetItem in pages; items that no longer exist are left out. */
  async function getItems(ids, properties, { mime = false } = {}) {
    const out = []
    for (let i = 0; i < ids.length; i += PAGE) {
      const chunk = ids.slice(i, i + PAGE)
      const messages = await call(
        '<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>' +
          (mime ? '<t:IncludeMimeContent>true</t:IncludeMimeContent>' : '') +
          (properties ? `<t:AdditionalProperties>${properties}</t:AdditionalProperties>` : '') +
          `</m:ItemShape><m:ItemIds>${chunk.map(itemId).join('')}</m:ItemIds></m:GetItem>`,
      )
      for (const m of messages) {
        if (!m.ok) {
          if (errorFor(m.code).code === E.MESSAGE_NOT_FOUND) continue
          throw errorFor(m.code, m.message)
        }
        for (const [, item] of elements(one(m.node, 'Items'))) out.push(item)
      }
    }
    return out
  }

  const inFolder = (folder) => (item) => one(item, 'ParentFolderId')?.['@Id'] === folder

  function toEnvelope(item) {
    const received = parseTime(text(item, 'DateTimeReceived'))
    const sent = parseTime(text(item, 'DateTimeSent'))
    return {
      uid: one(item, 'ItemId')?.['@Id'],
      messageId: angle(text(item, 'InternetMessageId')),
      inReplyTo: angle(text(item, 'InReplyTo')),
      references:
        String(text(item, 'References') ?? '')
          .match(/<[^>]+>/g)
          ?.map(angle) ?? [],
      subject: text(item, 'Subject') ?? '',
      from: addressOf(one(item, 'From')),
      to: addressesOf(one(item, 'ToRecipients')),
      cc: addressesOf(one(item, 'CcRecipients')),
      replyTo: addressesOf(one(item, 'ReplyTo')),
      date: sent || received || Date.now(),
      size: Number(text(item, 'Size') ?? 0),
      flags: flagsOf(item),
      hasAttachments: text(item, 'HasAttachments') === 'true',
      preview: text(item, 'Preview') ?? '',
      modseq: null,
    }
  }

  async function envelopes(ids, folder) {
    const fields = ENVELOPE_FIELDS.map(fieldUri).join('') + FLAG_PROPS
    let items
    try {
      items = await getItems(ids, fields + (withPreview ? fieldUri('item:Preview') : ''))
    } catch (error) {
      // Servers older than Exchange 2013 have no Preview.
      if (!withPreview || error?.details?.ews !== 'ErrorInvalidPropertyRequest') throw error
      withPreview = false
      items = await getItems(ids, fields)
    }
    return items.filter(inFolder(folder)).map(toEnvelope)
  }

  /** UpdateItem for many items with the same changes. */
  async function update(ids, updates) {
    if (!ids.length || !updates) return
    for (let i = 0; i < ids.length; i += PAGE) {
      const changes = ids
        .slice(i, i + PAGE)
        .map((id) => `<t:ItemChange>${itemId(id)}<t:Updates>${updates}</t:Updates></t:ItemChange>`)
        .join('')
      await callOk(
        '<m:UpdateItem ConflictResolution="AlwaysOverwrite" MessageDisposition="SaveOnly" SendMeetingInvitationsOrCancellations="SendToNone">' +
          `<m:ItemChanges>${changes}</m:ItemChanges></m:UpdateItem>`,
      )
    }
  }

  const setExtended = (tag, type, value) =>
    `<t:SetItemField>${extendedUri(tag, type)}<t:Message>${extendedValue(tag, type, value)}</t:Message></t:SetItemField>`
  const deleteExtended = (tag, type) =>
    `<t:DeleteItemField>${extendedUri(tag, type)}</t:DeleteItemField>`

  /** CreateItem from MIME; returns the new ItemId. */
  async function createFromMime(raw, { disposition, folder, folderXml, extra = '', bcc = [] }) {
    const target = folderXml ?? folderId(folder)
    const [m] = await callOk(
      `<m:CreateItem MessageDisposition="${disposition}"><m:SavedItemFolderId>${target}</m:SavedItemFolderId>` +
        `<m:Items><t:Message><t:MimeContent CharacterSet="UTF-8">${bytesToBase64(raw)}</t:MimeContent>` +
        extra +
        (bcc.length ? `<t:BccRecipients>${bcc.map(mailbox).join('')}</t:BccRecipients>` : '') +
        '</t:Message></m:Items></m:CreateItem>',
    )
    return one(elements(one(m.node, 'Items'))[0]?.[1], 'ItemId')?.['@Id'] ?? null
  }

  // ── Push ──

  /** path → { listeners: Set, stop: () => void } */
  const watchers = new Map()

  function watch(path, folder) {
    const channel = `stream:${path}`
    const watcher = {
      listeners: new Set(),
      stopped: false,
      subscription: null,
      stopStream: null,
      timer: null,
    }
    const emit = (type) => {
      for (const cb of watcher.listeners) cb({ type, path })
    }

    async function subscribe() {
      const [m] = await callOk(
        '<m:Subscribe><m:StreamingSubscriptionRequest>' +
          `<t:FolderIds>${folderId(folder)}</t:FolderIds><t:EventTypes>` +
          [
            'NewMailEvent',
            'CreatedEvent',
            'DeletedEvent',
            'ModifiedEvent',
            'MovedEvent',
            'CopiedEvent',
          ]
            .map((e) => `<t:EventType>${e}</t:EventType>`)
            .join('') +
          '</t:EventTypes></m:StreamingSubscriptionRequest></m:Subscribe>',
        { channel },
      )
      watcher.subscription = text(m.node, 'SubscriptionId')
    }

    function handle(xml) {
      let messages
      try {
        messages = responseMessages(xml)
      } catch {
        return
      }
      for (const m of messages) {
        if (!m.ok) {
          if (m.code === 'ErrorSubscriptionNotFound' || m.code === 'ErrorInvalidSubscription')
            watcher.subscription = null
          continue
        }
        for (const notification of all(one(m.node, 'Notifications'), 'Notification')) {
          let changed = false
          let added = false
          for (const [name] of elements(notification)) {
            if (/^(NewMail|Created|Moved|Copied|Deleted)Event$/.test(name)) added = true
            else if (name === 'ModifiedEvent') changed = true
          }
          if (added) emit('exists')
          else if (changed) emit('flags')
        }
      }
    }

    async function run() {
      if (watcher.stopped) return
      try {
        if (!watcher.subscription) await subscribe()
      } catch {
        watcher.timer = setTimeout(run, 10_000)
        return
      }
      let buffer = ''
      const body = envelope(
        '<m:GetStreamingEvents><m:SubscriptionIds>' +
          `<t:SubscriptionId>${esc(watcher.subscription)}</t:SubscriptionId></m:SubscriptionIds>` +
          '<m:ConnectionTimeout>29</m:ConnectionTimeout></m:GetStreamingEvents>',
      )
      watcher.stopStream = http.stream({
        method: 'POST',
        url,
        channel,
        headers: {
          'Content-Type': 'text/xml; charset=utf-8',
          ...(client.streamAuthorization() ? { Authorization: client.streamAuthorization() } : {}),
        },
        body,
        onData: (chunk) => {
          buffer += chunk
          let match
          // One response is several SOAP envelopes, sent as events happen.
          while ((match = buffer.match(/<\/(?:\w+:)?Envelope\s*>/))) {
            const end = match.index + match[0].length
            handle(buffer.slice(0, end))
            buffer = buffer.slice(end)
          }
        },
        onEnd: (error) => {
          watcher.stopStream = null
          if (watcher.stopped) return
          // A 401 on a fresh connection: NTLM must sign it in first, which the
          // next Subscribe does.
          if (error?.details?.status === 401) {
            client.forget(channel)
            watcher.subscription = null
          }
          watcher.timer = setTimeout(run, error ? 5_000 : 0)
        },
      })
    }

    watcher.stop = async () => {
      watcher.stopped = true
      clearTimeout(watcher.timer)
      watcher.stopStream?.()
      const id = watcher.subscription
      if (id)
        await call(
          `<m:Unsubscribe><m:SubscriptionId>${esc(id)}</m:SubscriptionId></m:Unsubscribe>`,
        ).catch(() => {})
    }
    watcher.start = async () => {
      await subscribe()
      run()
    }
    return watcher
  }

  return {
    capabilities,

    async connect() {
      if (connected) return
      let parsed
      try {
        parsed = new URL(url)
      } catch {
        throw new MailError(E.PROTOCOL_ERROR, 'The EWS address is not valid')
      }
      if (parsed.protocol !== 'https:')
        throw new MailError(E.PROTOCOL_ERROR, 'The EWS address must start with https://')
      if (EXCHANGE_ONLINE.test(parsed.hostname))
        throw new MailError(
          E.UNSUPPORTED,
          'Microsoft 365 no longer offers EWS; add the account with IMAP',
        )
      const names = ['msgfolderroot', ...Object.keys(SPECIAL), 'outbox']
      const messages = await call(
        '<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape></m:FolderShape>' +
          `<m:FolderIds>${names.map(distinguished).join('')}</m:FolderIds></m:GetFolder>`,
      )
      special = new Map()
      messages.forEach((m, i) => {
        if (!m.ok) return
        const id = one(elements(one(m.node, 'Folders'))[0]?.[1], 'FolderId')?.['@Id']
        if (id) special.set(names[i], id)
      })
      if (!messages[0]?.ok) {
        const m = messages[0]
        throw m ? errorFor(m.code, m.message) : new MailError(E.PROTOCOL_ERROR, 'No folders')
      }
      rootId = special.get('msgfolderroot')
      special.delete('msgfolderroot')
      // Outlook's Outbox holds mail Outlook has yet to send; it is not a
      // folder to read, and this app has its own outbox.
      outboxId = special.get('outbox') ?? null
      special.delete('outbox')
      if (!special.get('inbox')) throw new MailError(E.PROTOCOL_ERROR, 'The mailbox has no inbox')
      await loadFolders()
      connected = true
    },

    async close() {
      connected = false
      for (const watcher of watchers.values()) await watcher.stop().catch(() => {})
      watchers.clear()
      client.reset()
      http.close?.()
    },

    onClose(callback) {
      closeHandlers.add(callback)
      return () => closeHandlers.delete(callback)
    },

    /** Sending uses the same sign-in; nothing more to check. */
    async verifyOutgoing() {
      if (!connected) throw new MailError(E.CONNECTION_LOST, 'Not connected')
    },

    async listFolders() {
      const folders = await loadFolders()
      const byId = new Map([...special].map(([name, id]) => [id, name]))
      return folders.map((f) => ({
        path: pathOf.get(f.id),
        name: f.name,
        delimiter: '',
        parentPath: f.parent && f.parent !== rootId ? (pathOf.get(f.parent) ?? null) : null,
        specialUse: SPECIAL[byId.get(f.id)] ? [SPECIAL[byId.get(f.id)]] : [],
        selectable: true,
      }))
    },

    async status(path) {
      const id = await folderIdOf(path)
      const [m] = await callOk(
        '<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>' +
          fieldUri('folder:TotalCount') +
          fieldUri('folder:UnreadCount') +
          `</t:AdditionalProperties></m:FolderShape><m:FolderIds>${folderId(id)}</m:FolderIds></m:GetFolder>`,
      )
      const folder = elements(one(m.node, 'Folders'))[0]?.[1]
      return {
        uidValidity: UID_VALIDITY,
        uidNext: null,
        messages: Number(text(folder, 'TotalCount') ?? 0),
        unseen: Number(text(folder, 'UnreadCount') ?? 0),
        highestModseq: null,
      }
    },

    async fetchEnvelopes(path, query = {}) {
      const folder = await folderIdOf(path)
      let ids
      if (query.uids) ids = query.uids.map(String)
      else if (query.last !== undefined) {
        const [m] = await callOk(
          '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape></m:ItemShape>' +
            `<m:IndexedPageItemView MaxEntriesReturned="${Math.max(1, Number(query.last))}" Offset="${Math.max(0, Number(query.skip ?? 0))}" BasePoint="Beginning"/>` +
            `<m:SortOrder><t:FieldOrder Order="Descending">${fieldUri('item:DateTimeReceived')}</t:FieldOrder></m:SortOrder>` +
            `<m:ParentFolderIds>${folderId(folder)}</m:ParentFolderIds></m:FindItem>`,
        )
        ids = elements(one(one(m.node, 'RootFolder'), 'Items'))
          .map(([, item]) => one(item, 'ItemId')?.['@Id'])
          .filter(Boolean)
      } else ids = await allIds(folder)
      if (!ids.length) return []
      return envelopes(ids, folder)
    },

    async fetchFlags(path, query = {}) {
      const folder = await folderIdOf(path)
      let items
      if (query.uids) {
        if (!query.uids.length) return []
        items = (
          await getItems(query.uids.map(String), FLAG_PROPS + fieldUri('item:ParentFolderId'))
        ).filter(inFolder(folder))
      } else {
        // The whole folder, oldest first, with flags straight from FindItem.
        items = []
        for (let offset = 0; ;) {
          const [m] = await callOk(
            `<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${FLAG_PROPS}</t:AdditionalProperties></m:ItemShape>` +
              `<m:IndexedPageItemView MaxEntriesReturned="${FIND_PAGE}" Offset="${offset}" BasePoint="Beginning"/>` +
              `<m:SortOrder><t:FieldOrder Order="Ascending">${fieldUri('item:DateTimeReceived')}</t:FieldOrder></m:SortOrder>` +
              `<m:ParentFolderIds>${folderId(folder)}</m:ParentFolderIds></m:FindItem>`,
          )
          const root = one(m.node, 'RootFolder')
          const page = elements(one(root, 'Items')).map(([, item]) => item)
          items.push(...page)
          offset += page.length
          if (!page.length || root?.['@IncludesLastItemInRange'] === 'true') break
        }
      }
      return items.map((item) => ({
        uid: one(item, 'ItemId')?.['@Id'],
        flags: flagsOf(item),
        modseq: null,
      }))
    },

    async fetchRaw(path, uid) {
      await folderIdOf(path)
      const [item] = await getItems([String(uid)], '', { mime: true })
      const mime = text(item, 'MimeContent')
      if (!item || mime === undefined) throw new MailError(E.MESSAGE_NOT_FOUND, `No message ${uid}`)
      return fromBase64(mime.replace(/\s+/g, ''))
    },

    async setFlags(path, uids, { add = [], remove = [] } = {}) {
      await folderIdOf(path)
      let updates = ''
      const now = new Date().toISOString()
      const has = (list, flag) => list.some((f) => f.toLowerCase() === flag.toLowerCase())
      if (has(add, '\\Seen') || has(remove, '\\Seen'))
        updates += `<t:SetItemField>${fieldUri('message:IsRead')}<t:Message><t:IsRead>${has(add, '\\Seen')}</t:IsRead></t:Message></t:SetItemField>`
      if (has(add, '\\Flagged')) updates += setExtended(PR_FLAG_STATUS, 'Integer', 2)
      else if (has(remove, '\\Flagged')) updates += deleteExtended(PR_FLAG_STATUS, 'Integer')
      const verb = has(add, '\\Answered')
        ? VERB_REPLY
        : has(add, '$Forwarded')
          ? VERB_FORWARD
          : null
      if (verb)
        updates +=
          setExtended(PR_LAST_VERB_EXECUTED, 'Integer', verb) +
          setExtended(PR_LAST_VERB_EXECUTION_TIME, 'SystemTime', now)
      else if (has(remove, '\\Answered') || has(remove, '$Forwarded'))
        updates += deleteExtended(PR_LAST_VERB_EXECUTED, 'Integer')
      // \Draft and other keywords have nowhere to go on Exchange.
      if (updates) await update(uids.map(String), updates)
    },

    async move(path, uids, destination) {
      const [from, to] = await Promise.all([folderIdOf(path), folderIdOf(destination)])
      if (from === to || !uids.length) return
      for (let i = 0; i < uids.length; i += PAGE)
        await callOk(
          `<m:MoveItem><m:ToFolderId>${folderId(to)}</m:ToFolderId><m:ItemIds>${uids
            .slice(i, i + PAGE)
            .map(String)
            .map(itemId)
            .join('')}</m:ItemIds></m:MoveItem>`,
        )
    },

    async copy(path, uids, destination) {
      await folderIdOf(path)
      const to = await folderIdOf(destination)
      for (let i = 0; i < uids.length; i += PAGE)
        await callOk(
          `<m:CopyItem><m:ToFolderId>${folderId(to)}</m:ToFolderId><m:ItemIds>${uids
            .slice(i, i + PAGE)
            .map(String)
            .map(itemId)
            .join('')}</m:ItemIds></m:CopyItem>`,
        )
    },

    async remove(path, uids) {
      await folderIdOf(path)
      for (let i = 0; i < uids.length; i += PAGE)
        await callOk(
          '<m:DeleteItem DeleteType="HardDelete" SendMeetingCancellations="SendToNone" AffectedTaskOccurrences="AllOccurrences">' +
            `<m:ItemIds>${uids
              .slice(i, i + PAGE)
              .map(String)
              .map(itemId)
              .join('')}</m:ItemIds></m:DeleteItem>`,
          undefined,
          { ignore: new Set(['ErrorItemNotFound', 'ErrorInvalidIdMalformed']) },
        )
    },

    async append(path, raw, { flags = [] } = {}) {
      const folder = await folderIdOf(path)
      const lower = flags.map((f) => f.toLowerCase())
      // PR_MESSAGE_FLAGS can only be set when the item is created: read, and
      // unsent for a draft (otherwise it is a received or sent message).
      const messageFlags =
        (lower.includes('\\seen') ? 0x1 : 0) | (lower.includes('\\draft') ? 0x8 : 0)
      const id = await createFromMime(raw, {
        disposition: 'SaveOnly',
        folder,
        extra: extendedValue(PR_MESSAGE_FLAGS, 'Integer', messageFlags),
      })
      if (id && lower.includes('\\flagged'))
        await update([id], setExtended(PR_FLAG_STATUS, 'Integer', 2))
      return { uid: id }
    },

    async search(path, query = {}) {
      const folder = await folderIdOf(path)
      const contains = (uri, value) =>
        `<t:Contains ContainmentMode="Substring" ContainmentComparison="IgnoreCase">${uri}<t:Constant Value="${esc(value)}"/></t:Contains>`
      const compare = (op, uri, value) =>
        `<t:${op}>${uri}<t:FieldURIOrConstant><t:Constant Value="${esc(value)}"/></t:FieldURIOrConstant></t:${op}>`
      const or = (parts) => (parts.length > 1 ? `<t:Or>${parts.join('')}</t:Or>` : parts[0])
      const terms = []
      // PR_BODY rather than item:Body: Exchange accepts either, Exchange-
      // compatible servers only the property.
      if (query.text)
        terms.push(
          or([
            contains(fieldUri('item:Subject'), query.text),
            contains(extendedUri(PR_BODY, 'String'), query.text),
          ]),
        )
      if (query.subject) terms.push(contains(fieldUri('item:Subject'), query.subject))
      if (query.from)
        terms.push(
          or([
            contains(extendedUri(PR_SENDER_EMAIL_ADDRESS, 'String'), query.from),
            contains(extendedUri(PR_SENT_REPRESENTING_EMAIL_ADDRESS, 'String'), query.from),
          ]),
        )
      // EWS restrictions cannot look inside the recipient table; the
      // display lists hold names, so search those.
      if (query.to)
        terms.push(
          or([
            contains(fieldUri('item:DisplayTo'), query.to),
            contains(fieldUri('item:DisplayCc'), query.to),
          ]),
        )
      if (query.since !== undefined)
        terms.push(
          compare(
            'IsGreaterThanOrEqualTo',
            fieldUri('item:DateTimeReceived'),
            new Date(query.since).toISOString(),
          ),
        )
      if (query.before !== undefined)
        terms.push(
          compare(
            'IsLessThan',
            fieldUri('item:DateTimeReceived'),
            new Date(query.before).toISOString(),
          ),
        )
      if (query.unseen) terms.push(compare('IsEqualTo', fieldUri('message:IsRead'), 'false'))
      if (query.flagged)
        terms.push(compare('IsEqualTo', extendedUri(PR_FLAG_STATUS, 'Integer'), '2'))
      const restriction = terms.length
        ? `<m:Restriction>${terms.length > 1 ? `<t:And>${terms.join('')}</t:And>` : terms[0]}</m:Restriction>`
        : ''
      return allIds(folder, { restriction })
    },

    async idle(path, onEvent) {
      const folder = await folderIdOf(path)
      let watcher = watchers.get(path)
      if (!watcher) {
        watcher = watch(path, folder)
        watchers.set(path, watcher)
        try {
          await watcher.start()
        } catch (error) {
          watchers.delete(path)
          await watcher.stop().catch(() => {})
          throw error
        }
      }
      watcher.listeners.add(onEvent)
      return async () => {
        watcher.listeners.delete(onEvent)
        if (!watcher.listeners.size && watchers.get(path) === watcher) {
          watchers.delete(path)
          await watcher.stop()
        }
      }
    },

    /**
     * Send and file the copy in Sent. The envelope's recipients that are
     * not in the To or Cc headers are Bcc.
     */
    async send(raw, envelope) {
      if (!envelope.to?.length)
        throw new MailError(E.SEND_REJECTED, 'No recipients', { rejected: [] })
      const visible = headerRecipients(raw)
      const bcc = envelope.to.filter((a) => !visible.has(String(a).toLowerCase()))
      await createFromMime(raw, {
        disposition: 'SendAndSaveCopy',
        folderXml: distinguished('sentitems'),
        bcc,
      })
      return { accepted: [...envelope.to], rejected: [], response: 'sent' }
    },
  }
}
