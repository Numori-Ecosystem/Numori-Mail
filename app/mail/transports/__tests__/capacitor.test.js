import { describe, expect, it, vi } from 'vitest'
import { corePlugin, createPhoneMail, httpConfig, phoneFetchText } from '../capacitor.js'

/** A MailCore plugin answering like the native one: `{ reply }` with the core's JSON. */
function fakePlugin(overrides = {}) {
  const listeners = []
  const ok = (value) => Promise.resolve({ reply: JSON.stringify({ ok: true, value }) })
  return {
    listeners,
    open: vi.fn(() => ok('session-1')),
    call: vi.fn(() => ok(null)),
    idle: vi.fn(() => ok('idle-1')),
    unidle: vi.fn(() => ok(null)),
    close: vi.fn(() => ok(null)),
    probeCertificate: vi.fn(() => ok({ fingerprint: 'AB' })),
    test: vi.fn(() => ok({ incoming: { ok: true }, outgoing: { ok: true } })),
    reachable: vi.fn(() => ok(false)),
    resolve: vi.fn(() => Promise.resolve({ records: [] })),
    addListener: vi.fn((event, listener) => listeners.push(listener)),
    ...overrides,
  }
}

describe('the phone mail bridge', () => {
  it('passes the core JSON strings through the plugin, bytes as base64', async () => {
    const plugin = fakePlugin()
    const mail = createPhoneMail({ plugin, http: {} })
    expect(await mail.open({ protocol: 'imap' })).toEqual({ ok: true, value: 'session-1' })
    expect(plugin.open).toHaveBeenCalledWith({ config: '{"protocol":"imap"}' })
    await mail.call('session-1', 'append', ['INBOX', new Uint8Array([104, 105])])
    expect(plugin.call).toHaveBeenCalledWith({
      sessionId: 'session-1',
      method: 'append',
      args: '["INBOX",{"$bytes":"aGk="}]',
    })
  })

  it('delivers the core events', () => {
    const plugin = fakePlugin()
    const mail = createPhoneMail({ plugin, http: {} })
    const events = []
    mail.onEvent((event) => events.push(event))
    const emit = (event) => plugin.listeners.forEach((listener) => listener(event))
    emit({ payload: '{"sessionId":"s","type":"close"}' })
    emit({ payload: 'not json' })
    expect(events).toEqual([{ sessionId: 's', type: 'close' }])
  })

  it('turns a plugin failure into a mail error reply', async () => {
    const core = corePlugin(
      fakePlugin({ open: () => Promise.reject(new Error('not implemented')) }),
    )
    const reply = JSON.parse(await core.open('{}'))
    expect(reply.ok).toBe(false)
    expect(reply.error.code).toBe('PROTOCOL_ERROR')
  })

  it('tests IMAP and POP3 in the core, and refuses an invalid JMAP or EWS address', async () => {
    const plugin = fakePlugin()
    const mail = createPhoneMail({ plugin, http: {} })
    expect((await mail.test({ protocol: 'pop3', auth: { method: 'password' } })).ok).toBe(true)
    const jmap = await mail.test({ protocol: 'jmap', incoming: { sessionUrl: 'http://x/jmap' } })
    expect(jmap).toMatchObject({ ok: false, error: { code: 'PROTOCOL_ERROR' } })
    expect(plugin.test).toHaveBeenCalledTimes(1)
    expect(mail.protocols).toEqual(['imap', 'pop3', 'jmap', 'ews'])
  })

  it('checks JMAP and EWS addresses as the desktop does', () => {
    const ok = httpConfig({
      protocol: 'ews',
      incoming: {
        ewsUrl: 'https://mail.example.net:8443/EWS/Exchange.asmx',
        username: 'ana',
        host: 'other',
      },
      auth: { method: 'password', password: 'pw' },
    })
    expect(ok.incoming).toMatchObject({ host: 'mail.example.net', port: 8443, security: 'tls' })
    expect(ok.outgoing).toBeNull()
    for (const url of ['http://mail.example.net/EWS', 'https://u:p@mail.example.net/', 'not a url'])
      expect(httpConfig({ protocol: 'ews', incoming: { ewsUrl: url } })).toBeNull()
    expect(httpConfig({ protocol: 'imap', incoming: {} })).toBeNull()
  })

  it('discovers servers with the phone DNS, probes and HTTP', async () => {
    const srv = (port, host) =>
      btoa(
        String.fromCharCode(
          0,
          0,
          0,
          0,
          port >> 8,
          port & 0xff,
          ...host.split('.').flatMap((l) => [l.length, ...[...l].map((c) => c.charCodeAt(0))]),
          0,
        ),
      )
    const plugin = fakePlugin({
      resolve: vi.fn(({ name }) =>
        Promise.resolve({
          records:
            name === '_imaps._tcp.example.net'
              ? [srv(993, 'imap.example.net')]
              : name === '_submissions._tcp.example.net'
                ? [srv(465, 'smtp.example.net')]
                : [],
        }),
      ),
    })
    const http = { get: vi.fn(() => Promise.resolve({ status: 404, data: '' })) }
    const mail = createPhoneMail({ plugin, http })
    const found = await mail.discover('ana@example.net')
    expect(found.ok).toBe(true)
    expect(found.value.incoming).toMatchObject({
      host: 'imap.example.net',
      port: 993,
      security: 'tls',
    })
    expect(found.value.outgoing).toMatchObject({ host: 'smtp.example.net', port: 465 })
    expect(http.get).toHaveBeenCalled()
    expect(await mail.discover('not an address')).toMatchObject({ ok: false })
  })
})

describe('autoconfig over native HTTP', () => {
  it('fetches https documents only, and refuses redirects to http and oversized answers', async () => {
    const get = vi.fn()
    const fetchText = phoneFetchText({ get })
    expect(await fetchText('http://example.net/config.xml')).toBeNull()
    expect(get).not.toHaveBeenCalled()

    get.mockResolvedValueOnce({
      status: 200,
      url: 'https://example.net/c.xml',
      data: '<clientConfig/>',
    })
    expect(await fetchText('https://example.net/c.xml')).toBe('<clientConfig/>')
    get.mockResolvedValueOnce({ status: 200, url: 'http://example.net/c.xml', data: 'x' })
    expect(await fetchText('https://example.net/c.xml')).toBeNull()
    get.mockResolvedValueOnce({ status: 200, data: 'x'.repeat(300 * 1024) })
    expect(await fetchText('https://example.net/c.xml')).toBeNull()
    get.mockRejectedValueOnce(new Error('offline'))
    expect(await fetchText('https://example.net/c.xml')).toBeNull()
  })
})
