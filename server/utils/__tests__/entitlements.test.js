import { describe, it, expect } from 'vitest'
import { entitlementsFor, normalisePlan, planFields } from '../entitlements.js'

describe('entitlements', () => {
  it('Google sign-in is the paid plan’s only extra', () => {
    expect(entitlementsFor('free')).toEqual({ googleOAuth: false })
    expect(entitlementsFor('paid')).toEqual({ googleOAuth: true })
  })

  it('an unknown plan grants nothing extra', () => {
    for (const plan of [undefined, null, '', 'PAID', 'enterprise', 1]) {
      expect(normalisePlan(plan)).toBe('free')
      expect(entitlementsFor(plan).googleOAuth).toBe(false)
    }
  })

  it('payloads carry the plan and its entitlements, as copies', () => {
    const a = planFields('paid')
    a.entitlements.googleOAuth = false
    expect(planFields('paid')).toEqual({ plan: 'paid', entitlements: { googleOAuth: true } })
  })
})
