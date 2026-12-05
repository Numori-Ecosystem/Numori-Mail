/**
 * Access tokens for OAuth accounts, in the main process.
 *
 * The app stores only the refresh token (with the account, encrypted when
 * synced). Access tokens live here, in memory, shared by every session of an
 * account, and are refreshed a few minutes before they expire. Concurrent
 * requests share one refresh.
 *
 * Some providers (Microsoft) hand out a new refresh token with each refresh.
 * The new one is remembered as the old one's successor, so a session holding
 * the old token keeps working, and `onRotate` tells the app to store it.
 */
import { MailError, MAIL_ERROR_CODES as E } from '../../../app/mail/errors.js'
import { tokenRequest } from './flow.js'

const EARLY = 5 * 60_000

/**
 * @param {object} options
 * @param {() => Record<string, import('./providers.js').OAuthProvider>} options.providers
 * @param {typeof tokenRequest} [options.request]
 * @param {() => number} [options.now]
 */
export function createTokenStore({ providers, request = tokenRequest, now = Date.now }) {
  /** refresh token → { accessToken, expiresAt, next?: refresh token } */
  const cache = new Map()
  /** refresh token → pending refresh */
  const pending = new Map()

  /** The newest refresh token in a chain of rotations. */
  const latest = (refreshToken) => {
    let token = refreshToken
    for (let i = 0; i < 20 && cache.get(token)?.next; i++) token = cache.get(token).next
    return token
  }

  return {
    latest,

    /** A sign-in just produced these tokens. */
    remember(refreshToken, accessToken, expiresAt) {
      cache.set(refreshToken, { accessToken, expiresAt })
    },

    /** Forget an access token the server refused, so the next request refreshes. */
    invalidate(refreshToken) {
      const entry = cache.get(latest(refreshToken))
      if (entry) entry.expiresAt = 0
    },

    /**
     * A valid access token.
     * @param {string} providerId
     * @param {string} refreshToken
     * @param {{ onRotate?: (refreshToken: string) => void, renew?: boolean, clientId?: string }} [options]
     *   `clientId`: the client the token was issued to, when another platform's
     *   (a public client, so without this one's secret).
     */
    async accessToken(providerId, refreshToken, { onRotate, renew = false, clientId } = {}) {
      const configured = providers()[providerId]
      const provider =
        configured && clientId && clientId !== configured.clientId
          ? { ...configured, clientId, clientSecret: undefined }
          : configured
      if (!provider)
        throw new MailError(
          E.UNSUPPORTED,
          `Sign-in with ${providerId} is not available in this build`,
        )
      const current = latest(refreshToken)
      if (current !== refreshToken) onRotate?.(current)
      const entry = cache.get(current)
      if (!renew && entry?.accessToken && entry.expiresAt - EARLY > now()) return entry.accessToken

      if (!pending.has(current)) {
        const refresh = request(provider, { grant_type: 'refresh_token', refresh_token: current })
          .then((tokens) => {
            const next =
              tokens.refreshToken && tokens.refreshToken !== current ? tokens.refreshToken : null
            cache.set(current, {
              accessToken: tokens.accessToken,
              expiresAt: tokens.expiresAt,
              next,
            })
            if (next)
              cache.set(next, { accessToken: tokens.accessToken, expiresAt: tokens.expiresAt })
            return { accessToken: tokens.accessToken, rotated: next }
          })
          .finally(() => pending.delete(current))
        pending.set(current, refresh)
      }
      const { accessToken, rotated } = await pending.get(current)
      if (rotated) onRotate?.(rotated)
      return accessToken
    },
  }
}
