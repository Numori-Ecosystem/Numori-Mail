/**
 * Notifications for new mail, on this device only: nothing goes through a
 * server. The sync engine says which messages a sync added; notifications.js
 * decides which are news; the platform shows them:
 *
 *   desktop   the system's notifications, from Electron's main process
 *   phones    the MailCore plugin's native notifications
 *
 * Tapping or clicking one opens its message (or the account's inbox, for a
 * summary) through `open`.
 *
 * Settings (this device only, not synced): notifications on or off, whether
 * they show the sender and subject (off: "1 new message", for lock screens),
 * and accounts to leave out. Nothing is shown while the app is in front, as
 * the list already shows it.
 */
import { Capacitor } from '@capacitor/core'
import { App } from '@capacitor/app'
import db from '~/db.js'
import { newsworthy, notificationKey, notificationsFor, remember } from '~/mail/notifications.js'
import { ownAddresses } from '~/mail/compose.js'
import { mailCorePlugin } from '~/mail/transports/capacitor.js'

const NOTIFIED_KEY = 'notifications.notified'
let started = false
let phone = null

/** The platform's delivery: `{ show, permission, request, onOpen }`, or null (a browser in development). */
function platform() {
  const desktop = typeof window !== 'undefined' ? window.electronAPI?.app : null
  if (desktop?.notify)
    return {
      show: (n) => desktop.notify(n),
      permission: async () => 'granted',
      request: async () => 'granted',
      onOpen: (callback) => desktop.onNotificationClick(callback),
    }
  if (Capacitor.isNativePlatform()) {
    phone ??= mailCorePlugin()
    return {
      show: async (n) => {
        // The background check may have told this one already: whoever
        // claims a message first announces it.
        const { fresh } = await phone.claimNotified({ keys: n.keys ?? [] })
        if (n.keys?.length && !fresh.length) return
        return phone.notify({
          ...n,
          url: `mail.numori.app://open?${new URLSearchParams({
            account: n.accountId,
            ...(n.messageId ? { message: n.messageId } : {}),
          })}`,
        })
      },
      permission: async () => (await phone.notificationPermission()).state,
      request: async () => (await phone.requestNotificationPermission()).state,
      // Taps arrive as mail.numori.app://open links (utils/phoneApp.js).
      onOpen: () => {},
    }
  }
  return null
}

/**
 * The phones' app state. Their WebViews keep running, and keep saying they
 * are visible, while the app is in the background; Capacitor's App plugin
 * knows.
 */
let phoneActive = true
function followPhoneState() {
  App.getState()
    .then(({ isActive }) => (phoneActive = isActive))
    .catch(() => {})
  App.addListener('appStateChange', ({ isActive }) => (phoneActive = isActive))
}

/** The app is in front: the user sees new mail arrive in the list. */
const inFront = () => {
  if (Capacitor.isNativePlatform()) return phoneActive
  return (
    typeof document !== 'undefined' && document.visibilityState === 'visible' && document.hasFocus()
  )
}

export const useNotifications = () => {
  const enabled = usePreference('notifications.enabled', true)
  const preview = usePreference('notifications.preview', true)
  /** Account ids left out. */
  const muted = usePreference('notifications.muted', [])
  const delivery = platform()

  /**
   * Start notifying, once for the app.
   * @param {object} options
   * @param {import('vue').Ref<object[]>} options.accounts
   * @param {(target: { accountId: string, messageId: string | null }) => void} options.open
   */
  function start({ accounts, open }) {
    if (started || !delivery || !import.meta.client) return
    started = true
    if (Capacitor.isNativePlatform()) followPhoneState()
    const { t } = useNuxtApp().$i18n
    const sync = useSyncEngine()
    delivery.onOpen(open)

    let notified = null
    const loadNotified = async () =>
      (notified ??= new Set((await db.appState.get(NOTIFIED_KEY))?.value ?? []))
    // One batch at a time, so two syncs do not both announce a message.
    let queue = Promise.resolve()

    sync.onNewMail((news) => {
      queue = queue
        .then(async () => {
          const account = accounts.value.find((a) => a.id === news.accountId)
          if (!account) return
          const rows = (await db.messages.bulkGet(news.ids)).filter(Boolean)
          if (!rows.length) return
          const folder = await db.folders.get(rows[0].folderId)
          const seen = await loadNotified()
          const fresh = newsworthy({
            messages: rows,
            role: folder?.role ?? null,
            notified: seen,
            own: ownAddresses(account),
            now: Date.now(),
          })
          if (!fresh.length) return
          // Remembered even when not shown: they have been seen in the list.
          const keys = fresh.map(notificationKey)
          for (const key of keys) seen.add(key)
          const list = remember((await db.appState.get(NOTIFIED_KEY))?.value ?? [], keys)
          await db.appState.put({ key: NOTIFIED_KEY, value: list })
          if (!enabled.value || muted.value.includes(account.id) || inFront()) return
          for (const n of notificationsFor(fresh, {
            account,
            preview: preview.value,
            t,
            multipleAccounts: accounts.value.length > 1,
          }))
            await delivery.show({ ...n, channelName: t('notifications.channel') })
        })
        .catch((error) => console.warn('[notifications]', error))
    })
  }

  return {
    supported: !!delivery,
    enabled,
    preview,
    muted,
    start,
    /** 'granted' | 'denied' | 'prompt'. */
    permission: () => delivery?.permission().catch(() => 'denied') ?? Promise.resolve('denied'),
    /** Ask the system, where it asks (Android 13 and later, iOS). */
    request: () => delivery?.request().catch(() => 'denied') ?? Promise.resolve('denied'),
  }
}
