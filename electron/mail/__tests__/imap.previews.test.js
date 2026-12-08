/**
 * List previews must never fail a folder sync. Dovecot answers a whole
 * `UID FETCH … (BINARY.PEEK[1]<0.2048>)` batch with `NO Invalid data in MIME
 * part` when it cannot decode one message's part, and an RFC 3516 server may
 * say UNKNOWN-CTE. Before this was handled, the envelopes were fetched and
 * then thrown away, so every folder stayed empty.
 *
 * imapflow is replaced by a fake that holds two messages in INBOX.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const state = vi.hoisted(() => ({ refuse: new Set(), calls: [] }))

vi.mock('imapflow', () => {
  const quotedPrintable = Buffer.from('Hello =C3=A9t=C3=A9 world', 'latin1')
  const structure = {
    type: 'text/plain',
    part: '1',
    encoding: 'quoted-printable',
    parameters: { charset: 'utf-8' },
  }
  const messages = [11, 12].map((uid) => ({
    uid,
    flags: new Set(['\\Seen']),
    envelope: {
      subject: `Message ${uid}`,
      from: [{ name: 'A', address: 'a@example.com' }],
      date: new Date(0),
    },
    internalDate: new Date(0),
    size: 100,
    bodyStructure: structure,
  }))
  class ImapFlow {
    usable = true
    capabilities = new Map()
    mailbox = null
    on() {}
    async connect() {}
    close() {}
    async logout() {}
    async getMailboxLock(path) {
      this.mailbox = { path, exists: messages.length }
      return { release() {} }
    }
    async fetchAll(range, query, options) {
      state.calls.push({ range, bodyParts: !!query.bodyParts, binary: options.binary })
      if (!query.bodyParts) return messages
      const kind = options.binary ? 'binary' : 'body'
      if (state.refuse.has(kind)) {
        const error = new Error('Command failed')
        error.responseStatus = 'NO'
        error.responseText = 'Invalid data in MIME part'
        throw error
      }
      return messages.map((m) => ({
        uid: m.uid,
        bodyParts: new Map([
          ['1', options.binary ? Buffer.from('Hello été world') : quotedPrintable],
        ]),
        binaryParts: options.binary ? new Set(['1']) : undefined,
      }))
    }
  }
  return { ImapFlow }
})

const { createImapTransport } = await import('../imap.js')

const server = { host: 'imap.example.com', port: 993, security: 'tls', username: 'u' }

async function envelopes() {
  const transport = createImapTransport({
    incoming: server,
    outgoing: { ...server, port: 465 },
    auth: { method: 'password', password: 'p' },
  })
  await transport.connect()
  return transport.fetchEnvelopes('INBOX', { last: 500 })
}

describe('imap previews', () => {
  beforeEach(() => {
    state.refuse.clear()
    state.calls.length = 0
  })

  it('uses BINARY when the server accepts it', async () => {
    const list = await envelopes()
    expect(list.map((e) => e.preview)).toEqual(['Hello été world', 'Hello été world'])
    expect(state.calls.filter((c) => c.bodyParts).map((c) => c.binary)).toEqual([true])
  })

  it('falls back to BODY and decodes locally when BINARY is refused', async () => {
    state.refuse.add('binary')
    const list = await envelopes()
    expect(list).toHaveLength(2)
    expect(list.map((e) => e.preview)).toEqual(['Hello été world', 'Hello été world'])
    expect(state.calls.filter((c) => c.bodyParts).map((c) => c.binary)).toEqual([true, false])
  })

  it('keeps the envelopes without previews when every preview fetch is refused', async () => {
    state.refuse.add('binary').add('body')
    const list = await envelopes()
    expect(list.map((e) => [e.uid, e.subject, e.preview])).toEqual([
      [11, 'Message 11', ''],
      [12, 'Message 12', ''],
    ])
  })
})
