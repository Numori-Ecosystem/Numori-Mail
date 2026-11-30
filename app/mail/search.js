/**
 * Search: the query language, matching against the local cache, and the
 * criteria sent to a server.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * LOCAL FIRST, SERVER ON REQUEST
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Results come from the device as you type: subject, people, the preview, and
 * the full text of every message whose body has been downloaded. Nothing is
 * sent anywhere for that.
 *
 * Mail that is not cached (older than what has been synced, or bodies never
 * opened) is found by asking the servers, which the user does with one click.
 * Their matches are added to the cache, so they behave like any other message
 * and show up in later local searches too.
 *
 * Query language (words are ANDed; quotes keep a phrase together):
 *
 *   invoice from:ana            "quarterly report"      subject:budget
 *   to:sam   has:attachment     is:unread  is:flagged   is:read
 *   before:2026-03-01   after:2026-01-15   in:sent  (inbox, sent, drafts,
 *   archive, junk, trash, or a folder name)   -word excludes a word
 *
 * Everything is accent- and case-insensitive: "jose" finds "José".
 * ═══════════════════════════════════════════════════════════════════════════
 */

const ROLES = new Set(['inbox', 'sent', 'drafts', 'archive', 'junk', 'trash'])

/** Lower case without accents, for comparisons. */
export const fold = (text) =>
  String(text ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()

/** Split a query into tokens, keeping "quoted phrases" and op:"quoted values". */
function tokenize(input) {
  const tokens = []
  const re = /(-?)(?:(\w+):)?(?:"([^"]*)"?|(\S+))/g
  let m
  while ((m = re.exec(input))) {
    const [, minus, op, quoted, bare] = m
    const value = quoted ?? bare ?? ''
    if (!op && !value) continue
    tokens.push({
      negate: !!minus,
      op: op?.toLowerCase() ?? null,
      value,
      phrase: quoted !== undefined,
    })
  }
  return tokens
}

/** A date like 2026-03-01 (local midnight), or null. */
function parseDate(value) {
  const m = String(value).match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  if (!m) return null
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(date.getTime()) ? null : date.getTime()
}

/**
 * @typedef {object} SearchQuery
 * @property {string[]} text Words or phrases that must all appear (folded).
 * @property {string[]} exclude Words that must not appear (folded).
 * @property {string[]} from
 * @property {string[]} to
 * @property {string[]} subject
 * @property {boolean | null} unread
 * @property {boolean | null} flagged
 * @property {boolean} attachment
 * @property {number | null} before Epoch ms (exclusive).
 * @property {number | null} after Epoch ms (inclusive).
 * @property {string | null} folder A role or a folder name (folded).
 */

/**
 * Parse what the user typed. Unknown operators are searched as plain text, so
 * "re:lunch" still finds something.
 *
 * @param {string} input
 * @returns {SearchQuery}
 */
export function parseQuery(input) {
  const q = {
    text: [],
    exclude: [],
    from: [],
    to: [],
    subject: [],
    unread: null,
    flagged: null,
    attachment: false,
    before: null,
    after: null,
    folder: null,
  }
  for (const { negate, op, value, phrase } of tokenize(String(input ?? ''))) {
    const v = fold(value)
    if (!op) {
      if (!v) continue
      ;(negate ? q.exclude : q.text).push(v)
      continue
    }
    switch (op) {
      case 'from':
      case 'to':
      case 'subject':
        if (v) q[op].push(v)
        break
      case 'cc':
        if (v) q.to.push(v)
        break
      case 'is':
        if (v === 'unread') q.unread = !negate
        else if (v === 'read') q.unread = negate
        else if (v === 'flagged' || v === 'starred') q.flagged = !negate
        else q.text.push(fold(`${op}:${value}`))
        break
      case 'has':
        if (v === 'attachment' || v === 'attachments') q.attachment = true
        else q.text.push(fold(`${op}:${value}`))
        break
      case 'before':
      case 'after': {
        const date = parseDate(value)
        if (date === null) q.text.push(fold(`${op}:${value}`))
        else if (op === 'before') q.before = date
        else q.after = date
        break
      }
      case 'in':
        if (v) q.folder = v
        break
      default:
        // Not an operator after all ("re:lunch", a time "10:30").
        if (v || phrase) q.text.push(fold(`${op}:${value}`))
    }
  }
  return q
}

/** Whether the query asks for anything at all. */
export const isEmptyQuery = (q) =>
  !q.text.length &&
  !q.exclude.length &&
  !q.from.length &&
  !q.to.length &&
  !q.subject.length &&
  q.unread === null &&
  q.flagged === null &&
  !q.attachment &&
  q.before === null &&
  q.after === null &&
  !q.folder

const people = (list) => (list ?? []).map((a) => `${a.name ?? ''} <${a.address ?? ''}>`).join(' ')

/**
 * Whether a cached message matches. `bodyText` is the folded text of its
 * downloaded body, when there is one.
 *
 * @param {object} message A `messages` row.
 * @param {SearchQuery} q
 * @param {string} [bodyText]
 */
