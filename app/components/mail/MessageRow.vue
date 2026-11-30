<template>
  <div
    :id="rowId"
    role="option"
    :aria-selected="selected ? 'true' : 'false'"
    :aria-setsize="setSize"
    :aria-posinset="posInSet"
    :aria-label="accessibleLabel"
    draggable="true"
    class="group relative flex h-full cursor-pointer gap-3 border-b border-gray-100 px-4 py-3 select-none dark:border-gray-800/70"
    :class="
      checked
        ? 'bg-primary-100/70 dark:bg-primary-400/20'
        : selected
          ? 'bg-primary-50 dark:bg-primary-400/10'
          : 'hover:bg-gray-50 dark:hover:bg-gray-800/40'
    "
    @click="emit('select', $event)"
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
      <div class="flex items-baseline gap-2">
        <span
          class="min-w-0 flex-1 truncate text-sm"
          :class="message.unread ? 'font-semibold text-gray-900 dark:text-gray-50' : 'font-medium text-gray-700 dark:text-gray-300'"
          >{{ heading }}</span
        >
        <time
          class="shrink-0 text-xs tabular-nums"
          :class="message.unread ? 'font-semibold text-primary-700 dark:text-primary-300' : 'text-gray-500 dark:text-gray-400'"
          :datetime="new Date(message.date).toISOString()"
          >{{ formatListDate(message.date, { now, locale }) }}</time
        >
      </div>
      <div class="flex items-center gap-1.5">
        <span
          class="min-w-0 flex-1 truncate text-sm"
          :class="message.unread ? 'font-medium text-gray-900 dark:text-gray-100' : 'text-gray-700 dark:text-gray-300'"
          >{{ message.subject || $t('list.noSubject') }}</span
        >
        <UiIcon v-if="message.answered" name="mdi:reply" class="size-3.5 shrink-0 text-gray-400" aria-hidden="true" />
        <UiIcon v-if="message.hasAttachments" name="mdi:paperclip" class="size-3.5 shrink-0 text-gray-400" aria-hidden="true" />
        <UiIcon v-if="message.flagged" name="mdi:flag" class="size-3.5 shrink-0 text-warning-600 dark:text-warning-400" aria-hidden="true" />
      </div>
      <p class="truncate text-xs text-gray-500 dark:text-gray-400">{{ message.snippet }}</p>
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
 * be keyboard-navigable even though most rows are not in the DOM. The
 * accessible label reads the row the way a sighted user scans it — unread
 * state first — rather than in DOM order.
 *
 * Rows can be dragged (onto a folder in the sidebar) and right-clicked for a
 * menu; the list decides what those mean.
 *
 * @emits {MouseEvent} select — The row was clicked (the event carries the modifier keys).
 * @emits {MouseEvent} contextmenu — The row was right-clicked.
 * @emits {DragEvent} dragstart — The row started to be dragged.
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
})

const emit = defineEmits(['select', 'contextmenu', 'dragstart'])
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

const accessibleLabel = computed(() =>
  [
    props.checked ? t('list.a11y.checked') : null,
    props.message.unread ? t('list.a11y.unread') : null,
    props.message.flagged ? t('list.a11y.flagged') : null,
    heading.value,
    props.message.subject || t('list.noSubject'),
    formatListDate(props.message.date, { now: props.now, locale: locale.value }),
    props.message.hasAttachments ? t('list.a11y.attachment') : null,
    props.showAccount && props.account ? props.account.name : null,
  ]
    .filter(Boolean)
    .join(', '),
)
</script>
