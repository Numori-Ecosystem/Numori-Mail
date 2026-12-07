<template>
  <div class="contents">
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
        :outbox-count="compose.outbox.value.length"
        @select-view="onSelectView"
        @move-messages="onDropMessages"
        @compose="startCompose"
        @open-outbox="outboxOpen = true"
      >
        <template #footer>
          <div class="space-y-1">
            <UiButton variant="ghost" color="gray" size="sm" block @click="setupOpen = true">
              <UiIcon name="mdi:account-plus-outline" class="size-4" />
              {{ $t('setup.open') }}
            </UiButton>
            <template v-if="isDev">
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
            </template>
          </div>
        </template>
      </MailSidebar>
    </template>

    <template #header>
      <div v-if="mailbox.hasAccounts.value" class="min-w-0 flex-1 md:max-w-xl" role="search">
        <label for="mail-search" class="sr-only">{{ $t('search.label') }}</label>
        <div class="relative">
          <UiIcon name="mdi:magnify" class="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-gray-400" aria-hidden="true" />
          <input
            id="mail-search"
            ref="searchRef"
            v-model="searchInput"
            type="search"
            autocomplete="off"
            spellcheck="false"
            enterkeyhint="search"
            :placeholder="$t('search.placeholder')"
            :aria-keyshortcuts="'/'"
            class="h-9 w-full rounded-lg border border-transparent bg-gray-100 pr-9 pl-10 text-sm text-gray-900 placeholder:text-gray-500 focus:border-primary-500 focus:bg-white focus:ring-2 focus:ring-primary-500/30 focus:outline-none dark:bg-gray-800 dark:text-gray-100 dark:focus:bg-gray-900 [&::-webkit-search-cancel-button]:hidden"
            @keydown.escape.prevent="clearSearch"
            @keydown.enter.prevent="listRef?.focus()"
            @keydown.down.prevent="listRef?.focus()"
          >
          <button
            v-if="searchInput"
            type="button"
            class="absolute top-1/2 right-2 flex size-6 -translate-y-1/2 items-center justify-center rounded text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
            :aria-label="$t('search.clear')"
            @click="clearSearch"
          >
            <UiIcon name="mdi:close" class="size-4" />
          </button>
        </div>
      </div>
      <span class="flex-1" />
      <ClientOnly>
        <UiThemeToggle :is-dark="isDark" @toggle="toggleTheme" />
      </ClientOnly>
      <UiTooltip :text="`${$t('settings.open')} (${modLabel},)`" position="bottom">
        <UiButton variant="ghost" color="gray" icon-only :aria-label="$t('settings.open')" aria-keyshortcuts="Meta+Comma Control+Comma" @click="openSettings()">
          <UiIcon name="mdi:cog-outline" class="size-5" />
        </UiButton>
      </UiTooltip>
    </template>

    <!-- The panes fill the viewport below the shell's top bar (3.5rem, plus
         the status bar on phones); the panes scroll, not the page. -->
    <div class="flex h-[calc(100dvh-var(--ui-shell-header-height,3.5rem))] min-h-0 flex-col">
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
        <UiButton @click="setupOpen = true">
          <UiIcon name="mdi:account-plus-outline" class="size-4" />
          {{ $t('empty.noAccounts.add') }}
        </UiButton>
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
          <MailMessageList
            ref="listRef"
            v-bind="listProps"
            v-model:checked-ids="checked"
            @select="mailbox.select"
            @load-more="mailbox.loadMore"
            @contextmenu="openMenu"
            @swipe="onSwipe"
          >
            <template v-if="checked.size" #actions>
              <MailActionBar
                :messages="checkedMessages"
                :roles="rolesOf(checkedMessages)"
              :can="abilitiesOf(checkedMessages)"
                @action="(type) => act(type, [...checked])"
                @move="(event) => openMoveMenu([...checked], event)"
              />
            </template>
            <template v-else-if="mailbox.searching.value" #actions>
              <MailServerSearch :state="serverSearch.state" :found="serverSearch.found" :failed="serverSearch.failed.length" @search="searchServers" />
            </template>
          </MailMessageList>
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
            @mailto="onMailto"
          >
            <template v-if="mailbox.selectedMessage.value" #actions>
              <MailReplyBar :is-draft="selectedIsDraft" :can-reply-all="canReplyAll" @respond="respondTo" />
              <span class="mx-1 h-5 w-px bg-gray-200 dark:bg-gray-700" aria-hidden="true" />
              <MailActionBar
                :messages="[mailbox.selectedMessage.value]"
                :roles="rolesOf([mailbox.selectedMessage.value])"
              :can="abilitiesOf([mailbox.selectedMessage.value])"
                @action="(type) => act(type, [mailbox.selectedId.value])"
                @move="(event) => openMoveMenu([mailbox.selectedId.value], event)"
              />
            </template>
          </MailReader>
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
          @mailto="onMailto"
        >
          <template #actions>
            <MailReplyBar :is-draft="selectedIsDraft" :can-reply-all="canReplyAll" @respond="respondTo" />
            <MailActionBar
              :messages="[mailbox.selectedMessage.value]"
              :roles="rolesOf([mailbox.selectedMessage.value])"
              :can="abilitiesOf([mailbox.selectedMessage.value])"
              @action="(type) => act(type, [mailbox.selectedId.value])"
              @move="(event) => openMoveMenu([mailbox.selectedId.value], event)"
            />
          </template>
        </MailReader>
        <MailMessageList
          v-else
          ref="listRef"
          v-bind="listProps"
          v-model:checked-ids="checked"
          @select="openOnMobile"
          @open="openOnMobile"
          @load-more="mailbox.loadMore"
          @contextmenu="openMenu"
          @swipe="onSwipe"
        >
          <template v-if="checked.size" #actions>
            <MailActionBar
              :messages="checkedMessages"
              :roles="rolesOf(checkedMessages)"
              :can="abilitiesOf(checkedMessages)"
              @action="(type) => act(type, [...checked])"
              @move="(event) => openMoveMenu([...checked], event)"
            />
          </template>
          <template v-else-if="mailbox.searching.value" #actions>
            <MailServerSearch :state="serverSearch.state" :found="serverSearch.found" :failed="serverSearch.failed.length" @search="searchServers" />
          </template>
        </MailMessageList>
        <UiButton
          v-if="!readerOpen"
          class="fixed right-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 size-14 rounded-full shadow-lg"
          icon-only
          :aria-label="$t('compose.new')"
          @click="startCompose"
        >
          <UiIcon name="mdi:pencil-outline" class="size-6" />
        </UiButton>
      </template>
      </div>
    </div>

    <MailMessageMenu
      :show="menu.show"
      :x="menu.x"
      :y="menu.y"
      :messages="menuMessages"
      :roles="rolesOf(menuMessages)"
      :can="abilitiesOf(menuMessages)"
      :folders="menuFolders"
      :start-with-folders="menu.foldersOnly"
      @action="onMenuAction"
      @move="onMenuMove"
      @close="closeMenu"
    />
    <MailShortcutsHelp :show="helpOpen" :mod-label="modLabel" @close="helpOpen = false" />
    <MailComposeWindow v-if="mailbox.hasAccounts.value" :accounts="mailbox.accounts.value" />
    <MailOutboxDialog
      :show="outboxOpen"
      :items="compose.outbox.value"
      :accounts-by-id="mailbox.accountsById.value"
      @edit="onEditOutbox"
      @retry="compose.retryOutbox()"
      @close="outboxOpen = false"
    />
    <UiPrompt
      :show="!!pendingDestroy"
      icon="mdi:delete-forever-outline"
      confirm-color="red"
      :title="$t('actions.confirmDestroy.title', { count: pendingDestroy?.length ?? 1 }, pendingDestroy?.length ?? 1)"
      :confirm-label="$t('actions.confirmDestroy.confirm')"
      :cancel-label="$t('actions.confirmDestroy.cancel')"
      @close="pendingDestroy = null"
      @confirm="confirmDestroy"
    >
      <p>{{ $t('actions.confirmDestroy.body', pendingDestroy?.length ?? 1) }}</p>
    </UiPrompt>
    <UiToast
      :toasts="toast.toasts.value"
      position="bottom"
      :dismiss-label="$t('shortcuts.close')"
      @action="toast.runAction"
      @dismiss="toast.dismiss"
    />
  </UiAppShell>
  <SettingsModal
    :show="settingsOpen"
    :section="settingsSection"
    :accounts="mailbox.accounts.value"
    :statuses="sync.statuses.value"
    @add-account="setupOpen = true"
    @show-shortcuts="helpOpen = true"
    @sign-in="openAuth"
    @close="settingsOpen = false"
  />
  <AccountAuthDialog :show="authOpen" :initial-mode="authMode" @signed-in="onSignedIn" @close="authOpen = false" />
  <MailAccountSetup :show="setupOpen" @added="onAccountAdded" @close="setupOpen = false" />
  <MailKeyUnlock />
  </div>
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
 *
 * The account setup dialog sits outside the shell (in a `display: contents`
 * wrapper), so re-creating the shell when the first account is added does
 * not tear the dialog down mid-step.
 */
