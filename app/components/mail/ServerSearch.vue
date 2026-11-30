<template>
  <div class="flex shrink-0 items-center gap-2" role="status">
    <UiButton v-if="state === 'idle'" variant="outline" color="gray" size="xs" @click="emit('search')">
      <UiIcon name="mdi:cloud-search-outline" class="size-4" />
      {{ $t('search.servers') }}
    </UiButton>
    <span v-else-if="state === 'running'" class="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
      <UiSpinner size="xs" />
      {{ $t('search.searchingServers') }}
    </span>
    <span v-else class="flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
      <UiIcon :name="failed ? 'mdi:cloud-alert-outline' : 'mdi:cloud-check-outline'" class="size-4" aria-hidden="true" />
      {{ failed ? $t('search.serversPartly', { count: failed }, failed) : $t('search.serversDone', { count: found }, found) }}
    </span>
  </div>
</template>

<script setup>
/**
 * MailServerSearch — "Search the servers too", its progress and its outcome,
 * in the list header while a search is shown.
 *
 * @emits {void} search
 */
defineProps({
  /** 'idle' | 'running' | 'done' */
  state: { type: String, default: 'idle' },
  /** Matches the servers returned. */
  found: { type: Number, default: 0 },
  /** Accounts that could not be searched (offline, an error). */
  failed: { type: Number, default: 0 },
})
const emit = defineEmits(['search'])
</script>
