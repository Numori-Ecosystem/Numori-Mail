/**
 * The MailTransport contract suite.
 *
 * Every transport — mock, Electron (imapflow against Stalwart), the Rust core
 * through its test harness, JMAP, EWS — runs these same tests. A transport is
 * correct when this suite passes; nothing else in the app should need to know
 * which one it is talking to.
 *
 * Usage, from a `*.test.js` file:
 *
 *   defineTransportContract('mock', async () => ({
 *     transport,        // a fresh, unconnected transport
 *     other,            // a second transport on the same account ("another client")
 *     badPassword,      // a transport whose credentials the server refuses
 *     deliver,          // (path, raw) => Promise — deliver as if from outside
 *     sent,             // () => Promise<Uint8Array[]> — what the server accepted to send
 *     recipient,        // optional: address to send to (a real server needs a local one)
 *     cleanup,          // () => Promise
 *   }))
 *
 * Tests that need a capability the transport does not declare are skipped
 * rather than failed, so POP3 runs the subset that applies to it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { buildMessage } from '../mime/build.js'
import { MAIL_ERROR_CODES as E } from '../errors.js'
import { assertTransport } from '../transport.js'

const decoder = new TextDecoder()

/** A small, deterministic message for the tests. */
export function sampleMessage(n, extra = {}) {
  return buildMessage({
    from: { name: `Sender ${n}`, address: `sender${n}@example.com` },
    to: [{ name: 'Recipient', address: 'user@example.org' }],
    subject: `Contract message ${n}`,
    text: `Body of message ${n}. Needle-${n}.`,
    date: Date.UTC(2026, 10, 1 + (n % 28), 9, 0),
    messageId: `<contract-${n}@example.com>`,
    ...extra,
  }).raw
}

/** Poll until `check()` is truthy or the timeout passes. */
async function eventually(check, timeout = 5000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const value = await check()
    if (value) return value
    await new Promise((r) => setTimeout(r, 25))
  }
  return check()
}

/**
 * @param {string} name
 * @param {() => Promise<object>} setup
 */
