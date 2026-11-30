import { describe, it, expect } from 'vitest'
import { oauthStatusFor } from '../useAccountSetup.js'

describe('which provider sign-in the setup offers', () => {
  const base = { available: ['google', 'microsoft'], entitlements: {}, signedIn: false }

  it('offers Microsoft sign-in on every plan', () => {
    expect(oauthStatusFor({ ...base, provider: 'microsoft' })).toBe('ready')
  })

  it('offers Google sign-in only with the paid entitlement', () => {
    expect(oauthStatusFor({ ...base, provider: 'google' })).toBe('paidSignedOut')
    expect(oauthStatusFor({ ...base, provider: 'google', signedIn: true })).toBe('paid')
    expect(
      oauthStatusFor({
        ...base,
        provider: 'google',
        signedIn: true,
        entitlements: { googleOAuth: true },
      }),
    ).toBe('ready')
  })

  it('says when this build has no client for the provider', () => {
    expect(oauthStatusFor({ ...base, available: [], provider: 'microsoft' })).toBe('unavailable')
    expect(oauthStatusFor({ ...base, provider: null })).toBeNull()
  })
})
