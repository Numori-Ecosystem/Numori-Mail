import { describe, expect, it } from 'vitest'
import { mxHosts, parseMessage, srvRecords } from '../dnsMessage.js'

const name = (text) => [
  ...text.split('.').flatMap((label) => [label.length, ...[...label].map((c) => c.charCodeAt(0))]),
  0,
]
const u16 = (n) => [n >> 8, n & 0xff]
const b64 = (bytes) => btoa(String.fromCharCode(...bytes))

/** A response to one question, its answers given as [type, rdata]. */
function message(question, type, answers) {
  const bytes = [...u16(0x1234), 0x81, 0x80, ...u16(1), ...u16(answers.length), 0, 0, 0, 0]
  bytes.push(...name(question), ...u16(type), ...u16(1))
  for (const [answerType, rdata] of answers) {
    // The owner name points back at the question (offset 12).
    bytes.push(0xc0, 12, ...u16(answerType), ...u16(1), 0, 0, 0x0e, 0x10, ...u16(rdata.length))
    bytes.push(...rdata)
  }
  return bytes
}

describe('DNS answers from the phones', () => {
  it('reads SRV records from a whole message (Android)', () => {
    const answer = message('_imaps._tcp.example.com', 33, [
      [33, [...u16(10), ...u16(5), ...u16(993), ...name('imap.example.com')]],
      [33, [...u16(20), ...u16(0), ...u16(993), ...name('backup.example.com')]],
    ])
    expect(srvRecords({ message: b64(answer) })).toEqual([
      { priority: 10, weight: 5, port: 993, name: 'imap.example.com' },
      { priority: 20, weight: 0, port: 993, name: 'backup.example.com' },
    ])
  })

  it('follows compression pointers inside record data', () => {
    // mx.example.com where "example.com" points into the question.
    const question = 'example.com'
    const answer = message(question, 15, [[15, [...u16(5), 2, 0x6d, 0x78, 0xc0, 12]]])
    expect(mxHosts({ message: b64(answer) })).toEqual(['mx.example.com'])
  })

  it('reads record data alone (iOS) and sorts MX by preference', () => {
    const records = [
      [...u16(20), ...name('mx2.example.com')],
      [...u16(10), ...name('mx1.example.com')],
    ].map(b64)
    expect(mxHosts({ records })).toEqual(['mx1.example.com', 'mx2.example.com'])
  })

  it('skips answers of other types (a CNAME on the way)', () => {
    const answer = message('_imaps._tcp.example.com', 33, [
      [5, name('elsewhere.example.com')],
      [33, [...u16(0), ...u16(0), ...u16(993), ...name('imap.example.com')]],
    ])
    expect(srvRecords({ message: b64(answer) })).toHaveLength(1)
  })

  it('finds nothing in a missing, truncated or looping answer', () => {
    expect(srvRecords(null)).toEqual([])
    expect(srvRecords({ message: null })).toEqual([])
    expect(srvRecords({ message: '***' })).toEqual([])
    const truncated = message('_imaps._tcp.example.com', 33, [
      [33, [...u16(10), ...u16(5), ...u16(993), ...name('imap.example.com')]],
    ]).slice(0, -6)
    expect(parseMessage(Uint8Array.from(truncated), 33)).toEqual([])
    // A name that points at itself.
    const loop = message('example.com', 15, [[15, [...u16(5), 0xc0, 0x2d]]])
    loop[loop.length - 1] = loop.length - 2
    expect(() => mxHosts({ message: b64(loop) })).not.toThrow()
    expect(mxHosts({ records: [b64([0, 5, 0xc0, 0])] })).toEqual([])
  })
})