import db from '~/db.js'
import {
  createSampleAccounts,
  deliverSampleMessage,
  removeSampleAccounts,
} from '~/mail/transports/samples.js'
import { addDevStalwartAccount } from '~/mail/transports/devStalwart.js'
import { ownAddresses, replyRecipients } from '~/mail/compose.js'
import { foldersFor, serverCriteria } from '~/mail/search.js'
import { onNotificationOpen, phoneAppBridge } from '~/utils/phoneApp.js'
import { saveFile } from '~/utils/saveFile.js'
import { exportFilename } from '~/mail/export.js'

const { t } = useI18n()
const colorMode = useColorMode()
const isDev = import.meta.dev

// The engine follows the accounts the mailbox reads; opening a message marks
// it read through the action queue, which the engine's sessions carry to the
// servers. `sync` and `actions` are assigned before any message can be
// opened, so the late binding is safe.
let sync = null
let actions = null
const mailbox = useMailbox({
  markRead: (ids) => actions.perform('read', ids, { silent: true }),
  fetchOlder: (view, count) => sync.loadOlder(view, count),
})
sync = useSyncEngine(mailbox.accounts)
actions = useActions(sync)
const toast = useToast()
const compose = useCompose({ sync, actions, accounts: mailbox.accounts })
provide('compose', compose)
provide('sync', sync)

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

