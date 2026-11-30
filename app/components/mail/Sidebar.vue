<template>
  <UiSidebar :label="$t('nav.mailboxes')">
    <template #header>
      <div class="flex items-center gap-2 px-1">
        <span
          class="inline-flex size-7 items-center justify-center rounded-lg bg-primary-500 text-sm font-bold text-white"
          aria-hidden="true"
          >n</span
        >
        <strong class="font-bold tracking-tight">{{ $t('app.name') }}</strong>
      </div>
    </template>

    <div class="px-1 pb-3">
      <UiButton block :aria-keyshortcuts="'C'" @click="emit('compose')">
        <UiIcon name="mdi:pencil-outline" class="size-4" />
        {{ $t('compose.new') }}
      </UiButton>
    </div>

    <!-- Views that span every account -->
    <UiSidebarItem
      v-for="smart in smartItems"
      :key="smart.id"
      :icon="smart.icon"
      :active="currentViewKey === `smart:${smart.id}`"
      :badge="counts[smart.id] || ''"
      @click="emit('select-view', { type: 'smart', id: smart.id })"
    >
      {{ smart.label }}
    </UiSidebarItem>
    <UiSidebarItem
      v-if="outboxCount"
      icon="mdi:tray-arrow-up"
      :badge="outboxCount"
      @click="emit('open-outbox')"
    >
      {{ $t('outbox.title') }}
    </UiSidebarItem>

    <!-- One section per account -->
    <section
      v-for="{ account, nodes } in accountTrees"
      :key="account.id"
      class="pt-5"
      :aria-labelledby="`acc-${account.id}`"
    >
      <h2
        :id="`acc-${account.id}`"
        class="flex items-center gap-2 px-3 pb-1.5 text-xs font-semibold tracking-wide text-gray-400 uppercase dark:text-gray-500"
        :title="account.email"
      >
        <span class="size-2 shrink-0 rounded-full" :class="accountColorClasses(account.color).dot" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate">{{ account.name }}</span>
        <MailSyncStatus :status="statuses[account.id]" />
      </h2>
      <UiTree
        :nodes="nodes"
        :model-value="selectedFolderFor(account.id)"
        :expanded="expanded[account.id] ?? []"
        :label="$t('nav.foldersOf', { account: account.name })"
        :droppable="acceptsMessages"
        @drop="onDrop"
        @update:model-value="(folderId) => emit('select-view', { type: 'folder', folderId })"
        @update:expanded="(ids) => (expanded = { ...expanded, [account.id]: ids })"
      />
    </section>

    <template v-if="$slots.footer" #footer>
      <slot name="footer" />
    </template>
  </UiSidebar>
</template>

<script setup>
/**
 * MailSidebar — the smart views spanning every account, then each account's
 * folder tree.
 *
 * Smart views come first because they are what most people use most of the
 * time; the per-account trees are there for when you want one mailbox on its
 * own. Folder expansion is remembered per account.
 *
 * Folders accept messages dragged from the list (MIME type
 * `application/x-numori-messages`, set by MailMessageList).
 *
 * @emits {object} select-view — A view was chosen: `{ type: 'smart', id }` or
 *   `{ type: 'folder', folderId }`.
 * @emits {{ ids: string[], folderId: string, label: string }} move-messages —
 *   Messages were dropped on a folder.
 * @emits {void} compose — "New message" was pressed.
 * @emits {void} open-outbox — The Outbox entry was pressed.
 * @slot footer — Pinned below the folders.
 */
import { SMART_VIEWS } from '~/utils/mailbox.js'
import { accountColorClasses } from '~/utils/accountColors.js'

const props = defineProps({
  /** `[{ account, nodes }]` from useMailbox. */
  accountTrees: { type: Array, required: true },
  /** Unread / flagged counts per smart view. */
  counts: { type: Object, required: true },
  /** Current view key, e.g. `smart:inbox` or `folder:<id>`. */
  currentViewKey: { type: String, required: true },
  /** Folder id → folder, to tell which account a folder view belongs to. */
  foldersById: { type: Map, required: true },
  /** Whether there is more than one account; "All inboxes" only then. */
  multipleAccounts: { type: Boolean, default: false },
  /** accountId → sync status from useSyncEngine. */
  statuses: { type: Object, default: () => ({}) },
  /** Messages not sent yet; the Outbox entry shows only when there are some. */
  outboxCount: { type: Number, default: 0 },
})

const emit = defineEmits(['select-view', 'move-messages', 'compose', 'open-outbox'])
const { t } = useI18n()

const DRAG_TYPE = 'application/x-numori-messages'

/** Only dragged messages can be dropped on a folder (not text, not files). */
const acceptsMessages = (_node, event) => !!event?.dataTransfer?.types?.includes(DRAG_TYPE)

function onDrop({ node, event }) {
  let ids = []
  try {
    ids = JSON.parse(event.dataTransfer.getData(DRAG_TYPE) || '[]')
  } catch {
    return
  }
  if (!Array.isArray(ids) || !ids.length) return
  emit('move-messages', { ids: ids.map(String), folderId: node.id, label: node.label })
}

const smartItems = computed(() =>
  SMART_VIEWS.filter((v) => v.id !== 'inbox' || props.multipleAccounts).map((v) => ({
    ...v,
    label: t(`smart.${v.id}`),
  })),
)

/** The folder selected in this account's tree, or null. */
const selectedFolderFor = (accountId) => {
  if (!props.currentViewKey.startsWith('folder:')) return null
  const folderId = props.currentViewKey.slice(7)
  return props.foldersById.get(folderId)?.accountId === accountId ? folderId : null
}

const expanded = usePreference('sidebar.expanded', {})
</script>
