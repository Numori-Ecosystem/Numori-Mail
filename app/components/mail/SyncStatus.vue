<template>
  <span v-if="kind" class="inline-flex shrink-0 items-center normal-case" :title="label">
    <UiSpinner v-if="kind === 'busy'" size="xs" :label="label" />
    <UiIcon
      v-else
      :name="kind === 'error' ? 'mdi:alert-circle-outline' : 'mdi:cloud-off-outline'"
      class="size-3.5"
      :class="kind === 'error' ? 'text-error-600 dark:text-error-400' : 'text-gray-400'"
      role="img"
      :aria-label="label"
    />
  </span>
</template>

<script setup>
/**
 * MailSyncStatus — a small indicator beside an account's name: a spinner
 * while it connects or syncs, a cloud with a line through it while it waits
 * to retry (offline, server unreachable), and a warning when the account
 * needs attention (wrong password, bad certificate). Nothing when all is well.
 * The tooltip and accessible name say which, and why.
 */
const props = defineProps({
  /** `{ state, error, lastSyncedAt }` from the sync engine. */
  status: { type: Object, default: null },
})

const { t } = useI18n()

const kind = computed(() => {
  const state = props.status?.state
  if (state === 'connecting' || state === 'syncing') return 'busy'
  if (state === 'waiting') return 'waiting'
  if (state === 'error') return 'error'
  return null
})

const label = computed(() => {
  if (!kind.value) return ''
  const code = props.status?.error?.code
  const reason = code && t(`errors.${code}`) !== `errors.${code}` ? t(`errors.${code}`) : ''
  return [t(`sync.${kind.value}`), reason].filter(Boolean).join(' — ')
})
</script>
