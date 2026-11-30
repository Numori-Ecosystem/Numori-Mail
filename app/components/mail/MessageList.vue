<template>
  <section class="flex h-full min-h-0 flex-col bg-white dark:bg-gray-900" :aria-labelledby="headingId">
    <header class="flex h-14 shrink-0 items-center gap-3 border-b border-gray-200 px-4 dark:border-gray-800">
      <div class="min-w-0 flex-1">
        <h1 :id="headingId" class="truncate text-base font-semibold text-gray-900 dark:text-gray-50">
          {{ title }}
        </h1>
        <p v-if="subtitle" class="truncate text-xs text-gray-500 dark:text-gray-400">{{ subtitle }}</p>
      </div>
      <slot name="actions" />
    </header>

    <div v-if="loading && messages.length === 0" class="space-y-4 p-4" aria-hidden="true">
      <div v-for="n in 6" :key="n" class="flex gap-3">
        <UiSkeleton variant="circle" class="size-8" />
        <UiSkeleton :lines="3" gap="sm" class="flex-1" />
      </div>
    </div>

    <UiVirtualList
      v-else
      ref="listRef"
      :items="messages"
      :item-height="ROW_HEIGHT"
      role="listbox"
      item-role=""
      :label="title"
      :aria-activedescendant="activeRowId"
      class="min-h-0 flex-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500"
      @keydown="onKeydown"
      @end-reached="emit('load-more')"
    >
      <template #default="{ item, index }">
        <MailMessageRow
          :message="item"
          :row-id="rowIdOf(item.id)"
          :selected="item.id === selectedId"
          :account="accountsById.get(item.accountId)"
          :show-account="showAccount"
          :show-recipients="showRecipients"
          :set-size="messages.length"
          :pos-in-set="index + 1"
          :now="now.getTime()"
          @select="choose(index)"
        />
      </template>
      <template #empty>
        <UiEmptyState
          class="py-16"
          icon="mdi:email-open-outline"
          :title="emptyTitle"
          :description="emptyDescription"
        />
      </template>
    </UiVirtualList>
    <p
      v-if="loadingMore"
      class="flex shrink-0 items-center justify-center gap-2 border-t border-gray-100 py-2 text-xs text-gray-500 dark:border-gray-800 dark:text-gray-400"
      role="status"
    >
      <UiSpinner size="xs" />
      {{ $t('list.loadingOlder') }}
    </p>
  </section>
</template>

<script setup>
/**
 * MailMessageList — the middle pane: a header and a virtualised list of
 * message rows.
 *
 * Keyboard: the list is one tab stop. Up / Down (or K / J) move through
 * messages and open each one in the reading pane as you go; Home and End jump
 * to the ends; Enter opens the selected message (on small screens, where the
 * reader replaces the list). Focus stays on the list and
 * `aria-activedescendant` points at the selected row, so a screen reader
 * announces each message as you move.
 *
 * @emits {string} select — A message was chosen (its id).
 * @emits {string} open — Enter was pressed on the selected message.
 * @emits {void} load-more — Scrolled near the end of the loaded page.
 * @slot actions — Header buttons beside the title.
 */
const props = defineProps({
  messages: { type: Array, required: true },
  title: { type: String, required: true },
  subtitle: { type: String, default: '' },
  selectedId: { type: String, default: null },
  accountsById: { type: Map, required: true },
  /** Mark each row with its account's colour (unified views). */
  showAccount: { type: Boolean, default: false },
  /** Show recipients instead of senders (Sent, Drafts). */
  showRecipients: { type: Boolean, default: false },
  loading: { type: Boolean, default: false },
  emptyTitle: { type: String, required: true },
  emptyDescription: { type: String, default: '' },
  /** Older messages are being fetched from the server. */
  loadingMore: { type: Boolean, default: false },
  /** Identifies the view; changing it scrolls back to the top. */
  viewKey: { type: String, default: '' },
})

const emit = defineEmits(['select', 'open', 'load-more'])

/** Row height in pixels. Fixed, as UiVirtualList requires. */
const ROW_HEIGHT = 84

const headingId = useId()
const listRef = ref(null)
const now = useNow({ interval: 60_000 })

// A different folder starts at its newest message, not wherever the last one
// was scrolled to.
watch(
  () => props.viewKey,
  () => listRef.value?.scrollToIndex(0, 'start'),
)

const rowIdOf = (id) => `msg-${id}`
const selectedIndex = computed(() => props.messages.findIndex((m) => m.id === props.selectedId))
const activeRowId = computed(() =>
  selectedIndex.value >= 0 ? rowIdOf(props.messages[selectedIndex.value].id) : undefined,
)

function choose(index) {
  const message = props.messages[index]
  if (!message) return
  emit('select', message.id)
  listRef.value?.scrollToIndex(index)
}

function onKeydown(event) {
  if (event.altKey || event.ctrlKey || event.metaKey) return
  const last = props.messages.length - 1
  if (last < 0) return
  const current = selectedIndex.value
  let next = null
  switch (event.key) {
    case 'ArrowDown':
    case 'j':
      next = current < 0 ? 0 : Math.min(last, current + 1)
      break
    case 'ArrowUp':
    case 'k':
      next = current < 0 ? 0 : Math.max(0, current - 1)
      break
    case 'Home':
      next = 0
      break
    case 'End':
      next = last
      break
    case 'Enter':
      if (current >= 0) {
        event.preventDefault()
        emit('open', props.messages[current].id)
      }
      return
    default:
      return
  }
  event.preventDefault()
  choose(next)
}

/** Put keyboard focus on the list (used after switching views). */
const focus = () => listRef.value?.scrollerRef?.focus()

defineExpose({ focus })
</script>
