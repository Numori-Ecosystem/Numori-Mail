/**
 * The state behind the three panes: accounts and folders for the sidebar, the
 * current view and its messages for the list, and the open message.
 *
 * Everything is read through live queries, so anything that writes to the
 * local database — the sync engine, a flag change, the fixture seeder — shows
 * up here without being told. Called once, by pages/index.vue, which passes
 * the pieces down as props (the same arrangement as Numori Notes).
 */
import Dexie from 'dexie'
import db from '~/db.js'
import { buildFolderTree } from '~/utils/folders.js'
import { parseViewKey, queryView, smartCounts, viewKey } from '~/utils/mailbox.js'
import { isEmptyQuery, parseQuery, searchLocal } from '~/mail/search.js'

/** Rows loaded per page of the message list. */
const PAGE_SIZE = 200

/**
 * @param {object} [options]
 * @param {(ids: string[]) => Promise<unknown>} [options.markRead]
 *   Marks messages read, locally at once and then on the server (the action
 *   queue in app/mail/actions.js).
 * @param {(view: object, count: number) => Promise<number>} [options.fetchOlder]
 *   Fetches older messages from the server when the cache runs out.
 */
export const useMailbox = ({ markRead = async () => {}, fetchOlder = async () => 0 } = {}) => {
  const { t } = useI18n()

  // ── Accounts and folders ──
  const { value: accounts } = useLiveQuery(() => db.accounts.orderBy('sortOrder').toArray(), [])
  const { value: folders } = useLiveQuery(() => db.folders.toArray(), [])
  const { value: flaggedCount } = useLiveQuery(async () => {
    const excluded = new Set(
      (await db.folders.toArray())
        .filter((f) => f.role === 'trash' || f.role === 'junk')
        .map((f) => f.id),
    )
    return db.messages
      .where('flagged')
      .equals(1)
      .filter((m) => !excluded.has(m.folderId))
      .count()
  }, 0)

  const accountsById = computed(() => new Map(accounts.value.map((a) => [a.id, a])))
  const foldersById = computed(() => new Map(folders.value.map((f) => [f.id, f])))
  const hasAccounts = computed(() => accounts.value.length > 0)
  const multipleAccounts = computed(() => accounts.value.length > 1)

  /** Localised folder label: special folders get translated names. */
  const folderLabel = (folder) =>
    folder.role && folder.parentPath === null ? t(`folders.${folder.role}`) : folder.name

  /** Each account with its folder tree, in account order. */
  const accountTrees = computed(() =>
    accounts.value.map((account) => ({
      account,
      nodes: buildFolderTree(
        folders.value.filter((f) => f.accountId === account.id),
        { label: folderLabel },
      ),
    })),
  )

  const counts = computed(() => smartCounts(folders.value, flaggedCount.value))

  // ── Current view ──
  const storedView = usePreference('mailbox.view', 'smart:inbox')
  const view = computed({
    get: () => parseViewKey(storedView.value) ?? { type: 'smart', id: 'inbox' },
    set: (next) => {
      storedView.value = viewKey(next)
    },
  })
  const currentViewKey = computed(() => viewKey(view.value))

  // ── Search ──
  // While there is a query, the list shows its results instead of the view,
  // so selection, the reader and every action work on them unchanged.
  const searchText = ref('')
  /** Ids the servers matched for the current query. */
  const serverMatches = ref([])
  const searchQuery = computed(() => parseQuery(searchText.value))
  const searching = computed(() => !isEmptyQuery(searchQuery.value))
  watch(searchText, () => {
    serverMatches.value = []
  })

  const viewTitle = computed(() => {
    if (searching.value) return t('search.title')
    const v = view.value
    if (v.type === 'smart') {
      if (v.id === 'inbox' && !multipleAccounts.value) return t('folders.inbox')
      return t(`smart.${v.id}`)
    }
    const folder = foldersById.value.get(v.folderId)
    return folder ? folderLabel(folder) : ''
  })

  /** The account a folder view belongs to; null for smart views. */
  const viewAccount = computed(() => {
    if (view.value.type !== 'folder') return null
    const folder = foldersById.value.get(view.value.folderId)
    return folder ? (accountsById.value.get(folder.accountId) ?? null) : null
  })

  // A folder view whose folder no longer exists (account removed, folder
  // deleted on the server) falls back to the unified inbox.
  watch(foldersById, (map) => {
    if (view.value.type === 'folder' && map.size > 0 && !map.has(view.value.folderId)) {
      view.value = { type: 'smart', id: 'inbox' }
    }
  })

  // ── Messages ──
  const limit = ref(PAGE_SIZE)
  // Messages opened in this view, kept in the unread view once read.
  const kept = ref([])
  const { value: viewMessages, loading: viewLoading } = useLiveQuery(
    () => queryView(db, view.value, { limit: limit.value, keep: kept.value }),
    [],
    () => [currentViewKey.value, limit.value, kept.value],
  )

  // Search results are not a live query. A search reads every cached message
  // (and bodies), so while the sync engine is writing — which during the first
  // sync or a prefetch is all the time — Dexie would restart it on every write
  // and it would never deliver. Instead it runs when the query changes, and
  // again at most every 400 ms while the database changes, so a flag or a
  // move still shows in the results.
  const searchResults = shallowRef([])
  const searchLoading = ref(false)
  let searchRun = 0
  async function runSearch() {
    const mine = ++searchRun
    searchLoading.value = true
    try {
      const rows = await searchLocal(db, searchQuery.value, { include: serverMatches.value })
      if (mine === searchRun) searchResults.value = rows
    } catch (error) {
      console.error('[mailbox] search', error)
    } finally {
      if (mine === searchRun) searchLoading.value = false
    }
  }
  watch([searchText, serverMatches], () => {
    if (searching.value) runSearch()
    else {
      searchRun++
      searchResults.value = []
    }
  })
  const refreshSearch = useThrottleFn(() => searching.value && runSearch(), 400, true)
  if (import.meta.client) {
    Dexie.on('storagemutated', refreshSearch)
    if (getCurrentScope())
      onScopeDispose(() => Dexie.on('storagemutated').unsubscribe(refreshSearch))
  }

  const messages = computed(() => (searching.value ? searchResults.value : viewMessages.value))
  const messagesLoading = computed(() =>
    searching.value ? searchLoading.value && !searchResults.value.length : viewLoading.value,
  )

  /**
   * Whether the server holds more than the cache: compare each relevant
   * folder's server count with what is cached for it.
   */
  const { value: serverHasMore } = useLiveQuery(
    async () => {
      const v = view.value
      if (v.type === 'smart' && v.id !== 'inbox') return false
      const folders =
        v.type === 'folder'
          ? [await db.folders.get(v.folderId)].filter(Boolean)
          : await db.folders.where('role').equals('inbox').toArray()
      for (const f of folders) {
        if ((await db.messages.where('folderId').equals(f.id).count()) < (f.total ?? 0)) return true
      }
      return false
    },
    false,
    () => currentViewKey.value,
  )

  /** Whether another page may exist, locally or on the server. */
  const canLoadMore = computed(
    () => !searching.value && (messages.value.length >= limit.value || serverHasMore.value),
  )
  const loadingOlder = ref(false)

  /**
   * Show the next page: from the cache when it has more, otherwise fetched
   * from the server first.
   */
  const loadMore = async () => {
    if (searching.value) return
    if (messages.value.length >= limit.value) {
      limit.value += PAGE_SIZE
      return
    }
    if (!serverHasMore.value || loadingOlder.value) return
    loadingOlder.value = true
    try {
      const added = await fetchOlder(view.value, PAGE_SIZE)
      if (added) limit.value += PAGE_SIZE
    } finally {
      loadingOlder.value = false
    }
  }

  // ── Selection ──
  const selectedId = ref(null)
  /** Settings → Reading: opening a message marks it read. */
  const markReadOnOpen = usePreference('reading.markReadOnOpen', true)

  watch(currentViewKey, () => {
    limit.value = PAGE_SIZE
    selectedId.value = null
    kept.value = []
    searchText.value = ''
  })
  watch(searching, () => {
    selectedId.value = null
  })

  const selectedMessage = computed(
    () => messages.value.find((m) => m.id === selectedId.value) ?? null,
  )
  const { value: selectedBody, loading: bodyLoading } = useLiveQuery(
    () => (selectedId.value ? db.bodies.get(selectedId.value) : null),
    null,
    () => selectedId.value,
  )

  /**
   * Open a message, and mark it read. The change goes through the action
   * queue, so it shows at once and reaches the server even after an offline
   * spell.
   *
   * @param {string | null} id
   */
  const select = async (id) => {
    selectedId.value = id
    const message = messages.value.find((m) => m.id === id)
    if (!message?.unread || !markReadOnOpen.value) return
    if (view.value.type === 'smart' && view.value.id === 'unread') kept.value = [...kept.value, id]
    await markRead([id]).catch((err) => console.warn('[mailbox] mark read', err))
  }

  const selectView = (next) => {
    view.value = next
    searchText.value = ''
  }

  return {
    // sidebar
    accounts,
    accountsById,
    folders,
    foldersById,
    accountTrees,
    counts,
    hasAccounts,
    multipleAccounts,
    // view
    view,
    currentViewKey,
    viewTitle,
    viewAccount,
    selectView,
    // search
    searchText,
    searchQuery,
    searching,
    addServerMatches: (ids) => {
      serverMatches.value = [...new Set([...serverMatches.value, ...ids])]
    },
    // list
    messages,
    messagesLoading,
    canLoadMore,
    loadMore,
    loadingOlder,
    // reader
    selectedId,
    selectedMessage,
    selectedBody,
    bodyLoading,
    select,
  }
}
