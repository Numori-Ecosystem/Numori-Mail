/**
 * SRV and MX answers from the phone apps' system resolver
 * (native/android/…/Dns.kt, native/ios/…/Dns.swift), turned into the records
 * Node's dns module gives the desktop, for discover.js.
 *
 * Android returns the whole DNS message (RFC 1035 §4.1), names compressed;
 * iOS returns each answer's record data, names written out. Anything
 * malformed is skipped: discovery then simply finds less.
 */

const TYPE = { SRV: 33, MX: 15 }
const MAX_POINTERS = 32

const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))

/**
 * A domain name at `offset`, following compression pointers within `bytes`.
 * @returns {{ name: string, end: number }} `end`: the offset after the name as written.
 */
function readName(bytes, offset) {
  const labels = []
  let position = offset
  let end = null
  let pointers = 0
  for (;;) {
    if (position >= bytes.length) throw new RangeError('Truncated name')
    const length = bytes[position]
    if (length === 0) {
      position += 1
      break
    }
    if ((length & 0xc0) === 0xc0) {
      if (position + 1 >= bytes.length || ++pointers > MAX_POINTERS)
        throw new RangeError('Bad pointer')
      end ??= position + 2
      position = ((length & 0x3f) << 8) | bytes[position + 1]
      continue
    }
    if (length & 0xc0 || position + 1 + length > bytes.length) throw new RangeError('Bad label')
    labels.push(String.fromCharCode(...bytes.subarray(position + 1, position + 1 + length)))
    position += 1 + length
  }
  return { name: labels.join('.'), end: end ?? position }
}

const u16 = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1]

/** One record's data, within `bytes` (the message, or the record data alone). */
function readRecord(bytes, offset, length, type) {
  if (type === TYPE.SRV && length >= 7)
    return {
      priority: u16(bytes, offset),
      weight: u16(bytes, offset + 2),
      port: u16(bytes, offset + 4),
      name: readName(bytes, offset + 6).name,
    }
  if (type === TYPE.MX && length >= 3)
    return { priority: u16(bytes, offset), exchange: readName(bytes, offset + 2).name }
  return null
}

/** The answers of one type in a whole DNS message. */
export function parseMessage(bytes, type) {
  const records = []
  try {
    if (bytes.length < 12) return records
    const questions = u16(bytes, 4)
    const answers = u16(bytes, 6)
    let offset = 12
    for (let i = 0; i < questions; i++) offset = readName(bytes, offset).end + 4
    for (let i = 0; i < answers; i++) {
      offset = readName(bytes, offset).end
      if (offset + 10 > bytes.length) break
      const recordType = u16(bytes, offset)
      const length = u16(bytes, offset + 8)
      offset += 10
      if (offset + length > bytes.length) break
      if (recordType === type) {
        const record = readRecord(bytes, offset, length, type)
        if (record) records.push(record)
      }
      offset += length
    }
  } catch {
    // Keep what was read before the malformed part.
  }
  return records
}

/**
 * @param {{ message?: string | null, records?: string[] } | null | undefined} answer The plugin's reply.
 * @param {'SRV' | 'MX'} kind
 */
function recordsOf(answer, kind) {
  const type = TYPE[kind]
  try {
    if (typeof answer?.message === 'string') return parseMessage(fromBase64(answer.message), type)
    if (Array.isArray(answer?.records))
      return answer.records.flatMap((data) => {
        try {
          const bytes = fromBase64(data)
          return [readRecord(bytes, 0, bytes.length, type)].filter(Boolean)
        } catch {
          return []
        }
      })
  } catch {
    // Unreadable base64: nothing found.
  }
  return []
}

/** → `[{ name, port, priority, weight }]`, as Node's `resolveSrv`. */
export const srvRecords = (answer) => recordsOf(answer, 'SRV')

/** → mail exchangers' names, most preferred first. */
export const mxHosts = (answer) =>
  recordsOf(answer, 'MX')
    .sort((a, b) => a.priority - b.priority)
    .map((r) => r.exchange)
    // "." is a null MX (RFC 7505): the domain takes no mail.
    .filter(Boolean)
