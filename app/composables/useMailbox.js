/**
 * The state behind the three panes: accounts and folders for the sidebar, the
 * current view and its messages for the list, and the open message.
 *
 * Everything is read through live queries, so anything that writes to the
 * local database — the sync engine, a flag change, the fixture seeder — shows
 * up here without being told. Called once, by pages/index.vue, which passes
 * the pieces down as props (the same arrangement as Numori Notes).
 */
import db from '~/db.js'
import { buildFolderTree } from '~/utils/folders.js'
import { parseViewKey, queryView, setSeen, smartCounts, viewKey } from '~/utils/mailbox.js'

/** Rows loaded per page of the message list. */
const PAGE_SIZE = 200

/**
 * @param {object} [options]
 * @param {(ids: string[], change: { add?: string[], remove?: string[] }) => Promise<void>} [options.writeFlags]
 *   Carries a local flag change to the server.
 * @param {(view: object, count: number) => Promise<number>} [options.fetchOlder]
 *   Fetches older messages from the server when the cache runs out.
 */
export const useMailbox = ({ writeFlags = async () => {}, fetchOlder = async () => 0 } = {}) => {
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

  const viewTitle = computed(() => {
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
  const { value: messages, loading: messagesLoading } = useLiveQuery(
    () => queryView(db, view.value, { limit: limit.value, keep: kept.value }),
    [],
    () => [currentViewKey.value, limit.value, kept.value],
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
  const canLoadMore = computed(() => messages.value.length >= limit.value || serverHasMore.value)
  const loadingOlder = ref(false)

  /**
   * Show the next page: from the cache when it has more, otherwise fetched
   * from the server first.
   */
  const loadMore = async () => {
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

  watch(currentViewKey, () => {
    limit.value = PAGE_SIZE
    selectedId.value = null
    kept.value = []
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
   * Open a message. Marks it read locally at once, then on the server. If the
   * server write fails the next sync shows the server's state again, which is
   * the honest outcome; the action queue makes this survive being offline.
   *
   * @param {string | null} id
   */
  const select = async (id) => {
    selectedId.value = id
    const message = messages.value.find((m) => m.id === id)
    if (!message?.unread) return
    if (view.value.type === 'smart' && view.value.id === 'unread') kept.value = [...kept.value, id]
    await setSeen(db, [id], true)
    writeFlags([id], { add: ['\\Seen'] }).catch((err) => console.warn('[mailbox] mark read', err))
  }

  const selectView = (next) => {
    view.value = next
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
