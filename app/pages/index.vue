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
        @select-view="onSelectView"
      >
        <template v-if="isDev && hasFixtures" #footer>
          <UiButton variant="ghost" color="gray" size="sm" block @click="removeSamples">
            <UiIcon name="mdi:broom" class="size-4" />
            {{ $t('dev.removeSamples') }}
          </UiButton>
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
    <div class="h-[calc(100dvh-3.5rem)] min-h-0">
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
            :loading="mailbox.bodyLoading.value"
            :empty-description="readerEmptyDescription"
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
          :loading="mailbox.bodyLoading.value"
          show-back
          @back="closeReader"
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
import { clearFixtures, seedFixtures } from '~/utils/fixtures.js'

const { t } = useI18n()
const colorMode = useColorMode()
const isDev = import.meta.dev

const mailbox = useMailbox()

// ── Theme ──
const isDark = computed(() => colorMode.value === 'dark')
const toggleTheme = () => {
  colorMode.preference = isDark.value ? 'light' : 'dark'
}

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

// ── Development samples ──
const { value: hasFixtures } = useLiveQuery(
  async () => (await db.accounts.filter((a) => a.fixture).count()) > 0,
  false,
)
const loadSamples = () => seedFixtures(db)
const removeSamples = () => clearFixtures(db)
</script>
