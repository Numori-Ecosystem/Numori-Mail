/**
 * MailTransport over JMAP (RFC 8620 core, RFC 8621 mail).
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ONE IMPLEMENTATION, ANY PLATFORM
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * JMAP is JSON over HTTPS, so this transport is plain JavaScript shared by
 * every platform. It is handed an `http` object that performs requests; each
 * platform supplies one that can reach any server and verify (or pin) its
 * certificate: Electron's main process (electron/mail/http.js), and the
 * phone apps' native HTTP later. The app page cannot do it itself: its CSP
 * forbids other origins, and mail servers do not send CORS headers.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * MAPPING JMAP ONTO THE CONTRACT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *   • Folders are Mailboxes. A folder's path is its Mailbox id, except the
 *     inbox, which is `INBOX` as on IMAP. Hierarchy comes from `parentId`.
 *   • UIDs are Email ids (strings, not ordered). Positions ("the newest 200,
 *     after skipping 500") come from Email/query sorted by date.
 *   • Flags are keywords: \Seen ↔ $seen, \Flagged ↔ $flagged, and so on.
 *   • Moving changes `mailboxIds`. An email can be in several mailboxes at
 *     once in JMAP; copying adds one, removing destroys the email.
 *   • Raw bytes are blobs: downloaded and uploaded as RFC 822.
 *   • Sending imports the message into Sent and submits it (EmailSubmission),
 *     so the server files the copy (`sendStoresCopy`) and the outbox does not.
 *   • Push is the session's event source: any change to Email or Mailbox
 *     state is passed to the sync engine, which works out what changed.
 *
 * Not yet used: Email/changes. The sync engine compares a folder's full list
 * of ids and keywords on each sync (as for POP3), which is a few requests per
 * thousand messages; asking the server for changes since a state string
 * would make that one request.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { MailError, MAIL_ERROR_CODES as E } from '../errors.js'

const CORE = 'urn:ietf:params:jmap:core'
const MAIL = 'urn:ietf:params:jmap:mail'
const SUBMISSION = 'urn:ietf:params:jmap:submission'

const INBOX = 'INBOX'
const UID_VALIDITY = 'jmap'

/** IMAP flag → JMAP keyword. */
const KEYWORDS = {
  '\\Seen': '$seen',
  '\\Flagged': '$flagged',
  '\\Answered': '$answered',
  '\\Draft': '$draft',
}
const FLAG_OF = Object.fromEntries(Object.entries(KEYWORDS).map(([flag, kw]) => [kw, flag]))

/** JMAP mailbox role → RFC 6154 special use. */
const SPECIAL_USE = {
  inbox: '\\Inbox',
  sent: '\\Sent',
  drafts: '\\Drafts',
  trash: '\\Trash',
  junk: '\\Junk',
  archive: '\\Archive',
  all: '\\All',
}

const ENVELOPE_PROPERTIES = [
  'id',
  'messageId',
  'inReplyTo',
  'references',
  'subject',
  'from',
  'to',
  'cc',
  'replyTo',
  'sentAt',
  'receivedAt',
  'size',
  'keywords',
  'hasAttachment',
  'preview',
  'mailboxIds',
]

const angle = (id) => (id ? `<${String(id).replace(/^<|>$/g, '')}>` : null)
const address = (a) =>
  a ? { name: a.name ?? '', address: String(a.email ?? '').toLowerCase() } : null
const addresses = (list) => (list ?? []).map(address).filter(Boolean)

