/**
 * Unit tests for server/api/auth/password.put.js
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import bcrypt from 'bcryptjs'

const mockQuery = vi.fn()
const mockRequireAuth = vi.fn()

vi.mock('../../../utils/db.js', () => ({ query: (...args) => mockQuery(...args) }))
vi.mock('../../../utils/auth.js', () => ({
  requireAuth: (...args) => mockRequireAuth(...args),
}))
vi.mock('../../../utils/session.js', () => ({ revokeAllSessions: vi.fn() }))

globalThis.defineEventHandler = (handler) => handler
globalThis.readBody = vi.fn()
globalThis.createError = (opts) => {
  const err = new Error(opts.statusMessage)
  err.statusCode = opts.statusCode
  return err
}

const handler = (await import('../password.put.js')).default

beforeEach(() => {
  vi.clearAllMocks()
  mockRequireAuth.mockResolvedValue({ userId: 1 })
})

describe('PUT /api/auth/password', () => {
  it('rejects missing newAuthKey', async () => {
    readBody.mockResolvedValue({ currentAuthKey: 'old' })
    await expect(handler({})).rejects.toThrow('Current and new credentials are required')
  })

  it('rejects missing currentAuthKey', async () => {
    readBody.mockResolvedValue({ newAuthKey: 'new' })
    await expect(handler({})).rejects.toThrow('Current and new credentials are required')
  })

  it('rejects wrong currentAuthKey', async () => {
    const correctHash = await bcrypt.hash('correct-key', 4)
    readBody.mockResolvedValue({ currentAuthKey: 'wrong-key', newAuthKey: 'new-key' })
    mockQuery.mockResolvedValueOnce({ rows: [{ password_hash: correctHash }] })
    await expect(handler({})).rejects.toThrow('Current password is incorrect')
  })

  it('rejects if user not found', async () => {
    readBody.mockResolvedValue({ currentAuthKey: 'key', newAuthKey: 'new' })
    mockQuery.mockResolvedValueOnce({ rows: [] })
    await expect(handler({})).rejects.toThrow('User not found')
  })

  it('stores the new hash, drops unreadable synced data, and signs out every session', async () => {
    const currentAuthKey = 'current-auth-key'
    const currentHash = await bcrypt.hash(currentAuthKey, 4)
    const newAuthKey = 'new-auth-key'
    const { revokeAllSessions } = await import('../../../utils/session.js')

    readBody.mockResolvedValue({ currentAuthKey, newAuthKey })
    mockQuery.mockResolvedValueOnce({ rows: [{ password_hash: currentHash }] })
    mockQuery.mockResolvedValue({ rows: [] }) // UPDATE password, then the synced data

    const result = await handler({})
    expect(result).toEqual({ updated: true })
    expect(mockQuery).toHaveBeenCalledTimes(4)
    // Data encrypted with the old password's key is dropped.
    expect(mockQuery.mock.calls[2][0]).toMatch(/DELETE FROM mail_accounts/)
    expect(mockQuery.mock.calls[3][0]).toMatch(/DELETE FROM deleted_mail_accounts/)
    const newHash = mockQuery.mock.calls[1][1][0]
    expect(await bcrypt.compare(newAuthKey, newHash)).toBe(true)
    expect(revokeAllSessions).toHaveBeenCalledWith(1)
  })
})
