<template>
  <UiAppShell
    :key="mailbox.hasAccounts.value ? 'with-sidebar' : 'no-sidebar'"
    v-model:open="sidebarOpen"
    max-width="none"
    :padded="false"
    sidebar-width="lg"
    :menu-label="$t('nav.openMenu')"
    :skip-label="$t('nav.skipToContent')"
  >
    <template v-if="mailbox.hasAccounts.value" #sidebar>
      <MailSidebar
        :account-trees="mailbox.accountTrees.value"
        :counts="mailbox.counts.value"
        :current-view-key="mailbox.currentViewKey.value"
        :folders-by-id="mailbox.foldersById.value"
        :multiple-accounts="mailbox.multipleAccounts.value"
        :statuses="sync.statuses.value"
        @select-view="onSelectView"
      >
        <template v-if="isDev" #footer>
          <div class="space-y-1">
            <UiButton
              v-if="isDesktop && !hasStalwart"
              variant="ghost"
              color="gray"
              size="sm"
              block
              @click="addStalwart"
            >
              <UiIcon name="mdi:server-network" class="size-4" />
              {{ $t('dev.addStalwart') }}
            </UiButton>
            <template v-if="hasFixtures">
            <UiButton variant="ghost" color="gray" size="sm" block @click="simulateNewMail">
              <UiIcon name="mdi:email-plus-outline" class="size-4" />
              {{ $t('dev.simulateNewMail') }}
            </UiButton>
            <UiButton variant="ghost" color="gray" size="sm" block @click="removeSamples">
              <UiIcon name="mdi:broom" class="size-4" />
              {{ $t('dev.removeSamples') }}
            </UiButton>
            </template>
          </div>
        </template>
      </MailSidebar>
    </template>

    <template #header>
      <span class="flex-1" />
      <ClientOnly>
        <UiThemeToggle :is-dark="isDark" @toggle="toggleTheme" />
      </ClientOnly>
    </template>

    <!-- The panes fill the viewport below the shell's 3.5rem top bar; the
         panes scroll, not the page. -->
    <div class="flex h-[calc(100dvh-3.5rem)] min-h-0 flex-col">
      <UiBanner
        :show="!online"
        color="neutral"
        icon="mdi:wifi-off"
        :message="$t('offline.banner')"
        :safe-area="false"
      />
      <div class="min-h-0 flex-1">
      <UiEmptyState
        v-if="!mailbox.hasAccounts.value"
        class="pt-24"
        icon="mdi:email-outline"
        :title="$t('empty.noAccounts.title')"
        :description="$t('empty.noAccounts.description')"
      >
        <UiButton v-if="isDev" variant="outline" color="gray" @click="loadSamples">
          <UiIcon name="mdi:flask-outline" class="size-4" />
          {{ $t('dev.loadSamples') }}
        </UiButton>
        <UiButton v-if="isDev && isDesktop" variant="outline" color="gray" @click="addStalwart">
          <UiIcon name="mdi:server-network" class="size-4" />
          {{ $t('dev.addStalwart') }}
        </UiButton>
      </UiEmptyState>

      <!-- Two panes side by side from md up -->
      <UiSplitPane
        v-else-if="isWide"
        v-model="listWidth"
        :default-size="400"
        :min="300"
        :max="640"
        :end-min="360"
        :label="$t('layout.resizeList')"
      >
        <template #start>
          <MailMessageList v-bind="listProps" @select="mailbox.select" @load-more="mailbox.loadMore" />
        </template>
        <template #end>
          <MailReader
            :message="mailbox.selectedMessage.value"
            :body="mailbox.selectedBody.value"
            :account="readerAccount"
            :loading="bodyLoading"
            :error="bodyError"
            :empty-description="readerEmptyDescription"
            @retry="loadBody"
          />
        </template>
      </UiSplitPane>

      <!-- One pane at a time on small screens -->
      <template v-else>
        <MailReader
          v-if="readerOpen && mailbox.selectedMessage.value"
          :message="mailbox.selectedMessage.value"
          :body="mailbox.selectedBody.value"
          :account="readerAccount"
          :loading="bodyLoading"
          :error="bodyError"
          show-back
          @back="closeReader"
          @retry="loadBody"
        />
        <MailMessageList
          v-else
          v-bind="listProps"
          @select="openOnMobile"
          @open="openOnMobile"
          @load-more="mailbox.loadMore"
        />
      </template>
      </div>
    </div>
  </UiAppShell>
</template>

<script setup>
/**
 * The application shell. Everything in Numori Mail lives on this one route:
 * the sidebar lists the smart views and each account's folders, the middle
 * pane the messages of the current view, and the right pane the open message.
 * Below the `md` breakpoint the list and the reader take turns.
 *
 * The shell is keyed on whether a sidebar exists: UiAppShell decides once,
 * from its slots, whether to lay out a sidebar, so adding the first account
 * has to re-create it.
 */
import db from '~/db.js'
import {
  createSampleAccounts,
  deliverSampleMessage,
  removeSampleAccounts,
} from '~/mail/transports/samples.js'
import { addDevStalwartAccount } from '~/mail/transports/devStalwart.js'

const { t } = useI18n()
const colorMode = useColorMode()
const isDev = import.meta.dev

