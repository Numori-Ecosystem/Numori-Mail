/**
 * The MailTransport contract.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ONE INTERFACE, SEVERAL IMPLEMENTATIONS
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Mail protocols cannot be spoken from a WebView, so each platform has its own
 * implementation of the network part:
 *
 *   • Electron   — imapflow, nodemailer and a POP3 client in the main process,
 *                  reached over an allowlisted IPC bridge.
 *   • Android/iOS — the Rust mail core, reached through Capacitor plugins.
 *   • JMAP, EWS  — HTTP protocols, implemented once in JavaScript.
 *   • mock       — in memory, for development and the contract tests.
 *
 * All of them implement this one contract, and all of them must pass the same
 * test suite (app/mail/__tests__/contract.js). Everything above the transport
 * — MIME parsing, OpenPGP, S/MIME, the cache, sync, the UI — is shared
 * JavaScript, which is why transports exchange RAW RFC 822 BYTES for message
 * content and never parse or compose messages themselves.
 *
 * A transport is one authenticated session with one account. It is created by
 * `createTransport(account)` (app/mail/transports/index.js), connected once,
 * and reused; the sync engine reconnects after a CONNECTION_LOST.
 *
 * Folder paths are the server's own paths (`INBOX`, `INBOX.Sent`,
 * `[Gmail]/Sent Mail`). UIDs are numbers for IMAP and strings for POP3 (UIDL),
 * JMAP and EWS; the sync engine treats them as opaque and only compares them
 * when `capabilities.orderedUids` is true.
 *
 * Every method rejects with a MailError (app/mail/errors.js).
 * ═══════════════════════════════════════════════════════════════════════════
 */

/**
 * @typedef {object} TransportCapabilities
 * @property {boolean} folders      More than one folder (false for POP3).
 * @property {boolean} idle         `idle()` delivers push events.
 * @property {boolean} orderedUids  UIDs are ascending integers, so "newer than
 *   UID n" is meaningful (IMAP). False for POP3, JMAP and EWS.
 * @property {boolean} condstore    `fetchFlags` honours `changedSince`.
 * @property {boolean} move         Server-side move (otherwise copy + delete).
 * @property {boolean} search       Server-side search.
 * @property {boolean} append       Can store messages (Drafts, Sent).
 * @property {boolean} send         Can send (SMTP, JMAP submission, EWS).
 * @property {boolean} manageFolders Create, rename and delete folders.
 * @property {boolean} [serverFlags] The server stores read/flagged state
 *   (default true). False for POP3: flags then live only in the local cache,
 *   sync never overwrites them, and unread counts are counted locally.
 * @property {boolean} [sendStoresCopy] `send()` files the sent copy itself
 *   (JMAP submission, EWS), so the outbox does not append one to Sent.
 * @property {boolean} [exactRaw] `fetchRaw` returns the bytes that were
 *   stored (default true). False for EWS: Exchange writes MIME out again
 *   from its own format, so headers may be re-encoded or reordered.
 */

/**
 * @typedef {object} RemoteFolder
 * @property {string} path
 * @property {string} name        Last path segment, decoded for display.
 * @property {string} delimiter   Hierarchy delimiter ('' when flat).
 * @property {string | null} [parentPath] The parent folder, when the protocol
 *   says so directly (JMAP `parentId`); otherwise derived from the delimiter.
 * @property {string[]} specialUse e.g. `['\\Sent']` (RFC 6154).
 * @property {boolean} selectable False for \Noselect parents.
 */

/**
 * @typedef {object} FolderStatus
 * @property {string | number} uidValidity Changes when cached UIDs become invalid.
 * @property {number | null} uidNext   Next UID the server will assign (IMAP).
 * @property {number} messages
 * @property {number} unseen
 * @property {string | null} highestModseq CONDSTORE mod-sequence, as a string
 *   because it can exceed Number.MAX_SAFE_INTEGER.
 */

/**
 * @typedef {object} Address
 * @property {string} name
 * @property {string} address
 */

/**
 * @typedef {object} MessageFlags
 * @property {boolean} seen
 * @property {boolean} flagged
 * @property {boolean} answered
 * @property {boolean} draft
 * @property {string[]} keywords Other flags and keywords, e.g. `$Forwarded`.
 */

/**
 * @typedef {object} Envelope
 * @property {string | number} uid
 * @property {string | null} messageId
 * @property {string | null} inReplyTo
 * @property {string[]} references
 * @property {string} subject
 * @property {Address | null} from
 * @property {Address[]} to
 * @property {Address[]} cc
 * @property {Address[]} replyTo
 * @property {number} date     Epoch ms: the Date header, or internal date if absent.
 * @property {number} size     Bytes.
 * @property {MessageFlags} flags
 * @property {boolean} hasAttachments
 * @property {string} [preview] Up to ~200 characters of body text, when the
 *   transport can get it cheaply (JMAP always can).
 * @property {string | null} [modseq]
 */

/**
 * @typedef {object} EnvelopeQuery
 * One of:
 * @property {Array<string | number>} [uids] Exactly these messages.
 * @property {number} [last]   The newest `last` messages.
 * @property {number} [skip]   With `last`: leave out the newest `skip` first,
 *   to page backwards through a folder ("the 200 before the newest 500").
 *   Positional, so it works on every protocol.
 * @property {number} [after]  UIDs greater than this (requires orderedUids).
 */

/**
 * @typedef {object} FlagState
 * @property {string | number} uid
 * @property {MessageFlags} flags
 * @property {string | null} [modseq]
 */