// ── Multiple selection ──
const listRef = ref(null)
const checked = ref(new Set())
watch(mailbox.currentViewKey, () => {
  checked.value = new Set()
})
// Messages that leave the view (moved, deleted, synced away) leave the selection.
watch(mailbox.messages, (messages) => {
  if (!checked.value.size) return
  const present = new Set(messages.map((m) => m.id))
  const kept = [...checked.value].filter((id) => present.has(id))
  if (kept.length !== checked.value.size) checked.value = new Set(kept)
})
const messagesById = computed(() => new Map(mailbox.messages.value.map((m) => [m.id, m])))
const messagesFor = (ids) => ids.map((id) => messagesById.value.get(id)).filter(Boolean)
const checkedMessages = computed(() => messagesFor([...checked.value]))

// ── List ──
const listSubtitle = computed(() => {
  if (mailbox.searching.value) {
    const count = mailbox.messages.value.length
    return count ? t('search.found', { count }, count) : ''
  }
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
  if (mailbox.searching.value) return t('search.empty')
  const view = mailbox.view.value
  if (view.type === 'smart') return t(`list.empty.${view.id}`)
  return t('list.empty.folder')
})

const listProps = computed(() => ({
  messages: mailbox.messages.value,
  title: mailbox.viewTitle.value,
  subtitle: checked.value.size
    ? t('list.selectedCount', { count: checked.value.size }, checked.value.size)
    : listSubtitle.value,
  selectedId: mailbox.selectedId.value,
  accountsById: mailbox.accountsById.value,
  showAccount:
    (mailbox.searching.value || mailbox.view.value.type === 'smart') && mailbox.multipleAccounts.value,
  emptyDescription: mailbox.searching.value && serverSearch.state !== 'done' ? t('search.emptyHint') : '',
  showRecipients: showRecipients.value,
  loading: mailbox.messagesLoading.value,
  emptyTitle: emptyTitle.value,
  viewKey: mailbox.currentViewKey.value,
  loadingMore: mailbox.loadingOlder.value,
  swipeable: touch.value,
  swipeActionsFor,
  refresh: touch.value ? refreshAll : null,
}))

// ── Touch screens: swipe a message, pull the list to refresh ──
const touch = useMediaQuery('(pointer: coarse)')

