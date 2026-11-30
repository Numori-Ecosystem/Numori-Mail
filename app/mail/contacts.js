/**
 * Recipient suggestions.
 *
 * Two sources, both on the device:
 *   • the `contacts` table — everyone you have written to, with how often and
 *     how recently;
 *   • the senders of recent mail, so someone who wrote to you can be answered
 *     in a new message without first replying once.
 *
 * People you write to rank above people who only wrote to you, and within
 * each, frequency and recency decide. Nothing leaves the device.
 */

/**
 * Record that these addresses were written to.
 *
 * @param {import('dexie').Dexie} db
 * @param {Array<{ name?: string, address: string }>} list
 * @param {object} [options]
 * @param {number} [options.now]
 */
export function rememberContacts(db, list, { now = Date.now() } = {}) {
  return db.transaction('rw', db.contacts, async () => {
    for (const entry of list) {
      const address = String(entry.address ?? '').toLowerCase()
      if (!address) continue
      const existing = await db.contacts.get(address)
      await db.contacts.put({
        address,
        name: entry.name || existing?.name || '',
        count: (existing?.count ?? 0) + 1,
        lastUsed: now,
      })
    }
  })
}

/**
 * Senders of recent mail, most frequent first.
 *
 * @param {import('dexie').Dexie} db
 * @param {object} [options]
 * @param {number} [options.scan] How many recent messages to look at.
 * @param {Set<string>} [options.exclude] Your own addresses.
 * @returns {Promise<Array<{ address: string, name: string, count: number, lastUsed: number }>>}
 */
export async function recentCorrespondents(db, { scan = 3000, exclude = new Set() } = {}) {
  const rows = await db.messages.orderBy('date').reverse().limit(scan).toArray()
  const byAddress = new Map()
  for (const m of rows) {
    const address = m.from?.address?.toLowerCase()
    if (!address || exclude.has(address) || /no-?reply|mailer-daemon|postmaster/i.test(address))
      continue
    const entry = byAddress.get(address) ?? {
      address,
      name: m.from.name || '',
      count: 0,
      lastUsed: 0,
    }
    entry.count++
    entry.lastUsed = Math.max(entry.lastUsed, m.date)
    if (!entry.name && m.from.name) entry.name = m.from.name
    byAddress.set(address, entry)
  }
  return [...byAddress.values()]
}

/** How well an entry matches the query: 3 starts the address, 2 starts a word of the name, 1 contains it, 0 none. */
function matchScore(entry, q) {
  const address = entry.address
  const name = (entry.name ?? '').toLowerCase()
  if (address.startsWith(q)) return 3
  if (name.split(/[\s.,'"-]+/).some((word) => word.startsWith(q))) return 2
  if (address.includes(q) || name.includes(q)) return 1
  return 0
}

/**
 * Suggestions for typed text.
 *
 * @param {Array<object>} contacts From the `contacts` table.
 * @param {Array<object>} correspondents From `recentCorrespondents`.
 * @param {string} text
 * @param {object} [options]
 * @param {number} [options.limit]
 * @param {Set<string>} [options.exclude] Addresses already chosen.
 * @returns {Array<{ name: string, address: string }>}
 */
export function suggestContacts(
  contacts,
  correspondents,
  text,
  { limit = 8, exclude = new Set() } = {},
) {
  const q = String(text ?? '')
    .trim()
    .toLowerCase()
  if (!q) return []
  const scored = new Map()
  const consider = (entry, written) => {
    if (exclude.has(entry.address)) return
    const score = matchScore(entry, q)
    if (!score) return
    const previous = scored.get(entry.address)
    const rank = [score, written ? 1 : 0, entry.count ?? 0, entry.lastUsed ?? 0]
    if (!previous || compare(rank, previous.rank) > 0) {
      scored.set(entry.address, {
        entry: { name: entry.name || previous?.entry.name || '', address: entry.address },
        rank,
      })
    }
  }
  for (const c of contacts) consider(c, true)
  for (const c of correspondents) consider(c, false)
  return [...scored.values()]
    .sort((a, b) => compare(b.rank, a.rank))
    .slice(0, limit)
    .map((s) => s.entry)
}

function compare(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}
