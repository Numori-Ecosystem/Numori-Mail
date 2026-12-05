/**
 * The sync engine: keeps every account's cache up to date in the background.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * ONE RUNNER PER ACCOUNT
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Each account gets a runner that owns one transport session and does, in
 * order:
 *
 *   connect → folder list → INBOX → the other folders (special ones first)
 *     → IDLE on the inbox (and on whichever folder is open)
 *     → a full refresh every REFRESH_INTERVAL, in case IDLE missed something.
 *
 * Every operation on a runner goes through one queue, so a body download, an
 * IDLE-triggered sync and a periodic refresh never run on the session at the
 * same time. (IMAP has one selected folder per connection; interleaving would
 * corrupt state on a real server, and the queue keeps the mock honest too.)
 *
 * Failures are classified by MailError code:
 *   • retryable (dropped connection, offline, timeout) → reconnect with
 *     exponential backoff, from 2 s up to 5 min, reset by success;
 *   • not retryable (wrong password, bad certificate) → stop, and report the
 *     error so the UI can ask the user to fix the account.
 * Coming back online (`notifyOnline()`) retries every waiting runner at once.
 *
 * The engine is plain JavaScript and reports state through `onStatus`; the
 * Vue wrapper (composables/useSyncEngine.js) turns that into reactive state.
 * ═══════════════════════════════════════════════════════════════════════════
 */
import { FOLDER_ROLES } from '~/utils/folders.js'
import { createAccountSync } from './sync.js'
import { MAIL_ERROR_CODES as E, toMailError } from './errors.js'

export const REFRESH_INTERVAL = 5 * 60_000
const BACKOFF_MIN = 2_000
const BACKOFF_MAX = 5 * 60_000
/** Several IDLE events in quick succession trigger one folder sync. */
const IDLE_DEBOUNCE = 250
/** Inbox bodies downloaded ahead of time for offline reading. */
const PREFETCH_COUNT = 30

/**
 * @typedef {'connecting' | 'syncing' | 'ready' | 'waiting' | 'error' | 'stopped'} RunnerState
 *   `waiting`: a retryable failure, retrying later. `error`: needs the user.
 */

/**
 * @param {object} options
 * @param {import('dexie').Dexie} options.db
 * @param {(account: object) => Promise<import('./transport.js').MailTransport>} options.createTransport
 * @param {(accountId: string, status: { state: RunnerState, error: Error | null, lastSyncedAt: number | null }) => void} [options.onStatus]
 * @param {(news: { accountId: string, path: string, ids: string[] }) => void} [options.onNewMail]
 *   Messages a sync added to a folder, after its first sync (notifications).
 * @param {() => boolean} [options.isOnline]
 * @param {(fn: () => void, ms: number) => any} [options.setTimer] For tests.
 * @param {(id: any) => void} [options.clearTimer]
 */