/**
 * Right: read or unread. Left: archive where the account has an archive,
 * otherwise to the bin (in the bin, delete for good, after asking).
 */
function swipeActionsFor(message) {
  const role = mailbox.foldersById.value.get(message.folderId)?.role
  const can = abilitiesOf([message])
  const verb = (type) => t(`actions.verb.${type}`)
  const start = message.unread
    ? { icon: 'mdi:email-open-outline', label: verb('read'), color: 'bg-primary-600' }
    : { icon: 'mdi:email-mark-as-unread', label: verb('unread'), color: 'bg-primary-600' }
  let end
  if (role === 'trash') end = { type: 'trash', icon: 'mdi:delete-forever-outline', label: verb('destroy'), color: 'bg-red-700' }
  else if (can.archive && role !== 'archive')
    end = { type: 'archive', icon: 'mdi:archive-outline', label: verb('archive'), color: 'bg-success-600' }
  else end = { type: 'trash', icon: 'mdi:delete-outline', label: verb('trash'), color: 'bg-red-600' }
  return { start, end }
}

function onSwipe({ id, side }) {
  const message = messagesById.value.get(id)
  if (!message) return
  if (side === 'start') act('toggleRead', [id])
  else act(swipeActionsFor(message).end.type, [id])
}

/** Pull to refresh: every account checks its server; ends when they have answered. */
const refreshAll = () => sync.refresh({ user: true })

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

// The side drawer (small screens) closes on Back too, before the reader.
let drawerBackId = null
watch(sidebarOpen, (open) => {
  if (open && drawerBackId === null) {
    drawerBackId = registerBack(() => {
      sidebarOpen.value = false
      return true
    }, 1)
  } else if (!open && drawerBackId !== null) {
    unregisterBack(drawerBackId)
    drawerBackId = null
  }
})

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

// ── Actions ──
// What a command acts on: the multiple selection when there is one, otherwise
// the open message.
const targetIds = () =>
  checked.value.size ? [...checked.value] : mailbox.selectedId.value ? [mailbox.selectedId.value] : []

/** Roles of the folders these messages are in. */
const rolesOf = (messages) => [
  ...new Set(messages.map((m) => mailbox.foldersById.value.get(m.folderId)?.role ?? null)),
]

/**
 * What these messages' accounts can do: archive and junk need those folders,
 * moving needs more than one folder. A POP3 account can do none of them.
 */
function abilitiesOf(messages) {
  const accounts = new Set(messages.filter(Boolean).map((m) => m.accountId))
  const folders = mailbox.folders.value.filter((f) => accounts.has(f.accountId))
  const every = (test) => accounts.size > 0 && [...accounts].every((id) => folders.some((f) => f.accountId === id && test(f)))
  return {
    archive: every((f) => f.role === 'archive'),
    junk: every((f) => f.role === 'junk'),
    move: [...accounts].every((id) => folders.filter((f) => f.accountId === id).length > 1),
  }
}

const FLAG_ACTIONS = new Set(['read', 'unread', 'flag', 'unflag'])
const pendingDestroy = ref(null)

/**
 * The message to open once these leave the list: the next one below the open
 * message that is not among them, else the nearest one above.
 */
function nextAfter(ids) {
  const list = mailbox.messages.value
  const gone = new Set(ids)
  const from = list.findIndex((m) => m.id === mailbox.selectedId.value)
  if (from < 0 || !gone.has(list[from].id)) return mailbox.selectedId.value
  for (let i = from + 1; i < list.length; i++) if (!gone.has(list[i].id)) return list[i].id
  for (let i = from - 1; i >= 0; i--) if (!gone.has(list[i].id)) return list[i].id
  return null
}

/**
 * Run a command on messages. Commands that depend on where the messages are
 * resolve here: Delete in Bin deletes permanently (after asking), Junk in
 * Junk means "not junk", and the toggles pick their direction from the
 * messages' state.
 *
 * @param {string} command An action type, or toggleFlag / toggleRead.
 * @param {string[]} [ids]
 * @param {object} [options] Passed to useActions().perform.
 */
