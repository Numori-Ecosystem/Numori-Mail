/**
 * Plans and what they include.
 *
 * Numori charges for things that cost Numori money, never for features
 * (see numori-website, "Pricing"). Numori Mail costs almost nothing to run:
 * mail goes straight from the device to the user's own mail servers, and the
 * Numori account only stores a small encrypted copy of the account settings.
 *
 * The one exception is signing in with Google. Google requires a yearly
 * third-party security assessment (CASA) of any app that reads Gmail through
 * OAuth, which Numori has to pay for. Until that cost is covered, Google
 * sign-in is part of the paid plan. Gmail itself works on every plan, with an
 * app password. The aim is to make Google sign-in free as well.
 *
 * Entitlements are computed here from the plan and sent to the app; the app
 * never decides them itself. Anything that costs Numori nothing is `true` on
 * every plan and is not listed, so a missing entitlement means "allowed".
 */

/** Plan identifiers stored in `users.plan`. */
export const PLANS = ['free', 'paid']

/** @type {Record<string, Record<string, boolean>>} */
const ENTITLEMENTS = {
  free: { googleOAuth: false },
  paid: { googleOAuth: true },
}

/**
 * The plan a stored value means; unknown values fall back to free, so a typo
 * in the database can never grant anything.
 *
 * @param {unknown} plan
 * @returns {'free' | 'paid'}
 */
export const normalisePlan = (plan) => (PLANS.includes(plan) ? plan : 'free')

/**
 * What a plan includes.
 *
 * @param {unknown} plan
 * @returns {Record<string, boolean>}
 */
export const entitlementsFor = (plan) => ({ ...ENTITLEMENTS[normalisePlan(plan)] })

/**
 * The plan fields every user payload carries.
 *
 * @param {unknown} plan
 * @returns {{ plan: 'free' | 'paid', entitlements: Record<string, boolean> }}
 */
export const planFields = (plan) => ({
  plan: normalisePlan(plan),
  entitlements: entitlementsFor(plan),
})
