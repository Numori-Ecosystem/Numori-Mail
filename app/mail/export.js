/**
 * Taking mail out: one message as an .eml file, or a whole folder as an mbox.
 *
 * Messages are exported as the server has them, byte for byte (an encrypted
 * message stays encrypted), so any mail program can import them and
 * signatures still verify.
 *
 * mbox is the "mboxrd" form (the one Thunderbird, Apple Mail and mutt read):
 * each message starts with a `From ` line giving its sender and date, lines
 * of the message that start with `From ` (after any number of `>`) get one
 * more `>`, line breaks are LF, and a blank line ends each message. A
 * folder is exported in full: older messages not on this device yet are
 * listed first, and bodies not downloaded are fetched without being kept.
 */
import { bytesToBinary, binaryToBytes } from './mime/raw.js'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad = (n) => String(n).padStart(2, '0')

/**
 * An mbox separator line: `From sender asctime-date` (UTC).
 *
 * @param {string | null | undefined} sender
 * @param {number} date Epoch ms.
 */
export function mboxFromLine(sender, date) {
  const d = new Date(Number.isFinite(date) ? date : 0)
  const address = String(sender ?? '').replace(/\s+/g, '') || 'MAILER-DAEMON'
  const day = String(d.getUTCDate()).padStart(2, ' ')
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
  return `From ${address} ${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${day} ${time} ${d.getUTCFullYear()}`
}

/**
 * One message as an mbox entry.
 *
 * @param {Uint8Array} raw
 * @param {object} envelope
 * @param {string} [envelope.from] Sender address.
 * @param {number} [envelope.date] Epoch ms.
 * @returns {Uint8Array}
 */
export function mboxEntry(raw, { from, date } = {}) {
  const text = bytesToBinary(raw).replace(/\r\n?/g, '\n')
  const body = text.replace(/^(>*From )/gm, '>$1')
  const ending = body.endsWith('\n') ? '' : '\n'
  return binaryToBytes(`${mboxFromLine(from, date)}\n${body}${ending}\n`)
}

/** A file name from a subject: safe on every platform, never empty. */
export function exportFilename(subject, extension) {
  const base = [...String(subject ?? '')]
    .map((c) => (c.charCodeAt(0) < 32 ? ' ' : c))
    .join('')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return `${base || 'message'}.${extension}`
}

/**
 * Export a folder as an mbox.
 *
 * @param {object} options
 * @param {import('dexie').Dexie} options.db
 * @param {object} options.folder Its `folders` row.
 * @param {() => Promise<number>} options.loadOlder Fetch the next page of
 *   older envelopes; resolves to how many were added (0 when done).
 * @param {(message: object) => Promise<Uint8Array>} options.fetchRaw A
 *   message's bytes from the server.
 * @param {(progress: { done: number, total: number }) => void} [options.onProgress]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ blob: Blob, count: number, failed: number }>}
 */
export async function exportFolder({ db, folder, loadOlder, fetchRaw, onProgress, signal }) {
  const stop = () => {
    if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError')
  }
  // Everything the server has, not only what was synced.
  for (let guard = 0; guard < 10_000; guard++) {
    stop()
    const cached = await db.messages.where('folderId').equals(folder.id).count()
    if (cached >= (folder.serverCount ?? 0)) break
    if (!(await loadOlder())) break
  }
  const messages = await db.messages
    .where('[folderId+date]')
    .between([folder.id, -Infinity], [folder.id, Infinity])
    .toArray()
  const parts = []
  let failed = 0
  for (let i = 0; i < messages.length; i++) {
    stop()
    const message = messages[i]
    try {
      const raw = (await db.bodies.get(message.id))?.raw ?? (await fetchRaw(message))
      parts.push(mboxEntry(raw, { from: message.from?.address, date: message.date }))
    } catch (error) {
      if (error?.name === 'AbortError') throw error
      failed++
    }
    onProgress?.({ done: i + 1, total: messages.length })
  }
  return {
    blob: new Blob(parts, { type: 'application/mbox' }),
    count: messages.length - failed,
    failed,
  }
}
