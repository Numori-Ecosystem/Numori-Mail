<template>
  <div class="flex items-center gap-0.5" role="group" :aria-label="$t('compose.respond')">
    <UiTooltip v-for="item in items" :key="item.mode" :text="`${item.label} (${item.key})`" position="bottom">
      <UiButton
        variant="ghost"
        color="gray"
        size="sm"
        icon-only
        :aria-label="item.label"
        :aria-keyshortcuts="item.key"
        @click="emit('respond', item.mode)"
      >
        <UiIcon :name="item.icon" class="size-[18px]" />
      </UiButton>
    </UiTooltip>
  </div>
</template>

<script setup>
/**
 * MailReplyBar — Reply, Reply all and Forward for the open message; "Edit"
 * instead when the message is a draft.
 *
 * @emits {'reply' | 'replyAll' | 'forward' | 'edit'} respond
 */
const props = defineProps({
  /** The message is in Drafts. */
  isDraft: { type: Boolean, default: false },
  /** More than one other person is on the message, so Reply all differs from Reply. */
  canReplyAll: { type: Boolean, default: true },
})
const emit = defineEmits(['respond'])
const { t } = useI18n()

const items = computed(() => {
  if (props.isDraft) return [{ mode: 'edit', icon: 'mdi:pencil-outline', key: 'Enter', label: t('compose.editDraft') }]
  const list = [{ mode: 'reply', icon: 'mdi:reply', key: 'R', label: t('compose.reply') }]
  if (props.canReplyAll) list.push({ mode: 'replyAll', icon: 'mdi:reply-all', key: 'A', label: t('compose.replyAll') })
  list.push({ mode: 'forward', icon: 'mdi:share', key: 'F', label: t('compose.forward') })
  return list
})
</script>
