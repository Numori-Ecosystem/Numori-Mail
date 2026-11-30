/**
 * Runs the encrypted account sync (app/mail/accountSync.js) while a Numori
 * account is signed in: straight after signing in, a moment after any mail
 * account changes, every few minutes, and on coming back online. One sync at
 * a time; a change during a sync schedules one more.
 */
import Dexie from 'dexie'
import db from '~/db.js'
import { syncAccounts } from '~/mail/accountSync.js'

const INTERVAL = 5 * 60_000
const AFTER_CHANGE = 1_500

const state = ref('idle') // 'idle' | 'syncing' | 'error' | 'offline'
const lastSyncedAt = ref(null)
const unreadable = ref(0)
let started = false
let running = null
let again = false
let changeTimer = null
let intervalTimer = null

export const useAccountSync = () => {
  const auth = useAuth()
  const { apiFetch } = useApi()
  const online = useOnline()

  async function run() {
    if (!auth.isSignedIn.value || !auth.encKey.value) return
    if (running) {
      again = true
      return running
    }
    running = (async () => {
      state.value = 'syncing'
      try {
        const token = auth.token.value
        const result = await syncAccounts({
          db,
          encKey: auth.encKey.value,
          send: (body) =>
            apiFetch('/api/accounts/sync', {
              method: 'POST',
              headers: { Authorization: `Bearer ${token}` },
              body,
            }),
        })
        unreadable.value = result.unreadable
        lastSyncedAt.value = Date.now()
        state.value = 'idle'
      } catch (error) {
        const status = error?.status ?? error?.statusCode ?? error?.response?.status
        if (status === 401) await auth.refresh()
        state.value = navigator.onLine ? 'error' : 'offline'
        console.warn('[account sync]', error?.message ?? error)
      } finally {
        running = null
        if (again) {
          again = false
          run()
        }
      }
    })()
    return running
  }

  if (import.meta.client && !started) {
    started = true
    watch(
      () => auth.isSignedIn.value && !!auth.encKey.value,
      (ready) => {
        clearInterval(intervalTimer)
        if (!ready) {
          state.value = 'idle'
          lastSyncedAt.value = null
          unreadable.value = 0
          return
        }
        run()
        intervalTimer = setInterval(run, INTERVAL)
      },
      { immediate: true },
    )
    watch(online, (isOnline) => {
      if (isOnline) run()
    })
    // A change to the accounts table, from this tab, is synced shortly after.
    Dexie.on('storagemutated', (parts) => {
      if (!Object.keys(parts).some((key) => key.includes('/accounts/'))) return
      if (running) {
        again = true
        return
      }
      clearTimeout(changeTimer)
      changeTimer = setTimeout(run, AFTER_CHANGE)
    })
  }

  return { state, lastSyncedAt, unreadable, syncNow: run }
}
