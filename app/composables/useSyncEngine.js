/**
 * The sync engine, as reactive state.
 *
 * One engine for the whole app (module-level), started on the client. It
 * follows the accounts table — adding, editing or removing an account starts,
 * restarts or stops its runner — and reconnects everything when the device
 * comes back online.
 *
 * Exposes each account's sync state for the sidebar, and the handful of
 * engine calls the UI needs: open a folder, fetch a body.
 */
import db from '~/db.js'
import { createSyncEngine } from '~/mail/engine.js'
import { createTransport } from '~/mail/transports/index.js'

let engine = null
const statuses = ref({})
/** Listeners for new mail (notifications). */
const newMailListeners = new Set()

export const useSyncEngine = (accounts) => {
  if (import.meta.client && !engine) {
    engine = createSyncEngine({
      db,
      createTransport,
      isOnline: () => navigator.onLine,
      onStatus: (accountId, status) => {
        statuses.value = { ...statuses.value, [accountId]: status }
      },
      onNewMail: (news) => {
        for (const listener of newMailListeners) listener(news)
      },
    })
  }

  if (engine && accounts) {
    watch(
      accounts,
      (list) => {
        engine.setAccounts(list)
        // Forget statuses of removed accounts.
        const ids = new Set(list.map((a) => a.id))
        const kept = Object.fromEntries(
          Object.entries(statuses.value).filter(([id]) => ids.has(id)),
        )
        if (Object.keys(kept).length !== Object.keys(statuses.value).length) statuses.value = kept
      },
      { immediate: true },
    )

    const online = useOnline()
    watch(online, (isOnline) => {
      if (isOnline) engine.notifyOnline()
    })
  }

  return {
    statuses,
    engine: () => engine,
    watchFolder: (folderId) => engine?.watchFolder(folderId),
    /**
     * Hear about messages a sync added (after a folder's first sync).
     * @param {(news: { accountId: string, path: string, ids: string[] }) => void} listener
     * @returns {() => void} Stop listening.
     */
    onNewMail: (listener) => {
      newMailListeners.add(listener)
      return () => newMailListeners.delete(listener)
    },
    /** Check every account's server now; resolves when they have answered. */
    refresh: (options) => engine?.refreshAll(options) ?? Promise.resolve(),
    fetchBody: (messageId) => engine?.fetchBody(messageId),
    setFlags: (messageIds, change) => engine?.setFlags(messageIds, change),
    loadOlder: (view, count) => engine?.loadOlder(view, count) ?? Promise.resolve(0),
    searchServer: (folders, search) =>
      engine?.searchServer(folders, search) ?? Promise.resolve({ ids: [], failed: [] }),
  }
}