export function createSyncEngine({
  db,
  createTransport,
  onStatus = () => {},
  onNewMail = () => {},
  isOnline = () => true,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  /** accountId → runner */
  const runners = new Map()

  function createRunner(account) {
    let transport = null
    let sync = null
    let state = 'stopped'
    let error = null
    let lastSyncedAt = null
    let stopped = false
    let backoff = BACKOFF_MIN
    let retryTimer = null
    let refreshTimer = null
    /** path → stop function */
    const idles = new Map()
    /** path → debounce timer */
    const pending = new Map()
    let watchedPath = null
    let queue = Promise.resolve()

    const report = (next, err = null) => {
      state = next
      error = err
      onStatus(account.id, { state, error, lastSyncedAt })
    }

    /** Run `fn` after everything already queued; failures go to `fail`. */
    const enqueue = (fn) => {
      const run = queue.then(async () => {
        if (stopped) return undefined
        return fn()
      })
      queue = run.catch(() => {})
      return run
    }

    async function teardownSession() {
      for (const stop of idles.values()) await stop().catch(() => {})
      idles.clear()
      for (const t of pending.values()) clearTimer(t)
      pending.clear()
      clearTimer(refreshTimer)
      refreshTimer = null
      const old = transport
      transport = null
      sync = null
      await old?.close().catch(() => {})
    }

    function fail(err) {
      const mailError = toMailError(err)
      if (stopped) return
      // Tear down in the background; a dead session cannot be trusted.
      teardownSession()
      if (mailError.retryable || !isOnline()) {
        report('waiting', mailError)
        clearTimer(retryTimer)
        retryTimer = setTimer(start, backoff)
        backoff = Math.min(BACKOFF_MAX, backoff * 2)
      } else {
        report('error', mailError)
      }
    }

    /** Tell the app about messages a sync added (not a folder's first sync). */
    function announce(path, result) {
      if (!result?.newIds?.length || result.firstSync) return
      try {
        onNewMail({ accountId: account.id, path, ids: result.newIds })
      } catch {
        // A listener's failure is not a sync failure.
      }
    }

    async function syncFolders(paths) {
      for (const path of paths) {
        if (stopped || !sync) return
        announce(path, await sync.syncFolder(path))
      }
    }

    /** Inbox first, then special folders in role order, then the rest. */
    async function inboxPath() {
      const inbox = await db.folders
        .where('accountId')
        .equals(account.id)
        .filter((f) => f.role === 'inbox')
        .first()
      return inbox?.path ?? null
    }

    async function orderedPaths() {
      const folders = await db.folders.where('accountId').equals(account.id).toArray()
      const rank = (f) => (f.role ? FOLDER_ROLES.indexOf(f.role) : FOLDER_ROLES.length)
      return folders
        .filter((f) => f.selectable !== false)
        .sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path))
        .map((f) => f.path)
    }

    async function fullSync({ listFolders = true } = {}) {
      report('syncing', null)
      if (listFolders) await sync.syncFolders()
      await syncFolders(await orderedPaths())
      lastSyncedAt = Date.now()
      report('ready', null)
      schedulePrefetch()
    }

    /**
     * Download recent inbox bodies so they can be read offline. Queued behind
     * everything else and best-effort: a failure here is not a sync failure.
     */
    function schedulePrefetch(limit = PREFETCH_COUNT) {
      enqueue(async () => {
        const inbox = await inboxPath()
        if (inbox && sync) await sync.prefetchBodies(inbox, { limit })
      }).catch(() => {})
    }

    async function idleOn(path) {
      if (!transport?.capabilities.idle || idles.has(path)) return
      const stop = await transport.idle(path, (event) => {
        if (event.type === 'folders') {
          enqueue(async () => {
            await sync.syncFolders()
          }).catch(fail)
          return
        }
        clearTimer(pending.get(path))
        pending.set(
          path,
          setTimer(() => {
            pending.delete(path)
            enqueue(async () => {
              const result = await sync.syncFolder(path)
              announce(path, result)
              lastSyncedAt = Date.now()
              onStatus(account.id, { state, error, lastSyncedAt })
              if (result.added) schedulePrefetch(Math.min(PREFETCH_COUNT, result.added + 5))
            }).catch(fail)
          }, IDLE_DEBOUNCE),
        )
      })
      idles.set(path, stop)
    }

    function scheduleRefresh() {
      clearTimer(refreshTimer)
      refreshTimer = setTimer(() => {
        enqueue(fullSync).then(scheduleRefresh).catch(fail)
      }, REFRESH_INTERVAL)
    }

    async function start() {
      clearTimer(retryTimer)
      retryTimer = null
      if (stopped) return
      if (!isOnline()) {
        report('waiting', toMailError({ code: E.OFFLINE, message: 'Offline' }))
        return
      }
      await enqueue(async () => {
        report('connecting', null)
        transport = await createTransport(account)
        const mine = transport
        transport.onClose((err) => {
          // Only the current session's death matters; an old one closing
          // after a reconnect is expected.
          if (transport === mine) fail(err)
        })
        await transport.connect()
        sync = createAccountSync({ db, account, transport })
        // Listen before the first sync, so mail that arrives while it runs is
        // not missed until the next refresh. Push events queue behind it.
        report('syncing', null)
        await sync.syncFolders()
        const inbox = await inboxPath()
        if (inbox) await idleOn(inbox)
        if (watchedPath && watchedPath !== inbox) await idleOn(watchedPath).catch(() => {})
        await fullSync({ listFolders: false })
        backoff = BACKOFF_MIN
        scheduleRefresh()
      }).catch(fail)
    }

    return {
      account,
      start,
      get state() {
        return state
      },
      /** Retry now if waiting (e.g. the network came back). */
      wake() {
        if (state === 'waiting') {
          backoff = BACKOFF_MIN
          start()
        }
      },
      /**
       * Check the server now: the user asked (pull to refresh), or the app
       * came back to the foreground, where a phone may have dropped the
       * connection without telling anyone. A dead session fails here and
       * reconnects; a waiting one retries at once. One that failed for good
       * (a refused password) is only tried again when the user asks, so
       * coming back to the app does not keep failing sign-ins.
       *
       * @param {{ user?: boolean }} [options] `user`: the user asked.
       */
      refresh({ user = false } = {}) {
        if (stopped || (state === 'error' && !user)) return Promise.resolve()
        if (state === 'waiting' || state === 'error' || !sync) {
          backoff = BACKOFF_MIN
          return start()
        }
        clearTimer(refreshTimer)
        return enqueue(() => fullSync({ listFolders: false }))
          .then(scheduleRefresh)
          .catch(fail)
      },
      async stop() {
        stopped = true
        clearTimer(retryTimer)
        await queue
        await teardownSession()
        report('stopped', null)
      },
      /** Sync one folder now (e.g. the user opened it). */
      syncFolder(path) {
        if (!sync) return Promise.resolve()
        return enqueue(async () => {
          const result = await sync.syncFolder(path)
          announce(path, result)
          return result
        }).catch((err) => {
          fail(err)
          throw err
        })
      },
      /** Keep a folder live while it is open. Unwatches the previous one. */
      async watch(path) {
        const inbox = await inboxPath()
        const previous = watchedPath
        watchedPath = path
        if (!transport) return
        if (previous && previous !== inbox && previous !== path && idles.has(previous)) {
          await idles
            .get(previous)()
            .catch(() => {})
          idles.delete(previous)
        }
        if (path) await enqueue(() => idleOn(path)).catch(() => {})
      },
      /** Fetch the next page of older messages of a folder. */
      loadOlder(path, count) {
        if (!sync) return Promise.resolve(0)
        return enqueue(() => sync.loadOlder(path, count))
      },
      fetchBody(messageId) {
        if (!sync) return Promise.reject(toMailError({ code: E.OFFLINE, message: 'Not connected' }))
        return enqueue(() => sync.fetchBody(messageId))
      },
      /** Search folders on the server, one after another in the queue. */
      async searchFolders(paths, search) {
        if (!sync) throw toMailError({ code: E.OFFLINE, message: 'Not connected' })
        if (transport && transport.capabilities.search === false) return []
        const ids = []
        for (const path of paths)
          ids.push(...(await enqueue(() => sync.searchFolder(path, search))))
        return ids
      },
      /** The live transport, for actions (move, flag, send). Null when disconnected. */
      get transport() {
        return transport
      },
      /** Run a function against the live transport, in the queue. */
      run(fn) {
        if (!transport)
          return Promise.reject(toMailError({ code: E.OFFLINE, message: 'Not connected' }))
        return enqueue(() => fn(transport, sync))
      },
    }
  }

  /**
   * Stable fingerprint of what a runner depends on. A refresh token the
   * provider rotated is left out: the running session already uses the new
   * one, and storing it must not restart the account. A new sign-in bumps
   * `updatedAt`.
   */
  const fingerprint = (account) =>
    JSON.stringify([
      account.protocol,
      account.incoming,
      account.outgoing,
      account.auth?.method === 'oauth2'
        ? { method: 'oauth2', provider: account.auth.provider }
        : account.auth,
      account.updatedAt,
    ])
  const prints = new Map()

  return {
    /**
     * Make the set of runners match `accounts`: start new ones, stop removed
     * ones, restart ones whose settings changed.
     *
     * @param {object[]} accounts
     */
    async setAccounts(accounts) {
      const wanted = new Map(accounts.filter((a) => !a.disabled).map((a) => [a.id, a]))
      for (const [id, runner] of [...runners]) {
        const next = wanted.get(id)
        if (!next || fingerprint(next) !== prints.get(id)) {
          runners.delete(id)
          prints.delete(id)
          await runner.stop()
        }
      }
      for (const [id, account] of wanted) {
        if (runners.has(id)) continue
        const runner = createRunner(account)
        runners.set(id, runner)
        prints.set(id, fingerprint(account))
        runner.start()
      }
    },

    runner: (accountId) => runners.get(accountId) ?? null,

    /** Check every account's server now (see the runner's `refresh`). */
    refreshAll: (options) => Promise.all([...runners.values()].map((r) => r.refresh(options))),

    /** Fetch a body through the message's account. */
    async fetchBody(messageId) {
      const message = await db.messages.get(messageId)
      const runner = message && runners.get(message.accountId)
      if (!runner) throw toMailError({ code: E.OFFLINE, message: 'Account not running' })
      return runner.fetchBody(messageId)
    },

    /**
     * Fetch older messages for a view whose local cache has run out: one
     * folder, or every inbox for the unified views.
     *
     * @param {object} view `{ type: 'folder', folderId }` or `{ type: 'smart', id }`.
     * @param {number} [count]
     */
    async loadOlder(view, count = 200) {
      const folders =
        view.type === 'folder'
          ? [await db.folders.get(view.folderId)].filter(Boolean)
          : await db.folders.where('role').equals('inbox').toArray()
      const results = await Promise.all(
        folders.map(
          (f) =>
            runners
              .get(f.accountId)
              ?.loadOlder(f.path, count)
              .catch(() => 0) ?? 0,
        ),
      )
      return results.reduce((a, b) => a + b, 0)
    },

    /**
     * Search folders on their servers; accounts in parallel. An account that
     * is offline or fails is reported, not fatal: the others still answer.
     *
     * @param {object[]} folders Folder rows to search.
     * @param {{ criteria: object, texts: string[] }} search
     * @returns {Promise<{ ids: string[], failed: string[] }>} Matches (local
     *   ids) and the ids of accounts that could not search.
     */
    async searchServer(folders, search) {
      const byAccount = new Map()
      for (const f of folders) {
        if (!byAccount.has(f.accountId)) byAccount.set(f.accountId, [])
        byAccount.get(f.accountId).push(f.path)
      }
      const ids = []
      const failed = []
      await Promise.all(
        [...byAccount].map(async ([accountId, paths]) => {
          const runner = runners.get(accountId)
          try {
            if (!runner) throw toMailError({ code: E.OFFLINE, message: 'Account not running' })
            ids.push(...(await runner.searchFolders(paths, search)))
          } catch {
            failed.push(accountId)
          }
        }),
      )
      return { ids, failed }
    },

    /** Keep the open folder live, and sync it now. */
    async watchFolder(folderId) {
      const folder = folderId ? await db.folders.get(folderId) : null
      for (const [id, runner] of runners) {
        await runner.watch(folder && folder.accountId === id ? folder.path : null)
      }
      if (folder)
        await runners
          .get(folder.accountId)
          ?.syncFolder(folder.path)
          .catch(() => {})
    },

    /**
     * Change flags on the server for cached messages, grouped by account and
     * folder. Each change runs in its account's queue, so it reaches the
     * server before any sync queued after it can read the old state back.
     *
     * @param {string[]} messageIds
     * @param {{ add?: string[], remove?: string[] }} change
     */
    async setFlags(messageIds, change) {
      const messages = (await db.messages.bulkGet(messageIds)).filter(Boolean)
      const groups = new Map()
      for (const m of messages) {
        const key = `${m.accountId}\u0000${m.folderId}`
        if (!groups.has(key))
          groups.set(key, { accountId: m.accountId, folderId: m.folderId, uids: [] })
        groups.get(key).uids.push(m.uid)
      }
      await Promise.all(
        [...groups.values()].map(async ({ accountId, folderId, uids }) => {
          const runner = runners.get(accountId)
          const folder = await db.folders.get(folderId)
          if (!runner || !folder) return
          await runner.run((transport) => transport.setFlags(folder.path, uids, change))
        }),
      )
    },

    /** Re-sync one folder of one account now. */
    syncFolder(accountId, path) {
      return runners.get(accountId)?.syncFolder(path) ?? Promise.resolve()
    },

    notifyOnline() {
      for (const runner of runners.values()) runner.wake()
    },

    async stopAll() {
      await Promise.all([...runners.values()].map((r) => r.stop()))
      runners.clear()
      prints.clear()
    },
  }
}
