import { describe, it, expect } from 'vitest'
import { defineTransportContract, sampleMessage } from './contract.js'
import { createMockServer, createMockTransport, restoreMockServer } from '../transports/mock.js'
import { MAIL_ERROR_CODES as E, MailError, toMailError } from '../errors.js'
import { flagsFromList, flagsToList } from '../transport.js'

defineTransportContract('mock', async () => {
  const server = createMockServer({ users: { user: 'secret' } })
  return {
    transport: createMockTransport(server, { username: 'user', password: 'secret' }),
    other: createMockTransport(server, { username: 'user', password: 'secret' }),
    badPassword: createMockTransport(server, { username: 'user', password: 'wrong' }),
    deliver: async (path, raw) => server.deliver(path, raw),
    sent: async () => server.sent.map((s) => s.raw),
  }
})

describe('mock server specifics', () => {
  it('survives a snapshot and restore, structured-clone included', async () => {
    const server = createMockServer()
    server.deliver('INBOX', sampleMessage(1), { flags: ['\\Seen'] })
    const copy = restoreMockServer(structuredClone(server.snapshot()))
    const t = createMockTransport(copy, { username: 'user', password: 'password' })
    await t.connect()
    const [env] = await t.fetchEnvelopes('INBOX', { last: 1 })
    expect(env.subject).toBe('Contract message 1')
    expect(env.flags.seen).toBe(true)
    expect((await t.status('INBOX')).uidValidity).toBe((await statusOf(server)).uidValidity)
  })

  it('changes UIDVALIDITY on reset', async () => {
    const server = createMockServer()
    server.deliver('INBOX', sampleMessage(1))
    const before = (await statusOf(server)).uidValidity
    server.resetUidValidity('INBOX')
    expect((await statusOf(server)).uidValidity).not.toBe(before)
  })

  it('refuses connections while offline and drops live ones', async () => {
    const server = createMockServer()
    const t = createMockTransport(server, { username: 'user', password: 'password' })
    await t.connect()
    server.offline = true
    await expect(t.status('INBOX')).rejects.toMatchObject({ code: E.CONNECTION_LOST })
    await expect(t.connect()).rejects.toMatchObject({ code: E.CONNECT_FAILED })
  })
})

describe('errors', () => {
  it('classify retryable failures', () => {
    expect(new MailError(E.CONNECTION_LOST).retryable).toBe(true)
    expect(new MailError(E.AUTH_FAILED).retryable).toBe(false)
  })
  it('wrap foreign errors, keeping known codes from native bridges', () => {
    expect(toMailError({ code: 'TLS_ERROR', message: 'bad cert' })).toMatchObject({
      code: E.TLS_ERROR,
    })
    expect(toMailError(new Error('boom'))).toMatchObject({
      code: E.PROTOCOL_ERROR,
      message: 'boom',
    })
    expect(toMailError({ code: 'EWHATEVER' }).code).toBe(E.PROTOCOL_ERROR)
  })
})

describe('flags', () => {
  it('convert between IMAP lists and MessageFlags', () => {
    const flags = flagsFromList(['\\seen', '\\Flagged', '$Forwarded', '\\Recent'])
    expect(flags).toEqual({
      seen: true,
      flagged: true,
      answered: false,
      draft: false,
      keywords: ['$Forwarded'],
    })
    expect(flagsToList(flags)).toEqual(['\\Seen', '\\Flagged', '$Forwarded'])
  })
})

async function statusOf(server) {
  const t = createMockTransport(server, { username: 'user', password: 'password' })
  await t.connect()
  const s = await t.status('INBOX')
  await t.close()
  return s
}
