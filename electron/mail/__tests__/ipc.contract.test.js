/**
 * The contract through the IPC layer: renderer proxy (app/mail/transports/ipc.js)
 * → a fake bridge that structured-clones every message, as Electron's IPC does
 * → the main-process session manager → a mock transport.
 *
 * Passing this means the proxy and the session manager add nothing and lose
 * nothing — error codes, bytes, capabilities and push events all survive the
 * crossing — independently of which real transport sits behind them.
 */
import { describe, it, expect } from 'vitest'
import { defineTransportContract, sampleMessage } from '../../../app/mail/__tests__/contract.js'
import { createIpcTransport } from '../../../app/mail/transports/ipc.js'
import { createMockServer, createMockTransport } from '../../../app/mail/transports/mock.js'
import { createMailSessions } from '../sessions.js'

/** A bridge pair: what preload.cjs exposes, wired straight to the sessions. */
function createBridge(sessions, owner, listeners) {
  const clone = (value) => structuredClone(value)
  return {
    open: async (config) => clone(await sessions.open(owner, clone(config))),
    call: async (id, method, args) => clone(await sessions.call(owner, id, method, clone(args))),
    idle: async (id, path) => clone(await sessions.idle(owner, id, path)),
    unidle: async (id, idleId) => clone(await sessions.unidle(owner, id, idleId)),
    close: async (id) => clone(await sessions.close(owner, id)),
    onEvent: (cb) => listeners.add(cb),
  }
}

function setup() {
  const server = createMockServer({ users: { user: 'secret' } })
  const listeners = new Set()
  const sessions = createMailSessions({
    factories: {
      imap: (config) =>
        createMockTransport(server, {
          username: config.incoming.username,
          password: config.auth.password,
        }),
    },
    emit: (_owner, payload) => {
      for (const cb of listeners) cb(structuredClone(payload))
    },
  })
  const bridge = createBridge(sessions, 1, listeners)
  const account = (password) => ({
    protocol: 'imap',
    incoming: { host: 'mail.example.org', port: 993, security: 'tls', username: 'user' },
    outgoing: { host: 'mail.example.org', port: 465, security: 'tls', username: 'user' },
    auth: { method: 'password', password },
  })
  return { server, sessions, bridge, account }
}

defineTransportContract('ipc → mock', async () => {
  const { server, bridge, account } = setup()
  return {
    transport: createIpcTransport(bridge, account('secret')),
    other: createIpcTransport(bridge, account('secret')),
    badPassword: createIpcTransport(bridge, account('wrong')),
    deliver: async (path, raw) => server.deliver(path, raw),
    sent: async () => server.sent.map((s) => s.raw),
  }
})

describe('session manager boundary', () => {
  it('refuses methods outside the allowlist', async () => {
    const { sessions, account } = setup()
    const opened = await sessions.open(1, account('secret'))
    for (const name of [
      'constructor',
      '__proto__',
      'toString',
      'hasOwnProperty',
      'idle',
      'close',
      'onClose',
    ]) {
      const reply = await sessions.call(1, opened.value, name, [])
      expect(reply, name).toMatchObject({ ok: false, error: { code: 'PROTOCOL_ERROR' } })
    }
  })

  it('refuses malformed arguments', async () => {
    const { sessions, account } = setup()
    const { value: id } = await sessions.open(1, account('secret'))
    await sessions.call(1, id, 'connect', [])
    for (const [method, args] of [
      ['status', [42]],
      ['fetchRaw', ['INBOX', { evil: true }]],
      ['setFlags', ['INBOX', 'all', { add: ['\\Seen'] }]],
      ['append', ['INBOX', 'not bytes']],
      ['send', [new Uint8Array(1), { from: 'a@b', to: 'c@d' }]],
    ]) {
      expect(await sessions.call(1, id, method, args), method).toMatchObject({ ok: false })
    }
  })

  it('refuses invalid account configuration', async () => {
    const { sessions, account } = setup()
    for (const config of [
      null,
      { ...account('x'), incoming: { ...account('x').incoming, port: 99999 } },
      { ...account('x'), incoming: { ...account('x').incoming, host: 'evil host; rm -rf' } },
      { ...account('x'), auth: { method: 'magic' } },
      { ...account('x'), protocol: 'ftp' },
    ]) {
      expect((await sessions.open(1, config)).ok).toBe(false)
    }
  })

  it('keeps sessions private to their window', async () => {
    const { sessions, account } = setup()
    const { value: id } = await sessions.open(1, account('secret'))
    expect(await sessions.call(2, id, 'connect', [])).toMatchObject({ ok: false })
    await sessions.closeOwner(1)
    expect(sessions.size).toBe(0)
  })

  it('reports a server-side drop as a close event with its code', async () => {
    const { server, bridge, account } = setup()
    const t = createIpcTransport(bridge, account('secret'))
    await t.connect()
    const errors = []
    t.onClose((error) => errors.push(error))
    server.disconnectAll()
    await new Promise((r) => setTimeout(r, 20))
    expect(errors[0]).toMatchObject({ name: 'MailError', code: 'CONNECTION_LOST' })
  })

  it('carries bytes intact', async () => {
    const { server, bridge, account } = setup()
    const t = createIpcTransport(bridge, account('secret'))
    await t.connect()
    const raw = sampleMessage(1)
    await t.append('INBOX', raw)
    const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
    expect(await t.fetchRaw('INBOX', env.uid)).toEqual(raw)
    expect(server.state.folders.get('INBOX').messages.size).toBe(1)
  })
})