// The engine follows the accounts the mailbox reads; the mailbox writes flag
// changes back through the engine. `sync` is assigned before any message can
// be opened, so the late binding is safe.
let sync = null
const mailbox = useMailbox({
  writeFlags: (ids, change) => sync.setFlags(ids, change),
  fetchOlder: (view, count) => sync.loadOlder(view, count),
})
sync = useSyncEngine(mailbox.accounts)

// Keep the open folder live (IDLE) and refresh it when it is opened.
watch(
  mailbox.currentViewKey,
  () => {
    const view = mailbox.view.value
    sync.watchFolder(view.type === 'folder' ? view.folderId : null)
  },
  { immediate: true },
)

// ── Theme ──
const isDark = computed(() => colorMode.value === 'dark')
const toggleTheme = () => {
  colorMode.preference = isDark.value ? 'light' : 'dark'
}

const online = useOnline()

// ── Layout ──
const isWide = useMediaQuery('(min-width: 48rem)')
const listWidth = usePreference('layout.listWidth', 400)
const sidebarOpen = ref(false)

const onSelectView = (view) => {
  mailbox.selectView(view)
  readerOpen.value = false
}

// ── List ──
const listSubtitle = computed(() => {
  const view = mailbox.view.value
  if (view.type === 'folder') {
    const folder = mailbox.foldersById.value.get(view.folderId)
    const account = mailbox.viewAccount.value
    if (!folder || !account) return ''
    return folder.unread
      ? t('list.subtitleUnread', { account: account.name, count: folder.unread }, folder.unread)
      : account.name
  }
  const count = mailbox.counts.value[view.id]
  if (view.id === 'flagged') return t('list.flaggedCount', { count }, count)
  return count ? t('list.unreadCount', { count }, count) : t('list.allRead')
})

const showRecipients = computed(() => {
  const view = mailbox.view.value
  if (view.type !== 'folder') return false
  const role = mailbox.foldersById.value.get(view.folderId)?.role
  return role === 'sent' || role === 'drafts'
})

const emptyTitle = computed(() => {
  const view = mailbox.view.value
  if (view.type === 'smart') return t(`list.empty.${view.id}`)
  return t('list.empty.folder')
})

const listProps = computed(() => ({
  messages: mailbox.messages.value,
  title: mailbox.viewTitle.value,
  subtitle: listSubtitle.value,
  selectedId: mailbox.selectedId.value,
  accountsById: mailbox.accountsById.value,
  showAccount: mailbox.view.value.type === 'smart' && mailbox.multipleAccounts.value,
  showRecipients: showRecipients.value,
  loading: mailbox.messagesLoading.value,
  emptyTitle: emptyTitle.value,
  viewKey: mailbox.currentViewKey.value,
  loadingMore: mailbox.loadingOlder.value,
}))

// ── Reader ──
const readerAccount = computed(() =>
  mailbox.selectedMessage.value
    ? (mailbox.accountsById.value.get(mailbox.selectedMessage.value.accountId) ?? null)
    : null,
)
const readerEmptyDescription = computed(() =>
  mailbox.messages.value.length ? t('reader.empty.description') : '',
)

// Small screens: the reader replaces the list, and Back (button, gesture or
// Android back) returns to it.
const readerOpen = ref(false)
const { register: registerBack, unregister: unregisterBack } = useBackButton()
let backId = null

const openOnMobile = (id) => {
  mailbox.select(id)
  readerOpen.value = true
}
const closeReader = () => {
  readerOpen.value = false
}

watch(readerOpen, (open) => {
  if (open && backId === null) {
    backId = registerBack(() => {
      closeReader()
      return true
    })
  } else if (!open && backId !== null) {
    unregisterBack(backId)
    backId = null
  }
})

// ── Message bodies ──
// Bodies are downloaded when a message is opened. A failure (offline, the
// message deleted elsewhere) is shown in the reader with a retry button.
const fetching = ref(null)
const bodyError = ref(null)
const bodyLoading = computed(
  () => mailbox.bodyLoading.value || (fetching.value !== null && fetching.value === mailbox.selectedId.value),
)

const loadBody = async () => {
  const id = mailbox.selectedId.value
  if (!id) return
  bodyError.value = null
  fetching.value = id
  try {
    await sync.fetchBody(id)
  } catch (error) {
    if (mailbox.selectedId.value === id) bodyError.value = error
  } finally {
    if (fetching.value === id) fetching.value = null
  }
}

watch(
  [mailbox.selectedId, mailbox.selectedBody, () => mailbox.bodyLoading.value],
  ([id, body, loading]) => {
    if (!id || body || loading || fetching.value === id) return
    if (bodyError.value) return
    loadBody()
  },
)
watch(mailbox.selectedId, () => {
  bodyError.value = null
})

// ── Development samples ──
const { value: hasFixtures } = useLiveQuery(
  async () => (await db.accounts.filter((a) => a.fixture).count()) > 0,
  false,
)
const isDesktop = import.meta.client && !!window.electronAPI?.mail
const hasStalwart = computed(() => mailbox.accounts.value.some((a) => a.id.startsWith('dev-stalwart')))
const addStalwart = () =>
  addDevStalwartAccount(db).catch((error) => console.error('[dev] Stalwart', error))
const loadSamples = () => createSampleAccounts(db)
const removeSamples = () => removeSampleAccounts(db)
const simulateNewMail = () => {
  const accounts = mailbox.accounts.value.filter((a) => a.fixture)
  const account = accounts[Math.floor(Math.random() * accounts.length)]
  if (account) deliverSampleMessage(account)
}
</script>
