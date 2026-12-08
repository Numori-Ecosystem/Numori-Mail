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

    <!-- Pull to refresh (touch screens): shown above the list as it is pulled -->
    <div
      v-if="refresh && (pull.distance > 0 || pull.refreshing)"
      class="flex shrink-0 items-end justify-center overflow-hidden text-gray-500 dark:text-gray-400"
      :class="pull.active ? '' : 'transition-[height] duration-200 motion-reduce:transition-none'"
      :style="{ height: (pull.refreshing ? PULL_TRIGGER : pull.distance) + 'px' }"
      role="status"
      :aria-label="pull.refreshing ? $t('list.refreshing') : $t('list.pullToRefresh')"
    >
      <span class="mb-3 flex size-8 items-center justify-center rounded-full bg-white shadow-sm ring-1 ring-gray-200 dark:bg-gray-800 dark:ring-gray-700">
        <UiSpinner v-if="pull.refreshing" size="xs" />
        <UiIcon
          v-else
          name="mdi:arrow-down"
          class="size-4 transition-transform"
          :class="pull.distance >= PULL_TRIGGER ? 'rotate-180 text-primary-600 dark:text-primary-300' : ''"
          aria-hidden="true"
        />
      </span>
    </div>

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
      multiselectable
      :label="title"
      :aria-activedescendant="activeRowId"
      class="min-h-0 flex-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-500 max-md:pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))]"
      @keydown="onKeydown"
      @end-reached="emit('load-more')"
      @touchstart.passive="onTouchStart"
      @touchmove.passive="onTouchMove"
      @touchend="onTouchEnd"
      @touchcancel="onTouchEnd"
    >
      <template #default="{ item, index }">
        <MailMessageRow
          :message="item"
          :row-id="rowIdOf(item.id)"
          :selected="item.id === selectedId"
          :checked="checkedIds.has(item.id)"
          :account="accountsById.get(item.accountId)"
          :show-account="showAccount"
          :show-recipients="showRecipients"
          :set-size="messages.length"
          :pos-in-set="index + 1"
          :now="now.getTime()"
          :swipeable="swipeable"
          :swipe-actions="swipeable && swipeActionsFor ? swipeActionsFor(item) : undefined"
          @select="onRowClick(index, $event)"
          @contextmenu="onContextMenu(index, $event)"
          @dragstart="onDragStart(index, $event)"
          @swipe="(side) => emit('swipe', { id: item.id, side })"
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
 * Multiple selection: Cmd/Ctrl-click toggles a message, Shift-click selects a
 * range, X toggles the current message, Shift with Up/Down extends, and
 * Cmd/Ctrl+A selects everything loaded. The list reports the set through
 * `update:checkedIds`; the page acts on it.
 *
 * Dragging a row (or the selection it belongs to) carries the message ids as
 * `application/x-numori-messages`, which the sidebar's folders accept.
 *
 * Touch screens (`swipeable`): rows swipe for the actions `swipeActionsFor`
 * gives each message, and pulling down at the top calls `refresh`, with a
 * spinner until it settles.
 *
 * @emits {string} select — A message was chosen (its id).
 * @emits {string} open — Enter was pressed on the selected message.
 * @emits {Set<string>} update:checkedIds — The multiple selection changed.
 * @emits {{ ids: string[], x: number, y: number }} contextmenu — A row was right-clicked.
 * @emits {void} load-more — Scrolled near the end of the loaded page.
 * @emits {{ id: string, side: 'start' | 'end' }} swipe — A row was swiped.
 * @slot actions — Header buttons beside the title.
 */
const props = defineProps({
  messages: { type: Array, required: true },
  title: { type: String, required: true },
  subtitle: { type: String, default: '' },
  selectedId: { type: String, default: null },
  /** The multiple selection. */
  checkedIds: { type: Set, default: () => new Set() },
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
  /** Touch screens: rows swipe instead of dragging. */
  swipeable: { type: Boolean, default: false },
  /** message → `{ start?, end? }` swipe actions (see MailMessageRow). */
  swipeActionsFor: { type: Function, default: null },
  /** Pull to refresh: called when pulled far enough; may return a promise. */
  refresh: { type: Function, default: null },
})

const emit = defineEmits(['select', 'open', 'load-more', 'update:checkedIds', 'contextmenu', 'swipe'])