export function defineTransportContract(name, setup) {
  describe(`MailTransport contract: ${name}`, () => {
    let ctx
    let t
    // A real server can be slow to accept the first connection of a run.
    const SLOW = 30_000

    beforeEach(async () => {
      ctx = await setup()
      t = assertTransport(ctx.transport)
      await t.connect()
    }, SLOW)

    afterEach(async () => {
      await t?.close().catch(() => {})
      await ctx?.other?.close().catch(() => {})
      await ctx?.cleanup?.()
    })

    const caps = () => ctx.transport.capabilities
    /** Capabilities that are true unless a transport says otherwise. */
    const DEFAULT_TRUE = new Set(['serverFlags'])
    const when = (cap) => (fn) => async () => {
      if (!(caps()[cap] ?? DEFAULT_TRUE.has(cap))) return
      await fn()
    }

    // ── Connection ──
    it('connects idempotently', async () => {
      await t.connect()
      await expect(t.listFolders()).resolves.toBeInstanceOf(Array)
    })

    it('rejects bad credentials with AUTH_FAILED', async () => {
      await expect(ctx.badPassword.connect()).rejects.toMatchObject({ code: E.AUTH_FAILED })
    })

    it('does not report a deliberate close as a drop', async () => {
      let dropped = false
      t.onClose(() => {
        dropped = true
      })
      await t.close()
      await new Promise((r) => setTimeout(r, 50))
      expect(dropped).toBe(false)
    })

    // ── Folders ──
    it('lists an INBOX', async () => {
      const folders = await t.listFolders()
      const inbox = folders.find((f) => f.path.toUpperCase() === 'INBOX')
      expect(inbox).toBeTruthy()
      expect(inbox).toMatchObject({ selectable: true })
      for (const f of folders) {
        expect(typeof f.path).toBe('string')
        expect(typeof f.name).toBe('string')
        expect(Array.isArray(f.specialUse)).toBe(true)
      }
    })

    it(
      'marks special folders',
      when('folders')(async () => {
        const uses = (await t.listFolders()).flatMap((f) =>
          f.specialUse.map((s) => s.toLowerCase()),
        )
        expect(uses).toEqual(expect.arrayContaining(['\\sent', '\\trash']))
      }),
    )

    it('reports FOLDER_NOT_FOUND for a missing folder', async () => {
      await expect(t.status('Definitely/Not/Here')).rejects.toMatchObject({
        code: E.FOLDER_NOT_FOUND,
      })
    })

    // ── Reading ──
    it('sees mail delivered after connecting', async () => {
      const before = await t.status('INBOX')
      await ctx.deliver('INBOX', sampleMessage(4))
      const after = await t.status('INBOX')
      expect(after.messages).toBe(before.messages + 1)
      const all = await t.fetchFlags('INBOX', {})
      expect(all).toHaveLength(after.messages)
    })

    it('counts messages and unseen in status', async () => {
      const before = await t.status('INBOX')
      await ctx.deliver('INBOX', sampleMessage(1))
      await ctx.deliver('INBOX', sampleMessage(2))
      const after = await t.status('INBOX')
      expect(after.messages).toBe(before.messages + 2)
      // Without server flags there is no unseen count to report.
      if (caps().serverFlags !== false) expect(after.unseen).toBe(before.unseen + 2)
      expect(after.uidValidity).toBe(before.uidValidity)
    })

    it('fetches envelopes with parsed headers', async () => {
      await ctx.deliver('INBOX', sampleMessage(3))
      const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
      expect(env).toMatchObject({
        subject: 'Contract message 3',
        from: { name: 'Sender 3', address: 'sender3@example.com' },
        messageId: '<contract-3@example.com>',
        flags: { seen: false, flagged: false },
      })
      expect(env.to[0].address).toBe('user@example.org')
      expect(env.date).toBe(Date.UTC(2026, 10, 4, 9, 0))
      expect(env.size).toBeGreaterThan(100)
    })

    it('fetches the newest N, exact UIDs, and UIDs after a point', async () => {
      for (let n = 10; n < 15; n++) await ctx.deliver('INBOX', sampleMessage(n))
      const last3 = await t.fetchEnvelopes('INBOX', { last: 3 })
      expect(last3.map((e) => e.subject).sort()).toEqual([
        'Contract message 12',
        'Contract message 13',
        'Contract message 14',
      ])
      const [one] = await t.fetchEnvelopes('INBOX', { uids: [last3[0].uid] })
      expect(one.uid).toEqual(last3[0].uid)
      if (caps().orderedUids) {
        const min = Math.min(...last3.map((e) => Number(e.uid)))
        const after = await t.fetchEnvelopes('INBOX', { after: min })
        expect(after).toHaveLength(2)
      }
    })

    it('pages backwards with skip', async () => {
      for (let n = 90; n < 96; n++) await ctx.deliver('INBOX', sampleMessage(n))
      const subjects = async (q) =>
        (await t.fetchEnvelopes('INBOX', q)).map((e) => e.subject).sort()
      expect(await subjects({ last: 2, skip: 2 })).toEqual([
        'Contract message 92',
        'Contract message 93',
      ])
      expect(await subjects({ last: 10, skip: 4 })).toEqual([
        'Contract message 90',
        'Contract message 91',
      ])
      expect(await t.fetchEnvelopes('INBOX', { last: 5, skip: 6 })).toEqual([])
    })

    it('returns raw bytes identical to what was delivered', async () => {
      const raw = sampleMessage(20)
      await ctx.deliver('INBOX', raw)
      const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
      const fetched = await t.fetchRaw('INBOX', env.uid)
      expect(fetched).toBeInstanceOf(Uint8Array)
      if (caps().exactRaw === false) {
        // Exchange stores messages as MAPI and writes MIME out again: the
        // headers that matter and the text must survive, not the bytes.
        const out = decoder.decode(fetched)
        expect(out).toMatch(/^Subject: Contract message 20\r?$/m)
        expect(out).toMatch(/Message-ID:\s*<contract-20@example\.com>/i)
        expect(out).toContain('Needle-20')
        return
      }
      expect(decoder.decode(fetched).replace(/\r\n/g, '\n')).toBe(
        decoder.decode(raw).replace(/\r\n/g, '\n'),
      )
    })

    it('reports MESSAGE_NOT_FOUND for a missing UID', async () => {
      await expect(t.fetchRaw('INBOX', 999_999)).rejects.toMatchObject({
        code: E.MESSAGE_NOT_FOUND,
      })
    })

    // ── Flags ──
    it(
      'sets and clears flags, visible to another client',
      when('serverFlags')(async () => {
        await ctx.deliver('INBOX', sampleMessage(30))
        const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
        await t.setFlags('INBOX', [env.uid], { add: ['\\Seen', '\\Flagged'] })
        let [state] = await t.fetchFlags('INBOX', { uids: [env.uid] })
        expect(state.flags).toMatchObject({ seen: true, flagged: true })
        await t.setFlags('INBOX', [env.uid], { remove: ['\\Flagged'] })
        await ctx.other.connect()
        ;[state] = await ctx.other.fetchFlags('INBOX', { uids: [env.uid] })
        expect(state.flags).toMatchObject({ seen: true, flagged: false })
      }),
    )

    it('accepts flag changes it cannot store, without failing', async () => {
      if (caps().serverFlags !== false) return
      await ctx.deliver('INBOX', sampleMessage(30))
      const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
      await expect(t.setFlags('INBOX', [env.uid], { add: ['\\Seen'] })).resolves.toBeUndefined()
    })

    it('omits vanished messages from fetchFlags', async () => {
      await ctx.deliver('INBOX', sampleMessage(31))
      const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
      await t.remove('INBOX', [env.uid])
      expect(await t.fetchFlags('INBOX', { uids: [env.uid] })).toEqual([])
    })

    it(
      'reports only changes since a mod-sequence',
      when('condstore')(async () => {
        await ctx.deliver('INBOX', sampleMessage(32))
        await ctx.deliver('INBOX', sampleMessage(33))
        const { highestModseq } = await t.status('INBOX')
        const [a] = await t.fetchEnvelopes('INBOX', { last: 1 })
        await t.setFlags('INBOX', [a.uid], { add: ['\\Seen'] })
        const changed = await t.fetchFlags('INBOX', { changedSince: highestModseq })
        expect(changed.map((c) => c.uid)).toEqual([a.uid])
      }),
    )

    // ── Moving and removing ──
    it(
      'moves and copies between folders',
      when('folders')(async () => {
        await ctx.deliver('INBOX', sampleMessage(40))
        await ctx.deliver('INBOX', sampleMessage(41))
        const [a, b] = await t.fetchEnvelopes('INBOX', { last: 2 })
        const folders = await t.listFolders()
        const byUse = (pattern) =>
          folders.find((f) => f.specialUse.some((s) => pattern.test(s)))?.path
        // Servers name these folders differently ("Trash", "Deleted Items"),
        // so find one by its special use rather than by name.
        const target = byUse(/archive|\\all/i) ?? byUse(/trash/i)
        const before = (await t.status(target)).messages
        await t.move('INBOX', [a.uid], target)
        await t.copy('INBOX', [b.uid], target)
        expect((await t.status(target)).messages).toBe(before + 2)
        const left = await t.fetchFlags('INBOX', { uids: [a.uid, b.uid] })
        expect(left.map((x) => x.uid)).toEqual([b.uid])
      }),
    )

    it('removes messages permanently', async () => {
      await ctx.deliver('INBOX', sampleMessage(42))
      const before = (await t.status('INBOX')).messages
      const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
      await t.remove('INBOX', [env.uid])
      expect((await t.status('INBOX')).messages).toBe(before - 1)
    })

    // ── Storing ──
    it(
      'appends with flags and can read the message back',
      when('append')(async () => {
        const drafts =
          (await t.listFolders()).find((f) => f.specialUse.some((s) => /drafts/i.test(s)))?.path ??
          'INBOX'
        const raw = sampleMessage(50, { subject: 'Draft subject' })
        await t.append(drafts, raw, { flags: ['\\Draft', '\\Seen'] })
        const [env] = await t.fetchEnvelopes(drafts, { last: 1 })
        expect(env.subject).toBe('Draft subject')
        expect(env.flags).toMatchObject({ draft: true, seen: true })
      }),
    )

    // ── Searching ──
    it(
      'searches by text, sender and unseen',
      when('search')(async () => {
        await ctx.deliver('INBOX', sampleMessage(60))
        await ctx.deliver('INBOX', sampleMessage(61))
        // Full-text indexes are often updated asynchronously after delivery.
        const byText = await eventually(async () => {
          const found = await t.search('INBOX', { text: 'Needle-61' })
          return found.length ? found : null
        })
        expect(byText).toHaveLength(1)
        const [env] = await t.fetchEnvelopes('INBOX', { uids: byText })
        expect(env.subject).toBe('Contract message 61')
        expect(await t.search('INBOX', { from: 'sender60@example.com' })).toHaveLength(1)
        await t.setFlags('INBOX', byText, { add: ['\\Seen'] })
        const unseen = await t.search('INBOX', { unseen: true })
        expect(unseen).not.toContain(byText[0])
      }),
    )

    // ── Push ──
    it(
      'pushes new mail from elsewhere while idling',
      when('idle')(async () => {
        const events = []
        const stop = await t.idle('INBOX', (event) => events.push(event))
        await ctx.deliver('INBOX', sampleMessage(70))
        const got = await eventually(() => events.some((e) => e.type === 'exists'))
        await stop()
        expect(got).toBe(true)
      }),
    )

    it(
      'pushes flag changes made by another client',
      when('idle')(async () => {
        await ctx.deliver('INBOX', sampleMessage(71))
        const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
        const events = []
        const stop = await t.idle('INBOX', (event) => events.push(event))
        await ctx.other.connect()
        await ctx.other.setFlags('INBOX', [env.uid], { add: ['\\Flagged'] })
        const got = await eventually(() =>
          events.some((e) => e.type === 'flags' || e.type === 'exists'),
        )
        await stop()
        expect(got).toBe(true)
      }),
    )

    // ── Sending ──
    it(
      'sends raw bytes to the given recipients',
      when('send')(async () => {
        const to = ctx.recipient ?? 'someone@example.com'
        const from = ctx.sender ?? 'user@example.org'
        // From the account's own address (Exchange refuses to send as anyone
        // else), to the recipient (Exchange sends to the headers' addresses).
        const raw = sampleMessage(80, {
          from: { name: 'Sender', address: from },
          to: [{ name: 'Recipient', address: to }],
        })
        const result = await t.send(raw, { from, to: [to] })
        expect(result.accepted).toEqual([to])
        const sent = await eventually(async () => {
          const list = await ctx.sent()
          return list.some((raw) => decoder.decode(raw).includes('Contract message 80'))
            ? list
            : null
        }, 15_000)
        expect(sent).toBeTruthy()
      }),
    )

    it(
      'rejects a send with no valid recipients',
      when('send')(async () => {
        await expect(
          t.send(sampleMessage(81), { from: 'user@example.org', to: [] }),
        ).rejects.toMatchObject({
          code: E.SEND_REJECTED,
        })
      }),
    )
  })
}