async function act(command, ids = targetIds(), options = {}) {
  const messages = messagesFor(ids)
  if (!messages.length) return
  const roles = rolesOf(messages)
  const allIn = (role) => roles.length > 0 && roles.every((r) => r === role)
  let type = command
  if (type === 'toggleFlag') type = messages.every((m) => m.flagged) ? 'unflag' : 'flag'
  if (type === 'toggleRead') type = messages.some((m) => m.unread) ? 'read' : 'unread'
  if (type === 'trash' && allIn('trash')) type = 'destroy'
  if (type === 'junk' && allIn('junk')) type = 'notJunk'
  if (type === 'archive' && allIn('archive')) return
  const targets = messages.map((m) => m.id)
  if (type === 'destroy') {
    pendingDestroy.value = targets
    return
  }
  await perform(type, targets, options)
}

async function perform(type, ids, options = {}) {
  const removes = !FLAG_ACTIONS.has(type)
  const next = removes ? nextAfter(ids) : null
  const done = await actions.perform(type, ids, options)
  if (!done || !removes) return
  checked.value = new Set()
  if (next !== mailbox.selectedId.value) {
    if (next) mailbox.select(next)
    else {
      mailbox.selectedId.value = null
      readerOpen.value = false
    }
  }
}

function confirmDestroy() {
  const ids = pendingDestroy.value
  pendingDestroy.value = null
  if (ids?.length) perform('destroy', ids)
}

// ── Context menu and folder picker ──
const menu = reactive({ show: false, x: 0, y: 0, ids: [], foldersOnly: false })
const menuMessages = computed(() => messagesFor(menu.ids))

/**
 * Folders the menu's messages can move to: those of their account, except
 * the one they are all in. Messages from more than one account have none
 * (moves stay within an account).
 */
const menuFolders = computed(() => {
  const accountIds = new Set(menuMessages.value.map((m) => m.accountId))
  if (accountIds.size !== 1) return []
  const [accountId] = accountIds
  const tree = mailbox.accountTrees.value.find((entry) => entry.account.id === accountId)
  const current = new Set(menuMessages.value.map((m) => m.folderId))
  const out = []
  const walk = (nodes, prefix) => {
    for (const node of nodes) {
      const label = prefix ? `${prefix} / ${node.label}` : node.label
      if (!(current.size === 1 && current.has(node.id))) out.push({ id: node.id, label, icon: node.icon })
      if (node.children) walk(node.children, label)
    }
  }
  walk(tree?.nodes ?? [], '')
  return out
})

function openMenu({ ids, x, y }) {
  Object.assign(menu, { show: true, x, y, ids, foldersOnly: false })
}

/** "Move to…": from a button (placed below it) or the V key (placed mid-screen). */
function openMoveMenu(ids, event) {
  if (!ids.length || !abilitiesOf(messagesFor(ids)).move) return
  const accounts = new Set(messagesFor(ids).map((m) => m.accountId))
  if (accounts.size > 1) {
    toast.show(t('actions.problem.crossAccount'), { type: 'warning', icon: 'mdi:alert-outline', duration: 4000 })
    return
  }
  const rect = event?.currentTarget?.getBoundingClientRect?.()
  const x = rect ? rect.right - 240 : Math.round(window.innerWidth / 2 - 120)
  const y = rect ? rect.bottom + 4 : Math.round(window.innerHeight / 4)
  Object.assign(menu, { show: true, x: Math.max(8, x), y, ids, foldersOnly: true })
}

function closeMenu() {
  menu.show = false
  listRef.value?.focus()
}

const RESPONSES = new Set(['reply', 'replyAll', 'forward', 'edit'])

function onMenuAction(type) {
  const ids = menu.ids
  closeMenu()
  if (RESPONSES.has(type)) respondTo(type, ids[0])
  else if (type === 'save') saveMessage(ids[0])
  else act(type, ids)
}

/** Save a message as an .eml file, exactly as the server has it. */
async function saveMessage(id) {
  try {
    const message = await db.messages.get(id)
    const body = (await db.bodies.get(id)) ?? (await sync.fetchBody(id))
    if (!message || !body?.raw) throw new Error('No message')
    await saveFile({
      name: exportFilename(message.subject || t('list.noSubject'), 'eml'),
      bytes: body.raw,
      title: t('actions.verb.save'),
    })
  } catch (error) {
    console.warn('[save] message', error)
    toast.show(t('actions.saveFailed'), { type: 'error', icon: 'mdi:alert-circle-outline' })
  }
}

function onMenuMove(folder) {
  const ids = menu.ids
  closeMenu()
  perform('move', ids, { destination: folder.id, destinationName: folder.label })
}

