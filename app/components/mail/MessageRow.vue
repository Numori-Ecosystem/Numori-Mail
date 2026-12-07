<template>
  <div class="relative h-full overflow-hidden" :class="swipe.active ? 'touch-none' : 'touch-pan-y'">
  <!-- What a swipe will do, revealed behind the row as it moves -->
  <div
    v-if="swipe.dx !== 0 && swipeAction"
    class="absolute inset-y-0 flex items-center overflow-hidden px-6 text-white"
    :class="[swipeAction.color, swipe.dx > 0 ? 'left-0 justify-start' : 'right-0 justify-end']"
    :style="{ width: Math.abs(swipe.dx) + 'px' }"
    aria-hidden="true"
  >
    <span class="flex shrink-0 items-center gap-2 text-sm font-semibold" :class="swipe.armed ? '' : 'opacity-60'">
      <UiIcon :name="swipeAction.icon" class="size-6" />
      {{ swipeAction.label }}
    </span>
  </div>
  <div
    :id="rowId"
    role="option"
    :aria-selected="selected ? 'true' : 'false'"
    :aria-setsize="setSize"
    :aria-posinset="posInSet"
    :draggable="swipeable ? 'false' : 'true'"
    class="group relative flex h-full cursor-pointer gap-3 border-b border-gray-100 px-4 py-3 select-none dark:border-gray-800/70"
    :class="[
      checked
        ? 'bg-primary-100/70 dark:bg-primary-400/20'
        : selected
          ? 'bg-primary-50 dark:bg-primary-400/10'
          : 'hover:bg-gray-50 dark:hover:bg-gray-800/40',
      swipe.active ? '' : 'transition-transform duration-200 ease-out motion-reduce:transition-none',
    ]"
    :style="swipe.dx ? { transform: 'translateX(' + swipe.dx + 'px)' } : undefined"
    @click="onClick"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="cancelSwipe"
    @contextmenu.prevent="emit('contextmenu', $event)"
    @dragstart="emit('dragstart', $event)"
  >
    <!-- Account mark, in unified views only -->
    <span
      v-if="account && showAccount"
      class="absolute inset-y-2 left-0 w-1 rounded-r-full"
      :class="accountColorClasses(account.color).dot"
      aria-hidden="true"
    />

    <div class="relative shrink-0 pt-0.5">
      <span
        v-if="checked"
        class="inline-flex size-8 items-center justify-center rounded-full bg-primary-600 text-white"
        aria-hidden="true"
      >
        <UiIcon name="mdi:check" class="size-5" />
      </span>
      <UiAvatar v-else size="sm" color="gray" :initials="initialsOf(person)" :alt="displayName(person)" />
      <span
        v-if="message.unread"
        class="absolute -top-0.5 -left-0.5 size-2.5 rounded-full bg-primary-500 ring-2 ring-white dark:ring-gray-900"
        aria-hidden="true"
      />
    </div>

    <div class="min-w-0 flex-1">
      <span v-if="statusText" class="sr-only">{{ statusText }}, </span>
      <div class="flex items-baseline gap-2">
        <span
          class="min-w-0 flex-1 truncate text-sm"
          :class="message.unread ? 'font-semibold text-gray-900 dark:text-gray-50' : 'font-medium text-gray-700 dark:text-gray-300'"
          >{{ heading }}</span
        >
        <time
          class="shrink-0 text-xs tabular-nums"
          :class="message.unread ? 'font-semibold text-primary-700 dark:text-primary-300' : quiet"
          :datetime="new Date(message.date).toISOString()"
          >{{ formatListDate(message.date, { now, locale }) }}</time
        >
      </div>
      <div class="flex items-center gap-1.5">
        <span
          class="min-w-0 flex-1 truncate text-sm"
          :class="message.unread ? 'font-medium text-gray-900 dark:text-gray-100' : 'text-gray-700 dark:text-gray-300'"
          ><span class="sr-only">, </span>{{ message.subject || $t('list.noSubject') }}</span
        >
        <span v-if="detailText" class="sr-only">, {{ detailText }}</span>
        <UiIcon v-if="message.answered" name="mdi:reply" class="size-3.5 shrink-0 text-gray-400" aria-hidden="true" />
        <UiIcon v-if="message.hasAttachments" name="mdi:paperclip" class="size-3.5 shrink-0 text-gray-400" aria-hidden="true" />
        <UiIcon v-if="message.flagged" name="mdi:flag" class="size-3.5 shrink-0 text-warning-600 dark:text-warning-400" aria-hidden="true" />
      </div>
      <p class="truncate text-xs" :class="quiet" aria-hidden="true">{{ message.snippet }}</p>
    </div>
  </div>
  </div>
</template>

