/**
 * The Numori account, as a protocol: everything the app asks of the account
 * service, in one place.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY AN ADAPTER
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Today the account lives on this app's own server (server/api/auth/*, the
 * same API as Numori Notes and Numori Clips). Numori is moving to one shared
 * sign-in, Numori Auth. When it arrives, only this file changes: the
 * composable (useAuth), the screens and the encrypted account sync talk to
 * the functions below and nothing else.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE PASSWORD NEVER LEAVES THE DEVICE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * As in Numori Notes (utils/crypto.js), the password is stretched on the
 * device into two independent keys:
 *   • authKey — sent instead of the password; the server stores a bcrypt
 *     hash of it;
 *   • encKey  — the AES-GCM key that encrypts the mail account settings
 *     before they are synced. It is never sent anywhere, so the server (and
 *     Numori) cannot read what it stores.
 * Calls that sign in therefore return the encKey alongside the session.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { deriveAuthKey, deriveEncKey } from './crypto.js'

/** Error from the account service, with its HTTP status and server message. */
export class AccountError extends Error {
  constructor(message, status = 0) {
    super(message)
    this.name = 'AccountError'
    this.status = status
  }
}

/**
 * @param {object} options
 * @param {(path: string, options?: object) => Promise<any>} options.fetch
 *   `$fetch`-style: resolves with parsed JSON, rejects with `{ status, data }`.
 * @param {(password: string) => Promise<string>} [options.authKeyOf] For tests.
 * @param {(password: string) => Promise<CryptoKey>} [options.encKeyOf] For tests.
 */
export function createNumoriAccount({ fetch, authKeyOf = deriveAuthKey, encKeyOf = deriveEncKey }) {
  const bearer = (token) => ({ Authorization: `Bearer ${token}` })

  /** Call the service, turning failures into AccountErrors. */
  async function call(path, options = {}) {
    try {
      return await fetch(path, options)
    } catch (error) {
      const status = error?.status ?? error?.statusCode ?? error?.response?.status ?? 0
      const message =
        error?.data?.statusMessage ?? error?.statusMessage ?? error?.message ?? 'Request failed'
      throw new AccountError(message, status)
    }
  }

  /** Sign in or register: derive both keys, send only the authKey. */
  async function signIn(path, email, password, extra = {}) {
    const [authKey, encKey] = await Promise.all([authKeyOf(password), encKeyOf(password)])
    const data = await call(path, { method: 'POST', body: { email, authKey, ...extra } })
    return { user: data.user, token: data.token, encKey }
  }

  return {
    register: (email, password, name = '') =>
      signIn('/api/auth/register', email, password, { name }),
    login: (email, password) => signIn('/api/auth/login', email, password),
    logout: (token) => call('/api/auth/logout', { method: 'POST', headers: bearer(token) }),
    me: (token) => call('/api/auth/me', { headers: bearer(token) }),

    updateProfile: (token, { name, email }) =>
      call('/api/auth/profile', { method: 'PUT', headers: bearer(token), body: { name, email } }),

    /**
     * Change the password. The encKey changes with it, so whatever was
     * encrypted with the old one must be re-encrypted (the caller does this
     * before calling, while it still has both keys; see Task 14).
     */
    async changePassword(token, currentPassword, newPassword) {
      const [currentAuthKey, newAuthKey, encKey] = await Promise.all([
        authKeyOf(currentPassword),
        authKeyOf(newPassword),
        encKeyOf(newPassword),
      ])
      await call('/api/auth/password', {
        method: 'PUT',
        headers: bearer(token),
        body: { currentAuthKey, newAuthKey },
      })
      return { encKey }
    },

    /** Confirm with the password, then delete the account (or only its data). */
    async remove(token, type, password) {
      const authKey = await authKeyOf(password)
      return call('/api/auth/delete', {
        method: 'POST',
        headers: bearer(token),
        body: { type, authKey },
      })
    },

    sendVerification: (token) =>
      call('/api/auth/send-verification', { method: 'POST', headers: bearer(token) }),
    verifyEmail: (token, code) =>
      call('/api/auth/verify-email', { method: 'POST', headers: bearer(token), body: { code } }),

    forgotPassword: (email) =>
      call('/api/auth/forgot-password', { method: 'POST', body: { email } }),
    verifyRecovery: (email, code) =>
      call('/api/auth/verify-recovery', { method: 'POST', body: { email, code } }).then(
        (d) => d.recoveryToken,
      ),
    /** A new password after recovery. Data encrypted with the old key cannot be recovered. */
    async resetPassword(recoveryToken, newPassword) {
      const [newAuthKey, encKey] = await Promise.all([
        authKeyOf(newPassword),
        encKeyOf(newPassword),
      ])
      const data = await call('/api/auth/reset-password', {
        method: 'POST',
        body: { recoveryToken, newAuthKey },
      })
      return { user: data.user, token: data.token, encKey }
    },
    setPasswordRecovery: (token, enabled) =>
      call('/api/auth/security', {
        method: 'PUT',
        headers: bearer(token),
        body: { passwordRecoveryEnabled: enabled },
      }),

    sessions: (token) => call('/api/auth/sessions', { headers: bearer(token) }),
    revokeSession: (token, id) =>
      call(`/api/auth/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: bearer(token),
      }),
    revokeOtherSessions: (token) =>
      call('/api/auth/sessions', { method: 'DELETE', headers: bearer(token) }),
    setSessionDuration: (token, seconds) =>
      call('/api/auth/session-duration', {
        method: 'PUT',
        headers: bearer(token),
        body: { duration: seconds },
      }),
  }
}
