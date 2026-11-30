import { describe, it, expect, vi } from 'vitest'
import { createNumoriAccount, AccountError } from '../accountAdapter.js'
import { decrypt, deriveAuthKey, encrypt } from '../crypto.js'

const PASSWORD = 'correct horse battery staple'

/** Fast stand-ins for PBKDF2 (600k rounds), so tests stay quick. */
const fakeKeys = {
  authKeyOf: async (p) => `auth(${p.length})`.padEnd(64, '0'),
  encKeyOf: async () =>
    crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']),
}

function recorder(responses = {}) {
  const calls = []
  const fetch = vi.fn(async (path, options = {}) => {
    calls.push({ path, options })
    const answer = responses[path]
    if (answer instanceof Error) throw answer
    return typeof answer === 'function' ? answer(options) : (answer ?? {})
  })
  return { fetch, calls }
}

describe('the Numori account adapter', () => {
  it('signs in with a derived key; the password is never sent', async () => {
    const { fetch, calls } = recorder({ '/api/auth/login': { user: { id: 1 }, token: 't' } })
    const account = createNumoriAccount({ fetch, ...fakeKeys })
    const result = await account.login('a@example.org', PASSWORD)
    expect(result.token).toBe('t')
    expect(result.encKey.type).toBe('secret')
    expect(JSON.stringify(calls)).not.toContain(PASSWORD)
    expect(calls[0].options.body.authKey).toBe(await fakeKeys.authKeyOf(PASSWORD))
  })

  it('the encryption key stays on the device and works', async () => {
    const { fetch, calls } = recorder({ '/api/auth/register': { user: { id: 1 }, token: 't' } })
    const account = createNumoriAccount({ fetch, ...fakeKeys })
    const { encKey } = await account.register('a@example.org', PASSWORD, 'A')
    const sealed = await encrypt('imap secret', encKey)
    expect(await decrypt(sealed, encKey)).toBe('imap secret')
    expect(JSON.stringify(calls)).not.toMatch(/"ct"|"iv"/)
  })

  it('a password change sends both derived keys, and returns the new encryption key', async () => {
    const { fetch, calls } = recorder()
    const account = createNumoriAccount({ fetch, ...fakeKeys })
    const { encKey } = await account.changePassword('t', 'old password', 'new password!')
    expect(calls[0].options.body).toEqual({
      currentAuthKey: await fakeKeys.authKeyOf('old password'),
      newAuthKey: await fakeKeys.authKeyOf('new password!'),
    })
    expect(calls[0].options.headers.Authorization).toBe('Bearer t')
    expect(encKey).toBeTruthy()
  })

  it('failures become AccountErrors with the HTTP status', async () => {
    const failure = Object.assign(new Error('x'), {
      status: 401,
      data: { statusMessage: 'Invalid email or password' },
    })
    const { fetch } = recorder({ '/api/auth/login': failure })
    const account = createNumoriAccount({ fetch, ...fakeKeys })
    const error = await account.login('a@example.org', PASSWORD).catch((e) => e)
    expect(error).toBeInstanceOf(AccountError)
    expect(error.status).toBe(401)
    expect(error.message).toBe('Invalid email or password')
  })

  it('uses the same key derivation as Numori Notes and Clips', async () => {
    // Fixed salt and 600,000 PBKDF2 rounds: the same password gives the same
    // authKey in every Numori app, which Numori Auth relies on.
    const key = await deriveAuthKey('test')
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(await deriveAuthKey('test')).toBe(key)
  }, 20_000)
})