export function matches(message, q, bodyText = '') {
  if (q.unread !== null && !!message.unread !== q.unread) return false
  if (q.flagged !== null && !!message.flagged !== q.flagged) return false
  if (q.attachment && !message.hasAttachments) return false
  if (q.before !== null && message.date >= q.before) return false
  if (q.after !== null && message.date < q.after) return false

  const subject = fold(message.subject)
  const from = fold(people([message.from].filter(Boolean)))
  const to = fold(people([...(message.to ?? []), ...(message.cc ?? [])]))
  if (!q.from.every((v) => from.includes(v))) return false
  if (!q.to.every((v) => to.includes(v))) return false
  if (!q.subject.every((v) => subject.includes(v))) return false

  if (!q.text.length && !q.exclude.length) return true
  const haystack = `${subject}\n${from}\n${to}\n${fold(message.snippet)}\n${bodyText}`
  return q.text.every((v) => haystack.includes(v)) && !q.exclude.some((v) => haystack.includes(v))
}

/** Folders a query looks in: its `in:` folder, else everything but Trash and Junk. */
export function foldersFor(q, folders, { folderId = null } = {}) {
  if (folderId) return folders.filter((f) => f.id === folderId)
  if (q.folder) {
    if (ROLES.has(q.folder)) return folders.filter((f) => f.role === q.folder)
    return folders.filter((f) => fold(f.name) === q.folder || fold(f.path) === q.folder)
  }
  return folders.filter((f) => f.role !== 'trash' && f.role !== 'junk')
}

/**
 * Search the cache, newest first.
 *
 * Envelope fields are checked for every message; downloaded bodies are
 * scanned only when the query has free text, and only for messages the
 * envelope did not already settle.
 *
 * @param {import('dexie').Dexie} db
 * @param {SearchQuery} q
 * @param {object} [options]
 * @param {string | null} [options.folderId] Limit to one folder.
 * @param {number} [options.limit]
 * @param {string[]} [options.include] Message ids the servers matched; kept
 *   even when the cache cannot confirm the match (the server searched text
 *   this device never downloaded).
 * @returns {Promise<object[]>}
 */
export async function searchLocal(db, q, { folderId = null, limit = 500, include = [] } = {}) {
  const folders = foldersFor(q, await db.folders.toArray(), { folderId })
  if (!folders.length) return []
  const allowed = new Set(folders.map((f) => f.id))
  const rows = await db.messages
    .where('folderId')
    .anyOf([...allowed])
    .toArray()
  const forced = new Set(include)
  const hits = []
  const undecided = []
  const hasText = q.text.length > 0 || q.exclude.length > 0
  for (const m of rows) {
    if (forced.has(m.id) || matches(m, q)) hits.push(m)
    else if (hasText && matches(m, { ...q, text: [], exclude: [] })) undecided.push(m)
  }
  if (undecided.length) {
    const bodies = await db.bodies.bulkGet(undecided.map((m) => m.id))
    undecided.forEach((m, i) => {
      const body = bodies[i]
      if (body && matches(m, q, fold(body.text || stripTags(body.html)))) hits.push(m)
    })
  }
  return hits.sort((a, b) => b.date - a.date || (a.id < b.id ? 1 : -1)).slice(0, limit)
}

const stripTags = (html) => String(html ?? '').replace(/<style[\s\S]*?<\/style>|<[^>]+>/gi, ' ')

/**
 * Criteria for a server search (the transport's `search`).
 *
 * A server takes one text criterion per search, matched as one string, so
 * each word or phrase is a separate search and the results are intersected
 * (see the engine's `searchServer`): "invoice march" finds messages with both
 * words, anywhere. Exclusions are applied on the device afterwards.
 *
 * @param {SearchQuery} q
 * @param {string} raw What the user typed, for the original spelling of free text.
 * @returns {{ criteria: object, texts: string[] }}
 */
export function serverCriteria(q, raw = '') {
  const criteria = {}
  const texts = tokenize(raw)
    .filter((t) => !t.negate && t.value && (!t.op || !KNOWN_OPS.has(t.op)))
    .map((t) => (t.op ? `${t.op}:${t.value}` : t.value))
  if (q.from.length) criteria.from = originalOf(raw, 'from') ?? q.from[0]
  if (q.to.length) criteria.to = originalOf(raw, 'to') ?? q.to[0]
  if (q.subject.length) criteria.subject = originalOf(raw, 'subject') ?? q.subject[0]
  if (q.unread === true) criteria.unseen = true
  if (q.flagged === true) criteria.flagged = true
  if (q.after !== null) criteria.since = q.after
  if (q.before !== null) criteria.before = q.before
  return { criteria, texts }
}

/** Operators the parser understands (anything else is searched as text). */
const KNOWN_OPS = new Set(['from', 'to', 'cc', 'subject', 'is', 'has', 'before', 'after', 'in'])

const originalOf = (raw, op) => tokenize(raw).find((t) => t.op === op && !t.negate)?.value ?? null