/** A keyword name for a flag: system flags mapped, others kept if JMAP allows them. */
function keywordOf(flag) {
  if (KEYWORDS[flag]) return KEYWORDS[flag]
  const kw = String(flag).toLowerCase()
  return /^[\x21-\x7e]+$/.test(kw) && !/[()[\]{}%*"\\]/.test(kw) ? kw : null
}

function flagsOf(keywords = {}) {
  const set = Object.keys(keywords).filter((k) => keywords[k])
  return {
    seen: set.includes('$seen'),
    flagged: set.includes('$flagged'),
    answered: set.includes('$answered'),
    draft: set.includes('$draft'),
    keywords: set.filter((k) => !FLAG_OF[k]),
  }
}

/** A JMAP error object (method-level or set-level) as a MailError. */
function errorFrom(error, { notFound = E.MESSAGE_NOT_FOUND } = {}) {
  const type = error?.type ?? 'serverFail'
  const description = error?.description ?? type
  switch (type) {
    case 'notFound':
      return new MailError(notFound, description)
    case 'forbidden':
    case 'accountNotFound':
    case 'accountReadOnly':
      return new MailError(E.AUTH_FAILED, description)
    case 'overQuota':
    case 'tooLarge':
      return new MailError(E.QUOTA_EXCEEDED, description)
    case 'unknownMethod':
    case 'invalidArguments':
    case 'invalidPatch':
    case 'invalidProperties':
    case 'unsupportedFilter':
    case 'unsupportedSort':
      return new MailError(E.PROTOCOL_ERROR, description)
    case 'forbiddenFrom':
    case 'forbiddenToSend':
    case 'invalidEmail':
    case 'tooManyRecipients':
    case 'noRecipients':
    case 'invalidRecipients':
      return new MailError(E.SEND_REJECTED, description)
    default:
      return new MailError(E.SERVER_ERROR, description)
  }
}

/** Fill a URL template from the session ({accountId}, {blobId}, …). */
const fill = (template, values) =>
  template.replace(/\{(\w+)\}/g, (_, key) => encodeURIComponent(values[key] ?? ''))

/**
 * @typedef {object} JmapHttp
 * @property {(request: { method: string, url: string, headers?: object, body?: Uint8Array | string, via?: string }) => Promise<{ status: number, headers: object, body: Uint8Array }>} request
 *   Rejects with a MailError for network and TLS failures. `via` ("host:port")
 *   connects there instead of the URL's host, keeping the URL's name for the
 *   Host header, SNI and the certificate check.
 * @property {(request: { url: string, headers?: object, onData: (text: string) => void, onEnd: (error?: Error) => void, onOpen?: () => void, via?: string }) => () => void} stream
 *   A long-lived GET (server-sent events). `onOpen` when the server accepts
 *   it. Returns a function that stops it.
 */

/**
 * @param {object} config
 * @param {{ sessionUrl: string, username: string }} config.incoming
 * @param {{ method: 'password', password: string } | { method: 'oauth2', accessToken: string }} config.auth
 * @param {object} deps
 * @param {JmapHttp} deps.http
 * @returns {import('../transport.js').MailTransport}
 */
export function createJmapTransport({ incoming, auth }, { http }) {
  const authorization =
    auth.method === 'oauth2'
      ? `Bearer ${auth.accessToken}`
      : `Basic ${base64(`${incoming.username}:${auth.password}`)}`
  const headers = { Authorization: authorization, Accept: 'application/json' }
  const closeHandlers = new Set()

  let session = null
  let accountId = null
  /** Mailbox id ↔ path (the inbox is "INBOX"). */
  let pathOf = new Map()
  let idOf = new Map()
  let roleIds = new Map()
  let maxGet = 500
  let maxCalls = 16
  /**
   * Host name → "host:port" to connect to instead. A self-hosted server
   * reached by its LAN address often hands out URLs with a public name that
   * does not resolve here; requests for such a name go to the address the
   * user gave, which must still prove it is that name (or hold the pinned
   * certificate).
   */
  const via = new Map()
  /** The host the user gave, and its "host:port". */
  let origin = null

  const capabilities = {
    folders: true,
    idle: true,
    orderedUids: false,
    condstore: false,
    move: true,
    search: true,
    append: true,
    send: false,
    manageFolders: false,
    sendStoresCopy: true,
  }

  // ── HTTP ──

  /**
   * A request to a URL the server handed out. If its host cannot be reached
   * and is not the one the user gave, it is tried once at the user's address.
   * Nothing was sent when connecting failed, so the retry is safe.
   */
  async function request(req) {
    const host = new URL(req.url).hostname.toLowerCase()
    try {
      return await http.request({ ...req, via: via.get(host) })
    } catch (error) {
      if (error?.code !== E.CONNECT_FAILED || via.has(host) || !origin || host === origin.host)
        throw error
      const response = await http.request({ ...req, via: origin.address })
      via.set(host, origin.address)
      return response
    }
  }

  async function json(method, url, body) {
    const response = await request({
      method,
      url,
      headers: {
        ...headers,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
    if (response.status === 401 || response.status === 403)
      throw new MailError(E.AUTH_FAILED, 'The server did not accept the credentials')
    if (response.status === 404)
      throw new MailError(E.UNSUPPORTED, 'No JMAP service at this address')
    if (response.status === 429) throw new MailError(E.SERVER_ERROR, 'Too many requests')
    if (response.status >= 500)
      throw new MailError(E.SERVER_ERROR, `Server error ${response.status}`)
    if (response.status < 200 || response.status >= 300)
      throw new MailError(E.PROTOCOL_ERROR, `Unexpected status ${response.status}`)
    try {
      return JSON.parse(new TextDecoder().decode(response.body))
    } catch {
      throw new MailError(E.PROTOCOL_ERROR, 'The server sent something that is not JSON')
    }
  }

  /** Make one JMAP request; returns the method responses by call id. */
  async function api(calls, using = [CORE, MAIL]) {
    if (!session) throw new MailError(E.CONNECTION_LOST, 'Not connected')
    const result = await json('POST', session.apiUrl, {
      using,
      methodCalls: calls.map(([name, args], i) => [name, { accountId, ...args }, String(i)]),
    })
    const byId = new Map(
      (result.methodResponses ?? []).map(([name, args, id]) => [id, { name, args }]),
    )
    return calls.map((_, i) => {
      const r = byId.get(String(i))
      if (!r) throw new MailError(E.PROTOCOL_ERROR, 'Missing method response')
      if (r.name === 'error') throw errorFrom(r.args)
      return r.args
    })
  }

  // ── Mailboxes ──

  async function loadMailboxes() {
    const [{ list }] = await api([
      [
        'Mailbox/get',
        { properties: ['id', 'name', 'parentId', 'role', 'totalEmails', 'unreadEmails'] },
      ],
    ])
    pathOf = new Map()
    idOf = new Map()
    roleIds = new Map()
    for (const m of list) {
      const path = m.role === 'inbox' ? INBOX : m.id
      pathOf.set(m.id, path)
      idOf.set(path, m.id)
      if (m.role) roleIds.set(m.role, m.id)
    }
    return list
  }

  async function mailboxId(path) {
    if (!idOf.has(path)) await loadMailboxes()
    const id = idOf.get(path)
    if (!id) throw new MailError(E.FOLDER_NOT_FOUND, `No mailbox ${path}`)
    return id
  }

  // ── Emails ──

  /** Email/get in chunks the server accepts, several chunks per request. */
  async function getEmails(ids, properties) {
    const calls = []
    for (let i = 0; i < ids.length; i += maxGet)
      calls.push(['Email/get', { ids: ids.slice(i, i + maxGet), properties }])
    const out = []
    for (let i = 0; i < calls.length; i += maxCalls) {
      for (const result of await api(calls.slice(i, i + maxCalls))) out.push(...result.list)
    }
    return out
  }

  /** All email ids in a mailbox, newest first. */
  async function allIds(mailbox, filter = {}) {
    const ids = []
    for (let position = 0; ;) {
      const [result] = await api([
        [
          'Email/query',
          {
            filter: { inMailbox: mailbox, ...filter },
            sort: [{ property: 'receivedAt', isAscending: false }],
            position,
            limit: 1000,
            calculateTotal: true,
          },
        ],
      ])
      ids.push(...result.ids)
      position += result.ids.length
      if (!result.ids.length || (result.total !== undefined && position >= result.total)) return ids
    }
  }

  function toEnvelope(email) {
    return {
      uid: email.id,
      messageId: angle(email.messageId?.[0]),
      inReplyTo: angle(email.inReplyTo?.[0]),
      references: (email.references ?? []).map(angle),
      subject: email.subject ?? '',
      from: address(email.from?.[0]),
      to: addresses(email.to),
      cc: addresses(email.cc),
      replyTo: addresses(email.replyTo),
      date:
        Date.parse(email.sentAt ?? email.receivedAt) || Date.parse(email.receivedAt) || Date.now(),
      size: email.size ?? 0,
      flags: flagsOf(email.keywords),
      hasAttachments: !!email.hasAttachment,
      preview: email.preview ?? '',
      modseq: null,
    }
  }

  /** Apply an Email/set update to many ids; a missing email is MESSAGE_NOT_FOUND. */
  async function update(ids, patch) {
    if (!ids.length) return
    const changes = Object.fromEntries(ids.map((id) => [id, patch]))
    const [result] = await api([['Email/set', { update: changes }]])
    const failed = Object.values(result.notUpdated ?? {})[0]
    if (failed) throw errorFrom(failed)
  }

  async function upload(raw) {
    const url = fill(session.uploadUrl, { accountId })
    const response = await request({
      method: 'POST',
      url,
      headers: { ...headers, 'Content-Type': 'message/rfc822' },
      body: raw,
    })
    if (response.status === 401 || response.status === 403)
      throw new MailError(E.AUTH_FAILED, 'Upload refused')
    if (response.status === 413) throw new MailError(E.QUOTA_EXCEEDED, 'The message is too large')
    if (response.status < 200 || response.status >= 300)
      throw new MailError(E.SERVER_ERROR, `Upload failed (${response.status})`)
    return JSON.parse(new TextDecoder().decode(response.body)).blobId
  }

  async function importEmail(raw, mailbox, keywords, receivedAt) {
    const blobId = await upload(raw)
    const [result] = await api([
      [
        'Email/import',
        {
          emails: {
            m: {
              blobId,
              mailboxIds: { [mailbox]: true },
              keywords,
              ...(receivedAt ? { receivedAt } : {}),
            },
          },
        },
      ],
    ])
    if (result.notCreated?.m) throw errorFrom(result.notCreated.m)
    return result.created.m.id
  }

  // ── Push ──
  let stopStream = null
  const listeners = new Map() // path → Set(callback)
  let retryTimer = null

  /** Resolves once the event stream is live (or has failed, or after a few seconds). */
  let pushReady = Promise.resolve()
  const PUSH_WAIT = 5_000

  function startPush() {
    if (stopStream || !session?.eventSourceUrl) return pushReady
    let ready
    pushReady = new Promise((resolve) => {
      const timer = setTimeout(resolve, PUSH_WAIT)
      ready = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    const url = fill(session.eventSourceUrl, {
      types: 'Email,Mailbox',
      closeafter: 'no',
      ping: '60',
    })
    let buffer = ''
    stopStream = http.stream({
      url,
      via: via.get(new URL(url).hostname.toLowerCase()),
      headers: { ...headers, Accept: 'text/event-stream' },
      onOpen: () => ready(),
      onData: (text) => {
        ready()
        // Lines may end in CRLF; a CR split from its LF is joined next time.
        buffer = (buffer + text).replace(/\r\n/g, '\n')
        let end
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end)
          buffer = buffer.slice(end + 2)
          const data = block
            .split('\n')
            .filter((l) => l.startsWith('data:'))
            .map((l) => l.slice(5).trim())
            .join('')
          if (!/^event:\s*state/m.test(block) && !data.includes('StateChange')) continue
          let changed
          try {
            changed = JSON.parse(data).changed?.[accountId] ?? null
          } catch {
            continue
          }
          if (!changed) continue
          const type = changed.Mailbox ? 'folders' : 'exists'
          for (const [path, set] of listeners)
            for (const cb of set) cb({ type: changed.Email ? 'exists' : type, path })
        }
      },
      // A dropped event stream is reopened quietly: push is an optimisation,
      // the engine's periodic refresh is the guarantee.
      onEnd: () => {
        ready()
        stopStream = null
        if (listeners.size) retryTimer = setTimeout(startPush, 5_000)
      },
    })
    return pushReady
  }

  function stopPush() {
    clearTimeout(retryTimer)
    stopStream?.()
    stopStream = null
  }

  return {
    capabilities,

    async connect() {
      if (session) return
      let url = incoming.sessionUrl
      if (!/^https:\/\//i.test(url ?? ''))
        throw new MailError(E.PROTOCOL_ERROR, 'The JMAP address must start with https://')
      const given = new URL(url)
      origin = {
        host: given.hostname.toLowerCase(),
        address: `${given.hostname}:${given.port || 443}`,
      }
      // Follow a few redirects (/.well-known/jmap → the session), HTTPS only.
      let response
      for (let hops = 0; ; hops++) {
        response = await request({ method: 'GET', url, headers })
        if (
          response.status >= 300 &&
          response.status < 400 &&
          response.headers.location &&
          hops < 4
        ) {
          url = new URL(response.headers.location, url).href
          if (!url.startsWith('https://'))
            throw new MailError(E.TLS_ERROR, 'The server redirected to an unencrypted address')
          continue
        }
        break
      }
      if (response.status === 401 || response.status === 403)
        throw new MailError(E.AUTH_FAILED, 'The server did not accept the credentials')
      if (response.status < 200 || response.status >= 300)
        throw new MailError(E.UNSUPPORTED, `No JMAP session (${response.status})`)
      let data
      try {
        data = JSON.parse(new TextDecoder().decode(response.body))
      } catch {
        throw new MailError(E.PROTOCOL_ERROR, 'The JMAP session is not JSON')
      }
      if (!data.capabilities?.[MAIL])
        throw new MailError(E.UNSUPPORTED, 'This JMAP server offers no mail')
      for (const key of ['apiUrl', 'downloadUrl', 'uploadUrl']) {
        if (!/^https:\/\//i.test(data[key] ?? ''))
          throw new MailError(E.PROTOCOL_ERROR, `The server's ${key} is not an https:// address`)
      }
      if (data.eventSourceUrl && !/^https:\/\//i.test(data.eventSourceUrl))
        delete data.eventSourceUrl
      session = data
      accountId = data.primaryAccounts?.[MAIL]
      if (!accountId) throw new MailError(E.UNSUPPORTED, 'No mail account in this JMAP session')
      maxGet = Math.max(1, Math.min(500, data.capabilities[CORE]?.maxObjectsInGet ?? 500))
      maxCalls = Math.max(1, Math.min(16, data.capabilities[CORE]?.maxCallsInRequest ?? 16))
      capabilities.send =
        !!data.capabilities[SUBMISSION] &&
        !!data.accounts?.[accountId]?.accountCapabilities?.[SUBMISSION]
      capabilities.idle = !!data.eventSourceUrl
      await loadMailboxes()
    },

    async close() {
      stopPush()
      listeners.clear()
      session = null
      http.close?.()
    },

    onClose(callback) {
      closeHandlers.add(callback)
      return () => closeHandlers.delete(callback)
    },

    /** The account can send: JMAP submission is offered. Used by account setup. */
    async verifyOutgoing() {
      if (!session) throw new MailError(E.CONNECTION_LOST, 'Not connected')
      if (!capabilities.send)
        throw new MailError(E.UNSUPPORTED, 'This JMAP server does not offer sending')
    },

    async listFolders() {
      const list = await loadMailboxes()
      return list.map((m) => ({
        path: pathOf.get(m.id),
        name: m.name,
        delimiter: '',
        parentPath: m.parentId ? (pathOf.get(m.parentId) ?? null) : null,
        specialUse: SPECIAL_USE[m.role] ? [SPECIAL_USE[m.role]] : [],
        selectable: true,
      }))
    },

    async status(path) {
      const id = await mailboxId(path)
      const [result] = await api([
        ['Mailbox/get', { ids: [id], properties: ['totalEmails', 'unreadEmails'] }],
      ])
      const m = result.list[0]
      if (!m) throw new MailError(E.FOLDER_NOT_FOUND, `No mailbox ${path}`)
      return {
        uidValidity: UID_VALIDITY,
        uidNext: null,
        messages: m.totalEmails,
        unseen: m.unreadEmails,
        highestModseq: null,
      }
    },

    async fetchEnvelopes(path, query = {}) {
      const mailbox = await mailboxId(path)
      let ids
      if (query.uids) ids = query.uids.map(String)
      else if (query.last !== undefined) {
        const [result] = await api([
          [
            'Email/query',
            {
              filter: { inMailbox: mailbox },
              sort: [{ property: 'receivedAt', isAscending: false }],
              position: query.skip ?? 0,
              limit: query.last,
            },
          ],
        ])
        ids = result.ids
      } else ids = await allIds(mailbox)
      if (!ids.length) return []
      const emails = await getEmails(ids, ENVELOPE_PROPERTIES)
      return emails.filter((e) => e.mailboxIds?.[mailbox]).map(toEnvelope)
    },

    async fetchFlags(path, query = {}) {
      const mailbox = await mailboxId(path)
      // The whole folder is listed oldest first, as the contract asks.
      const ids = query.uids ? query.uids.map(String) : (await allIds(mailbox)).reverse()
      if (!ids.length) return []
      const emails = await getEmails(ids, ['id', 'keywords', 'mailboxIds'])
      return emails
        .filter((e) => e.mailboxIds?.[mailbox])
        .map((e) => ({ uid: e.id, flags: flagsOf(e.keywords), modseq: null }))
    },

    async fetchRaw(path, uid) {
      await mailboxId(path)
      const [result] = await api([['Email/get', { ids: [String(uid)], properties: ['blobId'] }]])
      const email = result.list[0]
      if (!email) throw new MailError(E.MESSAGE_NOT_FOUND, `No message ${uid}`)
      const url = fill(session.downloadUrl, {
        accountId,
        blobId: email.blobId,
        name: 'message.eml',
        type: 'message/rfc822',
      })
      const response = await request({
        method: 'GET',
        url,
        headers: { ...headers, Accept: 'message/rfc822' },
      })
      if (response.status === 404) throw new MailError(E.MESSAGE_NOT_FOUND, `No message ${uid}`)
      if (response.status < 200 || response.status >= 300)
        throw new MailError(E.SERVER_ERROR, `Download failed (${response.status})`)
      return new Uint8Array(response.body)
    },

    async setFlags(path, uids, { add = [], remove = [] } = {}) {
      await mailboxId(path)
      const patch = {}
      for (const flag of add) {
        const kw = keywordOf(flag)
        if (kw) patch[`keywords/${kw}`] = true
      }
      for (const flag of remove) {
        const kw = keywordOf(flag)
        if (kw) patch[`keywords/${kw}`] = null
      }
      if (Object.keys(patch).length) await update(uids.map(String), patch)
    },

    async move(path, uids, destination) {
      const [from, to] = await Promise.all([mailboxId(path), mailboxId(destination)])
      if (from === to) return
      await update(uids.map(String), { [`mailboxIds/${from}`]: null, [`mailboxIds/${to}`]: true })
    },

    async copy(path, uids, destination) {
      await mailboxId(path)
      const to = await mailboxId(destination)
      await update(uids.map(String), { [`mailboxIds/${to}`]: true })
    },

    async remove(path, uids) {
      await mailboxId(path)
      if (!uids.length) return
      const [result] = await api([['Email/set', { destroy: uids.map(String) }]])
      const failed = Object.values(result.notDestroyed ?? {}).find((e) => e.type !== 'notFound')
      if (failed) throw errorFrom(failed)
    },

    async append(path, raw, { flags = [], date } = {}) {
      const mailbox = await mailboxId(path)
      const keywords = Object.fromEntries(
        flags
          .map(keywordOf)
          .filter(Boolean)
          .map((k) => [k, true]),
      )
      const id = await importEmail(
        raw,
        mailbox,
        keywords,
        date ? new Date(date).toISOString() : undefined,
      )
      return { uid: id }
    },

    async search(path, query = {}) {
      const mailbox = await mailboxId(path)
      const filter = {}
      if (query.text) filter.text = query.text
      if (query.from) filter.from = query.from
      if (query.to) filter.to = query.to
      if (query.subject) filter.subject = query.subject
      if (query.since !== undefined) filter.after = new Date(query.since).toISOString()
      if (query.before !== undefined) filter.before = new Date(query.before).toISOString()
      if (query.unseen) filter.notKeyword = '$seen'
      if (query.flagged) filter.hasKeyword = '$flagged'
      return allIds(mailbox, filter)
    },

    async idle(path, onEvent) {
      if (!capabilities.idle) throw new MailError(E.UNSUPPORTED, 'This JMAP server offers no push')
      if (!listeners.has(path)) listeners.set(path, new Set())
      listeners.get(path).add(onEvent)
      // As IMAP's IDLE does, return once the server is listening, so a change
      // made right after is not missed.
      await startPush()
      return async () => {
        listeners.get(path)?.delete(onEvent)
        if (!listeners.get(path)?.size) listeners.delete(path)
        if (!listeners.size) stopPush()
      }
    },

    /**
     * Import the message into Sent and submit it. Recipients come from the
     * envelope (so Bcc works); the server files the sent copy itself.
     */
    async send(raw, envelope) {
      if (!envelope.to?.length)
        throw new MailError(E.SEND_REJECTED, 'No recipients', { rejected: [] })
      if (!capabilities.send)
        throw new MailError(E.UNSUPPORTED, 'This JMAP server does not offer sending')
      const using = [CORE, MAIL, SUBMISSION]
      const [{ list: identities }] = await api([['Identity/get', {}]], using)
      const from = String(envelope.from).toLowerCase()
      const identity =
        identities.find((i) => String(i.email).toLowerCase() === from) ??
        identities.find(
          (i) => String(i.email).startsWith('*@') && from.endsWith(String(i.email).slice(1)),
        ) ??
        null
      if (!identity)
        throw new MailError(E.SEND_REJECTED, `This account cannot send as ${envelope.from}`, {
          rejected: envelope.to,
        })
      const folder = roleIds.get('sent') ?? roleIds.get('drafts') ?? idOf.get(INBOX)
      const emailId = await importEmail(raw, folder, { $seen: true })
      const [result] = await api(
        [
          [
            'EmailSubmission/set',
            {
              create: {
                s: {
                  identityId: identity.id,
                  emailId,
                  envelope: {
                    mailFrom: { email: envelope.from },
                    rcptTo: envelope.to.map((email) => ({ email })),
                  },
                },
              },
            },
          ],
        ],
        using,
      )
      if (result.notCreated?.s) {
        // Not sent: do not leave a copy in Sent that looks as if it was.
        await api([['Email/set', { destroy: [emailId] }]]).catch(() => {})
        throw errorFrom(result.notCreated.s)
      }
      return { accepted: [...envelope.to], rejected: [], response: 'accepted for delivery' }
    },
  }
}

function base64(text) {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary)
}