function onDropMessages({ ids, folderId, label }) {
  perform('move', ids, { destination: folderId, destinationName: label })
}

// ── Search ──
// The field updates the query a moment after typing stops, so each keystroke
// does not rescan the cache.
const searchRef = ref(null)
const searchInput = ref('')
watchDebounced(
  searchInput,
  (text) => {
    mailbox.searchText.value = text
  },
  { debounce: 200 },
)
// Choosing a folder ends the search (useMailbox clears its query).
watch(mailbox.searchText, (text) => {
  if (text !== searchInput.value && text === '') searchInput.value = ''
})

function clearSearch() {
  searchInput.value = ''
  mailbox.searchText.value = ''
  listRef.value?.focus()
}

const serverSearch = reactive({ state: 'idle', found: 0, failed: [] })
watch(mailbox.searchText, () => Object.assign(serverSearch, { state: 'idle', found: 0, failed: [] }))

/** Ask the servers too, for mail this device does not have. */
async function searchServers() {
  const text = mailbox.searchText.value
  const q = mailbox.searchQuery.value
  serverSearch.state = 'running'
  const folders = foldersFor(q, mailbox.folders.value)
  const { ids, failed } = await sync.searchServer(folders, serverCriteria(q, text))
  if (mailbox.searchText.value !== text) return
  mailbox.addServerMatches(ids)
  Object.assign(serverSearch, { state: 'done', found: ids.length, failed })
}

// ── Numori account ──
// Optional: everything works without one. Restored once; a session signed out
// elsewhere is mentioned, so the change is not silent.
const auth = useAuth()
// Encrypted sync of the mail accounts, while signed in.
useAccountSync()
const authOpen = ref(false)
const authMode = ref('login')
function openAuth(mode = 'login') {
  authMode.value = mode
  authOpen.value = true
}
function onSignedIn(user) {
  toast.show(t('account.signedInAs', { email: user?.email ?? '' }), { type: 'success', icon: 'mdi:account-check-outline' })
}
onMounted(async () => {
  await auth.restore()
  if (auth.sessionEnded.value) {
    toast.show(t('account.sessionEnded'), {
      icon: 'mdi:account-alert-outline',
      duration: 8000,
      action: t('account.signIn'),
      onAction: () => openAuth('login'),
    })
  }
})

// ── Settings ──
const settingsOpen = ref(false)
const settingsSection = ref(null)
function openSettings(section = null) {
  settingsSection.value = section
  settingsOpen.value = true
}
// Cmd/Ctrl+, opens settings, as on every desktop app.
useEventListener(
  () => (import.meta.client ? window : null),
  'keydown',
  (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === ',') {
      event.preventDefault()
      openSettings()
    }
  },
)

// ── mailto: links from other apps (desktop and phones) ──
// Links that arrived while the app was starting are collected first; later
// ones come as events. Without an account there is nothing to write from.
onMounted(async () => {
  const bridge = window.electronAPI?.app ?? phoneAppBridge()
  if (!bridge) return
  const openLink = (url) => {
    if (!mailbox.hasAccounts.value) {
      toast.show(t('compose.needsAccount'), { icon: 'mdi:account-plus-outline' })
      return
    }
    compose.openMailto(url, composeAccountId())
  }
  bridge.onMailto(openLink)
  // Accounts load from the database a moment after the page; wait for them.
  await until(() => mailbox.accounts.value.length > 0).toBe(true, { timeout: 3000 })
  for (const url of (await bridge.takeMailto()) ?? []) openLink(url)
})

// ── Accounts ──
// ── Notifications ──
// New mail shows a notification while the app is in the background; one
// opens its message, a summary its account's inbox.
const notifications = useNotifications()
const backgroundChecks = useBackgroundChecks()

async function openTarget({ accountId, messageId }) {
  settingsOpen.value = false
  setupOpen.value = false
  await until(() => mailbox.folders.value.some((f) => f.accountId === accountId))
    .toBe(true, { timeout: 5000 })
    .catch(() => {})
  const inbox = mailbox.folders.value.find((f) => f.accountId === accountId && f.role === 'inbox')
  if (inbox) onSelectView({ type: 'folder', folderId: inbox.id })
  if (!messageId) return
  await until(() => mailbox.messages.value.some((m) => m.id === messageId))
    .toBe(true, { timeout: 5000 })
    .catch(() => {})
  if (isWide.value) mailbox.select(messageId)
  else openOnMobile(messageId)
}

