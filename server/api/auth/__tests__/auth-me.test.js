/**
 * GET /api/auth/me reports the plan and what it includes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockQuery = vi.fn()
vi.mock('../../../utils/db.js', () => ({ query: (...args) => mockQuery(...args) }))
vi.mock('../../../utils/auth.js', () => ({ requireAuth: vi.fn(async () => ({ userId: 7 })) }))

globalThis.defineEventHandler = (handler) => handler
globalThis.createError = (opts) => {
  const err = new Error(opts.statusMessage)
  err.statusCode = opts.statusCode
  return err
}

const handler = (await import('../me.get.js')).default
const row = (extra) => ({
  id: 7,
  email: 'a@example.org',
  name: 'A',
  created_at: '2026-01-01',
  email_verified: true,
  ...extra,
})

beforeEach(() => vi.clearAllMocks())

describe('GET /api/auth/me', () => {
  it('a paid account may sign in with Google', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [row({ plan: 'paid' })] })
    const me = await handler({})
    expect(me.plan).toBe('paid')
    expect(me.entitlements).toEqual({ googleOAuth: true })
  })

  it('a free account, or an unrecognised plan, may not', async () => {
    for (const plan of ['free', 'gold', null]) {
      mockQuery.mockResolvedValueOnce({ rows: [row({ plan })] })
      const me = await handler({})
      expect(me.plan).toBe('free')
      expect(me.entitlements.googleOAuth).toBe(false)
    }
  })

  it('never returns the password hash', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [row({ plan: 'free', password_hash: 'x' })] })
    const me = await handler({})
    expect(JSON.stringify(me)).not.toContain('password')
    expect(mockQuery.mock.calls[0][0]).not.toMatch(/password_hash/)
  })
})
