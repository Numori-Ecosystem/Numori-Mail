/**
 * Keeping an OAuth account's refresh token current.
 *
 * Some providers (Microsoft) issue a new refresh token every time one is
 * used. The main process passes the new one here; it replaces the stored one
 * without touching `updatedAt`, so the account keeps running (engine.js
 * leaves the token out of what restarts a runner). Account sync carries it to
 * the other devices, encrypted.
 */
import db from '~/db.js'

/**
 * @param {string} accountId
 * @param {{ method: 'oauth2', provider: string, refreshToken: string }} auth
 */
export async function storeCredentials(accountId, auth) {
  if (auth?.method !== 'oauth2' || typeof auth.refreshToken !== 'string' || !auth.refreshToken)
    return
  await db.accounts
    .where('id')
    .equals(accountId)
    .modify((account) => {
      // Only for the same sign-in: never switch an account to another provider.
      if (account.auth?.method !== 'oauth2' || account.auth.provider !== auth.provider) return
      account.auth = { ...account.auth, refreshToken: auth.refreshToken }
    })
}