<script setup>
/**
 * MailMessageRow — one message in the list: sender (or recipients, in Sent and
 * Drafts), date, subject, snippet, and small status icons.
 *
 * It is an `option` in the list's listbox. Focus stays on the list itself
 * (`aria-activedescendant` points here), which is what lets a virtualised list
 * be keyboard-navigable even though most rows are not in the DOM. Its
 * name is what the row shows (sender, date, subject), with what the dots and
 * icons mean added for screen readers: unread and flagged first, then
 * attachments and the account. The snippet is left out, to keep it short.
 *
 * Rows can be dragged (onto a folder in the sidebar) and right-clicked for a
 * menu; the list decides what those mean.
 *
 * On touch screens (`swipeable`) a row can be swiped instead of dragged:
 * right for `swipeActions.start`, left for `swipeActions.end`. The action
 * shows behind the row as it moves, and runs when released past a third of
 * the row. Vertical movement stays the list's scrolling. Swiping is a
 * shortcut: every action is also in the menu and the action bar.
 *
 * @emits {MouseEvent} select — The row was clicked (the event carries the modifier keys).
 * @emits {MouseEvent} contextmenu — The row was right-clicked.
 * @emits {DragEvent} dragstart — The row started to be dragged.
 * @emits {'start' | 'end'} swipe — The row was swiped right (start) or left (end).
 */
import { displayName, formatAddressList, initialsOf } from '~/utils/address.js'
import { formatListDate } from '~/utils/format.js'
import { accountColorClasses } from '~/utils/accountColors.js'

const props = defineProps({
  message: { type: Object, required: true },
  /** Element id, referenced by the list's aria-activedescendant. */
  rowId: { type: String, required: true },
  selected: { type: Boolean, default: false },
  /** Part of a multiple selection. */
  checked: { type: Boolean, default: false },
  /** The message's account, for the colour mark. */
  account: { type: Object, default: null },
  /** Show the account mark (unified views). */
  showAccount: { type: Boolean, default: false },
  /** Show recipients instead of the sender (Sent, Drafts). */
  showRecipients: { type: Boolean, default: false },
  setSize: { type: Number, required: true },
  posInSet: { type: Number, required: true },
  /** Reference time for relative dates. */
  now: { type: Number, required: true },
  /** Touch screens: swipe for actions instead of dragging. */
  swipeable: { type: Boolean, default: false },
  /** `{ start?, end? }`, each `{ icon, label, color }` (a background class). */
  swipeActions: { type: Object, default: () => ({}) },
})

const emit = defineEmits(['select', 'contextmenu', 'dragstart', 'swipe'])
const { t, locale } = useI18n()

const person = computed(() => (props.showRecipients ? props.message.to?.[0] : props.message.from))

const heading = computed(() => {
  if (!props.showRecipients) return displayName(props.message.from) || t('list.unknownSender')
  const list = formatAddressList(props.message.to, {
    and: t('list.and'),
    others: (count) => t('list.others', { count }, count),
  })
  return list ? t('list.toRecipients', { list }) : t('list.noRecipients')
})

// ── Swiping ──
/** Movement before deciding between a swipe and a scroll. */
const SLOP = 10
const swipe = reactive({ active: false, dx: 0, armed: false, width: 0 })
let start = null
let swiped = false

const swipeAction = computed(() =>
  swipe.dx > 0 ? props.swipeActions.start : swipe.dx < 0 ? props.swipeActions.end : null,
)

function onPointerDown(event) {
  if (!props.swipeable || event.pointerType === 'mouse' || !event.isPrimary) return
  start = { x: event.clientX, y: event.clientY, id: event.pointerId }
  swiped = false
}

function onPointerMove(event) {
  if (!start || event.pointerId !== start.id) return
  const dx = event.clientX - start.x
  const dy = event.clientY - start.y
  if (!swipe.active) {
    if (Math.abs(dy) > SLOP && Math.abs(dy) > Math.abs(dx)) {
      start = null // a scroll
      return
    }
    if (Math.abs(dx) < SLOP) return
    if (!(dx > 0 ? props.swipeActions.start : props.swipeActions.end)) return
    swipe.active = true
    swipe.width = event.currentTarget.offsetWidth || 1
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }
  const allowed = dx > 0 ? props.swipeActions.start : props.swipeActions.end
  swipe.dx = allowed ? dx : 0
  swipe.armed = Math.abs(swipe.dx) > swipe.width / 3
}

function onPointerUp() {
  if (!swipe.active) {
    start = null
    return
  }
  const direction = swipe.armed ? (swipe.dx > 0 ? 'start' : 'end') : null
  swiped = true
  cancelSwipe()
  if (direction) emit('swipe', direction)
}

function cancelSwipe() {
  start = null
  swipe.active = false
  swipe.armed = false
  swipe.dx = 0
}

function onClick(event) {
  // The click that ends a swipe does not open the message.
  if (swiped) {
    swiped = false
    return
  }
  emit('select', event)
}

/** Read before the row: what the dot and the check mark show. */
const statusText = computed(() =>
  [
    props.checked ? t('list.a11y.checked') : null,
    props.message.unread ? t('list.a11y.unread') : null,
    props.message.flagged ? t('list.a11y.flagged') : null,
  ]
    .filter(Boolean)
    .join(', '),
)

/** Read after the subject: what the icons and the colour mark show. */
const detailText = computed(() =>
  [
    props.message.hasAttachments ? t('list.a11y.attachment') : null,
    props.showAccount && props.account ? props.account.name : null,
  ]
    .filter(Boolean)
    .join(', '),
)

/** Secondary text: darker on a selected row's tint, to keep its contrast. */
const quiet = computed(() =>
  props.selected || props.checked ? 'text-gray-600 dark:text-gray-400' : 'text-gray-500 dark:text-gray-400',
)
</script>
