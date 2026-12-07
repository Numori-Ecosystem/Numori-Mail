import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { createDb, folderKey, messageKey } from '~/db.js'
import { exportFilename, exportFolder, mboxEntry, mboxFromLine } from '../export.js'

const enc = new TextEncoder()
const dec = new TextDecoder()
let n = 0

describe('mbox', () => {
  it('writes the From line in UTC asctime form', () => {
    expect(mboxFromLine('ana@example.org', Date.UTC(2026, 11, 7, 9, 5, 3))).toBe(
      'From ana@example.org Mon Dec  7 09:05:03 2026',
    )
    expect(mboxFromLine('', 0)).toBe('From MAILER-DAEMON Thu Jan  1 00:00:00 1970')
  })

  it('quotes From lines (mboxrd), uses LF and ends with a blank line', () => {
    const raw = enc.encode('Subject: x\r\n\r\nFrom here\r\n>From there\r\nnot From\r\nend')
    expect(dec.decode(mboxEntry(raw, { from: 'a@b.c', date: 0 }))).toBe(
      'From a@b.c Thu Jan  1 00:00:00 1970\nSubject: x\n\n>From here\n>>From there\nnot From\nend\n\n',
    )
  })

  it('keeps bytes that are not UTF-8', () => {
    const raw = new Uint8Array([...enc.encode('Subject: x\r\n\r\n'), 0xe9, 0xff, 0x0d, 0x0a])
    const out = mboxEntry(raw, { from: 'a@b.c', date: 0 })
    expect([...out.slice(-4)]).toEqual([0xe9, 0xff, 0x0a, 0x0a])
  })

  it('makes safe file names', () => {
    expect(exportFilename('Re: a/b <c>? "d"', 'eml')).toBe('Re a b c d.eml')
    expect(exportFilename('   ', 'mbox')).toBe('message.mbox')
  })
})

describe('exportFolder', () => {
  async function folderWith(count, { cached = count } = {}) {
    const db = createDb(`test-export-${++n}`)
    const folder = {
      id: folderKey('a1', 'INBOX'),
      accountId: 'a1',
      path: 'INBOX',
      serverCount: count,
    }
    await db.folders.put(folder)
    const all = Array.from({ length: count }, (_, i) => ({
      id: messageKey(folder.id, i + 1),
      folderId: folder.id,
      accountId: 'a1',
      uid: i + 1,
      date: Date.UTC(2026, 0, i + 1),
      from: { address: `s${i}@example.org` },
      subject: `m${i}`,
    }))
    await db.messages.bulkPut(all.slice(count - cached))
    return { db, folder, all }
  }

  it('lists older messages first, fetches missing bodies, in date order', async () => {
    const { db, folder, all } = await folderWith(5, { cached: 2 })
    await db.bodies.put({ id: all[4].id, raw: enc.encode('Subject: cached\r\n\r\nbody') })
    let pages = 0
    const fetched = []
    const progress = []
    const { blob, count, failed } = await exportFolder({
      db,
      folder,
      loadOlder: async () => {
        pages++
        await db.messages.bulkPut(all.slice(0, 3))
        return 3
      },
      fetchRaw: async (m) => {
        fetched.push(m.uid)
        return enc.encode(`Subject: ${m.subject}\r\n\r\nhello`)
      },
      onProgress: (p) => progress.push(`${p.done}/${p.total}`),
    })
    expect(pages).toBe(1)
    expect(fetched).toEqual([1, 2, 3, 4])
    expect(count).toBe(5)
    expect(failed).toBe(0)
    expect(progress.at(-1)).toBe('5/5')
    const text = await blob.text()
    expect(text.match(/^From /gm)).toHaveLength(5)
    expect(text.indexOf('Subject: m0')).toBeLessThan(text.indexOf('Subject: m3'))
    expect(text).toContain('Subject: cached')
  })

  it('counts messages it could not fetch, and can be stopped', async () => {
    const { db, folder } = await folderWith(3)
    const result = await exportFolder({
      db,
      folder,
      loadOlder: async () => 0,
      fetchRaw: async (m) => {
        if (m.uid === 2) throw new Error('gone')
        return enc.encode('Subject: x\r\n\r\ny')
      },
    })
    expect(result).toMatchObject({ count: 2, failed: 1 })
    const controller = new AbortController()
    controller.abort()
    await expect(
      exportFolder({
        db,
        folder,
        loadOlder: async () => 0,
        fetchRaw: async () => enc.encode(''),
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})