onMounted(() => {
  notifications.start({ accounts: mailbox.accounts, open: openTarget })
  // Phones: new mail is checked for while the app is closed, too.
  backgroundChecks.start({ accounts: mailbox.accounts })
  onNotificationOpen(openTarget)
})

const setupOpen = ref(false)

function onAccountAdded(account) {
  setupOpen.value = false
  // The phones ask before showing notifications; the first account is when
  // there is something to be notified about.
  notifications.permission().then((state) => {
    if (state === 'prompt' && notifications.enabled.value) notifications.request()
  })
  toast.show(t('setup.added', { name: account.name }), { type: 'success', icon: 'mdi:check-circle-outline' })
}

// ── Writing ──
const outboxOpen = ref(false)

/** The account a new message is from: the open folder's, else the open message's, else the first. */
const composeAccountId = () =>
  mailbox.viewAccount.value?.id ?? mailbox.selectedMessage.value?.accountId ?? mailbox.accounts.value[0]?.id

const startCompose = () => {
  sidebarOpen.value = false
  compose.compose(composeAccountId())
}

const selectedIsDraft = computed(() => {
  const m = mailbox.selectedMessage.value
  return !!m && mailbox.foldersById.value.get(m.folderId)?.role === 'drafts'
})

/** Reply all only when it would reach someone Reply does not. */
const canReplyAll = computed(() => {
  const m = mailbox.selectedMessage.value
  const account = m && mailbox.accountsById.value.get(m.accountId)
  if (!account) return false
  return replyRecipients(m, { mode: 'replyAll', own: ownAddresses(account) }).cc.length > 0
})

/**
 * @param {'reply' | 'replyAll' | 'forward' | 'edit'} mode
 * @param {string} [id] Defaults to the open message.
 */
function respondTo(mode, id = mailbox.selectedId.value) {
  if (!id) return
  const run = mode === 'edit' ? compose.editServerDraft(id) : compose.respond(id, mode)
  run.catch((error) => {
    console.warn('[compose]', error)
    toast.show(t('compose.couldNotOpen'), { type: 'warning', icon: 'mdi:alert-outline' })
  })
}

const onMailto = (href) => compose.openMailto(href, mailbox.selectedMessage.value?.accountId)

function onEditOutbox(id) {
  outboxOpen.value = false
  compose.reopenFromOutbox(id)
}

// ── Keyboard ──
const helpOpen = ref(false)

/** Move the open message up or down the list. */
function step(delta) {
  const list = mailbox.messages.value
  if (!list.length) return
  const index = list.findIndex((m) => m.id === mailbox.selectedId.value)
  const next = index < 0 ? 0 : Math.min(list.length - 1, Math.max(0, index + delta))
  if (list[next].id !== mailbox.selectedId.value) mailbox.select(list[next].id)
}

function toggleCheck() {
  const id = mailbox.selectedId.value
  if (!id) return
  const next = new Set(checked.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  checked.value = next
}

const { modLabel } = useKeyboardShortcuts(
  (command) => {
    switch (command) {
      case 'next':
        return step(1)
      case 'previous':
        return step(-1)
      case 'toggleCheck':
        return toggleCheck()
      case 'clearSelection':
        if (checked.value.size) checked.value = new Set()
        return
      case 'goInbox':
        return onSelectView({ type: 'smart', id: 'inbox' })
      case 'undo':
        return actions.undo()
      case 'help':
        helpOpen.value = true
        return
      case 'move':
        return openMoveMenu(targetIds())
      case 'search':
        searchRef.value?.focus()
        searchRef.value?.select()
        return
      case 'compose':
        return startCompose()
      case 'reply':
      case 'replyAll':
      case 'forward':
        return respondTo(selectedIsDraft.value ? 'edit' : command)
      default:
        return act(command)
    }
  },
  {
    enabled: () =>
      mailbox.hasAccounts.value &&
      !menu.show &&
      !pendingDestroy.value &&
      !helpOpen.value &&
      !outboxOpen.value &&
      !setupOpen.value &&
      !settingsOpen.value &&
      !authOpen.value,
  },
)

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
