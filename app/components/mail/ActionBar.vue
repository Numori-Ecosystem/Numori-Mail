<template>
  <div class="flex items-center gap-0.5" role="toolbar" :aria-label="$t('actions.toolbar')">
    <UiTooltip v-for="item in items" :key="item.type" :text="`${item.label} (${item.key})`" position="bottom">
      <UiButton
        variant="ghost"
        :color="item.danger ? 'red' : 'gray'"
        size="sm"
        icon-only
        :aria-label="item.label"
        :aria-keyshortcuts="item.key"
        @click="emit('action', item.type)"
      >
        <UiIcon :name="item.icon" class="size-[18px]" />
      </UiButton>
    </UiTooltip>
    <UiTooltip v-if="can.move" :text="`${$t('actions.moveTo')} (V)`" position="bottom">
      <UiButton
        variant="ghost"
        color="gray"
        size="sm"
        icon-only
        :aria-label="$t('actions.moveTo')"
        aria-keyshortcuts="V"
        @click="emit('move', $event)"
      >
        <UiIcon name="mdi:folder-move-outline" class="size-[18px]" />
      </UiButton>
    </UiTooltip>
  </div>
</template>

<script setup>
/**
 * MailActionBar — the buttons for what can be done to the open message (or
 * the selection): archive, delete, junk, flag, read/unread, move.
 *
 * Each button names its keyboard shortcut in its tooltip and in
 * `aria-keyshortcuts`, so the faster way is discoverable from the slower one.
 *
 * @emits {string} action — An action type (see app/mail/actions.js).
 * @emits {MouseEvent} move — "Move to…" was pressed; the event locates the menu.
 */
const props = defineProps({
  messages: { type: Array, default: () => [] },
  /** Roles of the folders the messages are in. */
  roles: { type: Array, default: () => [] },
  /** What the messages' accounts can do: `{ archive, junk, move }` (POP3 has none). */
  can: { type: Object, default: () => ({ archive: true, junk: true, move: true }) },
})

const emit = defineEmits(['action', 'move'])
const { t } = useI18n()

const items = computed(() => {
  const inRole = (role) => props.roles.length > 0 && props.roles.every((r) => r === role)
  const anyUnread = props.messages.some((m) => m.unread)
  const allFlagged = props.messages.length > 0 && props.messages.every((m) => m.flagged)
  const list = []
  if (!inRole('archive') && props.can.archive) list.push({ type: 'archive', icon: 'mdi:archive-outline', key: 'E' })
  if (inRole('trash')) list.push({ type: 'destroy', icon: 'mdi:delete-forever-outline', key: 'Shift+Delete', danger: true })
  else list.push({ type: 'trash', icon: 'mdi:delete-outline', key: '#' })
  if (inRole('junk')) list.push({ type: 'notJunk', icon: 'mdi:inbox-arrow-down-outline', key: '!' })
  else if (props.can.junk) list.push({ type: 'junk', icon: 'mdi:alert-octagon-outline', key: '!' })
  list.push(allFlagged ? { type: 'unflag', icon: 'mdi:flag', key: 'S' } : { type: 'flag', icon: 'mdi:flag-outline', key: 'S' })
  list.push(anyUnread ? { type: 'read', icon: 'mdi:email-open-outline', key: 'U' } : { type: 'unread', icon: 'mdi:email-mark-as-unread', key: 'U' })
  return list.map((item) => ({ ...item, label: t(`actions.verb.${item.type}`) }))
})
</script>