/** MIME type for dragged messages; the sidebar accepts it. */
const DRAG_TYPE = 'application/x-numori-messages'

/** Row height in pixels. Fixed, as UiVirtualList requires. */
const ROW_HEIGHT = 84

const headingId = useId()
const listRef = ref(null)
const now = useNow({ scheduler: (update) => useIntervalFn(update, 60_000) })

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

// ── Multiple selection ──
let anchor = null

const setChecked = (ids) => emit('update:checkedIds', new Set(ids))

function toggleChecked(index) {
  const id = props.messages[index]?.id
  if (!id) return
  const next = new Set(props.checkedIds)
  // Starting a multiple selection includes the message already open.
  if (next.size === 0 && props.selectedId && props.selectedId !== id) next.add(props.selectedId)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  anchor = index
  setChecked(next)
}

function checkRange(from, to) {
  const [a, b] = from <= to ? [from, to] : [to, from]
  setChecked(props.messages.slice(a, b + 1).map((m) => m.id))
}

function onRowClick(index, event) {
  if (event?.metaKey || event?.ctrlKey) {
    toggleChecked(index)
    return
  }
  if (event?.shiftKey) {
    checkRange(anchor ?? Math.max(0, selectedIndex.value), index)
    return
  }
  anchor = index
  if (props.checkedIds.size) setChecked([])
  choose(index)
}

/** The ids an action on this row means: the selection it is part of, or just it. */
function idsFor(index) {
  const id = props.messages[index]?.id
  return props.checkedIds.has(id) ? [...props.checkedIds] : [id]
}

function onContextMenu(index, event) {
  if (!props.checkedIds.has(props.messages[index].id)) {
    if (props.checkedIds.size) setChecked([])
    choose(index)
  }
  emit('contextmenu', { ids: idsFor(index), x: event.clientX, y: event.clientY })
}

function onDragStart(index, event) {
  const ids = idsFor(index)
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids))
  event.dataTransfer.setData('text/plain', ids.length === 1 ? props.messages[index].subject : `${ids.length}`)
}

function onKeydown(event) {
  const last = props.messages.length - 1
  if (last < 0) return
  const current = selectedIndex.value
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
    event.preventDefault()
    setChecked(props.messages.map((m) => m.id))
    return
  }
  if (event.altKey || event.ctrlKey || event.metaKey) return
  if (event.shiftKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    event.preventDefault()
    const from = current < 0 ? 0 : current
    const to = event.key === 'ArrowDown' ? Math.min(last, from + 1) : Math.max(0, from - 1)
    if (anchor === null) anchor = from
    checkRange(anchor, to)
    emit('select', props.messages[to].id)
    listRef.value?.scrollToIndex(to)
    return
  }
  if (event.key === 'x' && current >= 0) {
    event.preventDefault()
    toggleChecked(current)
    return
  }
  if (event.key === 'Escape' && props.checkedIds.size) {
    event.preventDefault()
    setChecked([])
    return
  }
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
  anchor = next
  choose(next)
}

// ── Pull to refresh ──
/** Pixels pulled before letting go refreshes; the pull is damped by half. */
const PULL_TRIGGER = 64
const PULL_MAX = 96
const pull = reactive({ active: false, distance: 0, refreshing: false })
let pullStart = null

function onTouchStart(event) {
  if (!props.refresh || pull.refreshing || event.touches.length !== 1) return
  const scroller = listRef.value?.scrollerRef
  pullStart = scroller && scroller.scrollTop <= 0 ? event.touches[0].clientY : null
}

function onTouchMove(event) {
  if (pullStart === null) return
  const dy = event.touches[0].clientY - pullStart
  if (dy <= 0 || (listRef.value?.scrollerRef?.scrollTop ?? 0) > 0) {
    pull.active = false
    pull.distance = 0
    return
  }
  pull.active = true
  pull.distance = Math.min(PULL_MAX, dy / 2)
}

async function onTouchEnd() {
  if (pullStart === null) return
  pullStart = null
  const go = pull.distance >= PULL_TRIGGER
  pull.active = false
  pull.distance = 0
  if (!go) return
  pull.refreshing = true
  try {
    await props.refresh()
  } finally {
    pull.refreshing = false
  }
}

/** Put keyboard focus on the list (used after switching views). */
const focus = () => listRef.value?.scrollerRef?.focus()

defineExpose({ focus })
</script>