/**
 * @typedef {object} SearchQuery
 * All given fields must match.
 * @property {string} [text]  Anywhere in headers or body.
 * @property {string} [from]
 * @property {string} [to]
 * @property {string} [subject]
 * @property {number} [since]  Epoch ms, inclusive.
 * @property {number} [before] Epoch ms, exclusive.
 * @property {boolean} [unseen]
 * @property {boolean} [flagged]
 */

/**
 * @typedef {object} IdleEvent
 * @property {'exists' | 'expunge' | 'flags' | 'folders'} type
 *   `exists`: new mail; `expunge`: messages removed; `flags`: flags changed;
 *   `folders`: the folder list changed.
 * @property {string} [path]
 * @property {Array<string | number>} [uids]
 */

/**
 * @typedef {object} SendResult
 * @property {string[]} accepted
 * @property {string[]} rejected
 * @property {string} [response] Server response line, for logs.
 */

/**
 * @typedef {object} MailTransport
 * @property {TransportCapabilities} capabilities
 * @property {() => Promise<void>} connect Authenticate. Idempotent.
 * @property {() => Promise<void>} close
 * @property {() => Promise<RemoteFolder[]>} listFolders
 * @property {(path: string) => Promise<FolderStatus>} status
 * @property {(path: string, query: EnvelopeQuery) => Promise<Envelope[]>} fetchEnvelopes
 *   Newest first is NOT guaranteed; callers sort.
 * @property {(path: string, query: { uids?: Array<string|number>, changedSince?: string }) => Promise<FlagState[]>} fetchFlags
 *   With `uids`, messages missing from the result no longer exist. With
 *   neither, every message in the folder, oldest first.
 * @property {(path: string, uid: string | number) => Promise<Uint8Array>} fetchRaw
 * @property {(path: string, uids: Array<string|number>, change: { add?: string[], remove?: string[] }) => Promise<void>} setFlags
 *   Flag names are IMAP-style: `\\Seen`, `\\Flagged`, `\\Answered`, `\\Draft`,
 *   or keywords such as `$Forwarded`.
 * @property {(path: string, uids: Array<string|number>, destination: string) => Promise<void>} move
 * @property {(path: string, uids: Array<string|number>, destination: string) => Promise<void>} copy
 * @property {(path: string, uids: Array<string|number>) => Promise<void>} remove
 *   Permanently remove (IMAP: \Deleted + UID EXPUNGE). Moving to Bin is `move`.
 * @property {(path: string, raw: Uint8Array, options?: { flags?: string[], date?: number }) => Promise<{ uid: string | number | null }>} append
 * @property {(path: string, query: SearchQuery) => Promise<Array<string|number>>} search
 * @property {(path: string, onEvent: (event: IdleEvent) => void) => Promise<() => Promise<void>>} idle
 *   Start listening; resolves to a function that stops.
 * @property {(raw: Uint8Array, envelope: { from: string, to: string[] }) => Promise<SendResult>} send
 * @property {(callback: (error: Error) => void) => () => void} onClose
 *   Called once if the connection ends without `close()` being called (a
 *   dropped socket, a server shutdown). Returns an unsubscribe function. The
 *   sync engine reconnects on it, so a session that dies while idling is
 *   noticed immediately rather than at the next operation.
 * @property {(path: string) => Promise<void>} [createFolder]
 * @property {(path: string, newPath: string) => Promise<void>} [renameFolder]
 * @property {(path: string) => Promise<void>} [deleteFolder]
 */

/** Standard IMAP system flags, and the MessageFlags field each maps to. */
export const SYSTEM_FLAGS = {
  '\\Seen': 'seen',
  '\\Flagged': 'flagged',
  '\\Answered': 'answered',
  '\\Draft': 'draft',
}

/**
 * Convert a list of IMAP flag strings into MessageFlags.
 * @param {Iterable<string>} list
 * @returns {MessageFlags}
 */
export function flagsFromList(list) {
  const flags = { seen: false, flagged: false, answered: false, draft: false, keywords: [] }
  for (const flag of list) {
    const key = SYSTEM_FLAGS[flag] ?? SYSTEM_FLAGS[normaliseFlag(flag)]
    if (key) flags[key] = true
    else if (flag !== '\\Recent' && flag !== '\\Deleted') flags.keywords.push(flag)
  }
  return flags
}

/**
 * Convert MessageFlags back into IMAP flag strings.
 * @param {MessageFlags} flags
 * @returns {string[]}
 */
export function flagsToList(flags) {
  const list = Object.entries(SYSTEM_FLAGS)
    .filter(([, key]) => flags[key])
    .map(([flag]) => flag)
  return [...list, ...(flags.keywords ?? [])]
}

/** `\seen` → `\Seen`: servers vary in case; IMAP flags are case-insensitive. */
function normaliseFlag(flag) {
  const lower = String(flag).toLowerCase()
  return Object.keys(SYSTEM_FLAGS).find((f) => f.toLowerCase() === lower) ?? flag
}

/** Every method a transport must provide, for validation. */
export const REQUIRED_METHODS = [
  'connect',
  'close',
  'listFolders',
  'status',
  'fetchEnvelopes',
  'fetchFlags',
  'fetchRaw',
  'setFlags',
  'move',
  'copy',
  'remove',
  'append',
  'search',
  'idle',
  'send',
  'onClose',
]

/**
 * Throw early if an object does not look like a MailTransport.
 * @param {object} transport
 * @returns {MailTransport}
 */
export function assertTransport(transport) {
  const missing = REQUIRED_METHODS.filter((m) => typeof transport?.[m] !== 'function')
  if (missing.length) throw new TypeError(`Transport is missing: ${missing.join(', ')}`)
  if (!transport.capabilities) throw new TypeError('Transport has no capabilities')
  return transport
}
