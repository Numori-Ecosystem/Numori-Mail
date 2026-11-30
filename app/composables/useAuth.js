/**
 * The Numori account, as app state: who is signed in, their plan, and the
 * key that encrypts what is synced. Optional: Numori Mail works fully without
 * an account; signing in adds encrypted sync of the mail account settings
 * between devices (Task 14).
 *
 * One state for the whole app (module level), restored once on the client.
 * The token and the encryption key are kept in the `appState` table, as in
 * Numori Notes and Clips, so a restart does not ask for the password again.
 * The calls themselves go through utils/accountAdapter.js, which is what
 * Numori Auth will replace.
 */
import db from '~/db.js'
import { createNumoriAccount, AccountError } from '~/utils/accountAdapter.js'
import { exportKey, importKey } from '~/utils/crypto.js'

const user = ref(null)
const token = ref(null)
/** AES-GCM key for synced data. Never sent anywhere. */
const encKey = shallowRef(null)
const loading = ref(false)
const error = ref(null)
/** A stored session turned out to be signed out elsewhere. */
const sessionEnded = ref(false)
let restored = null
let account = null

const TOKEN_KEY = 'auth_token'
const ENC_KEY = 'enc_key'

async function remember(nextToken, nextKey) {
  token.value = nextToken
  encKey.value = nextKey
  await db.appState.bulkPut([
    { key: TOKEN_KEY, value: nextToken },
    { key: ENC_KEY, value: await exportKey(nextKey) },
  ])
}

async function forget() {
  token.value = null
  user.value = null
  encKey.value = null
  await db.appState.bulkDelete([TOKEN_KEY, ENC_KEY])
}

export const useAuth = () => {
  const { apiFetch } = useApi()
  if (!account) account = createNumoriAccount({ fetch: apiFetch })

  const isSignedIn = computed(() => !!token.value && !!user.value)
  const entitlements = computed(() => user.value?.entitlements ?? {})

  /** Run a call with loading and error state; errors are kept and rethrown. */
  async function run(fn) {
    loading.value = true
    error.value = null
    try {
      return await fn()
    } catch (err) {
      error.value = err instanceof AccountError ? err : new AccountError(err?.message ?? 'Failed')
      throw error.value
    } finally {
      loading.value = false
    }
  }

  /**
   * Restore the stored session. A 401 means it was signed out (elsewhere, or
   * it expired): forget it. Anything else (offline, the server down) keeps it,
   * so the app stays signed in and retries later.
   */
  function restore() {
    if (!import.meta.client) return Promise.resolve()
    if (restored) return restored
    restored = (async () => {
      const [storedToken, storedKey] = await db.appState.bulkGet([TOKEN_KEY, ENC_KEY])
      if (!storedToken?.value) return
      token.value = storedToken.value
      encKey.value = storedKey?.value ? await importKey(storedKey.value) : null
      try {
        user.value = await account.me(token.value)
      } catch (err) {
        if (err.status === 401) {
          await forget()
          sessionEnded.value = true
        } else {
          console.warn('[auth] could not reach the account service; staying signed in', err.message)
        }
      }
    })()
    return restored
  }

  const register = (email, password, name) =>
    run(async () => {
      const result = await account.register(email, password, name)
      await remember(result.token, result.encKey)
      user.value = result.user
      sessionEnded.value = false
      return result.user
    })

  const login = (email, password) =>
    run(async () => {
      const result = await account.login(email, password)
      await remember(result.token, result.encKey)
      user.value = result.user
      sessionEnded.value = false
      return result.user
    })

  async function logout() {
    if (token.value) await account.logout(token.value).catch(() => {})
    await forget()
  }

  const refresh = async () => {
    if (!token.value) return
    try {
      user.value = await account.me(token.value)
    } catch (err) {
      if (err.status === 401) await forget()
    }
  }

  const updateProfile = (fields) =>
    run(async () => {
      const updated = await account.updateProfile(token.value, fields)
      user.value = { ...user.value, ...updated }
    })

  /** Every session is signed out afterwards, this one included: sign in again with the new password. */
  const changePassword = (currentPassword, newPassword) =>
    run(async () => {
      await account.changePassword(token.value, currentPassword, newPassword)
      await forget()
    })

  const remove = (password) =>
    run(async () => {
      await account.remove(token.value, 'account', password)
      await forget()
    })

  const sendVerification = () => run(() => account.sendVerification(token.value))
  const verifyEmail = (code) =>
    run(async () => {
      await account.verifyEmail(token.value, code)
      user.value = { ...user.value, emailVerified: true }
    })

  const forgotPassword = (email) => run(() => account.forgotPassword(email))
  const verifyRecovery = (email, code) => run(() => account.verifyRecovery(email, code))
  const resetPassword = (recoveryToken, newPassword) =>
    run(async () => {
      const result = await account.resetPassword(recoveryToken, newPassword)
      await remember(result.token, result.encKey)
      user.value = result.user
    })

  const setPasswordRecovery = (enabled) =>
    run(async () => {
      await account.setPasswordRecovery(token.value, enabled)
      user.value = { ...user.value, passwordRecoveryEnabled: enabled }
    })

  const sessions = () => account.sessions(token.value)
  const revokeSession = (id) => account.revokeSession(token.value, id)
  const revokeOtherSessions = () => account.revokeOtherSessions(token.value)
  const setSessionDuration = (seconds) =>
    run(async () => {
      await account.setSessionDuration(token.value, seconds)
      user.value = { ...user.value, sessionDuration: seconds }
    })

  return {
    user,
    token,
    encKey,
    loading,
    error,
    sessionEnded,
    isSignedIn,
    entitlements,
    restore,
    register,
    login,
    logout,
    refresh,
    updateProfile,
    changePassword,
    remove,
    sendVerification,
    verifyEmail,
    forgotPassword,
    verifyRecovery,
    resetPassword,
    setPasswordRecovery,
    sessions,
    revokeSession,
    revokeOtherSessions,
    setSessionDuration,
  }
}
