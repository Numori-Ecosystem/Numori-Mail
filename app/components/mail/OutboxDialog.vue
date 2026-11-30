<template>
  <UiModal :show="show" max-width="lg" :fullscreen-mobile="false" labelledby="outbox-title" @close="emit('close')">
    <div class="flex items-center justify-between border-b border-gray-200 px-5 py-4 dark:border-gray-800">
      <h2 id="outbox-title" class="text-base font-semibold text-gray-900 dark:text-gray-100">{{ $t('outbox.title') }}</h2>
      <UiButton variant="ghost" color="gray" icon-only :aria-label="$t('outbox.close')" @click="emit('close')">
        <UiIcon name="mdi:close" class="size-5" />
      </UiButton>
    </div>
    <div class="max-h-[60vh] overflow-y-auto px-5 py-3">
      <p v-if="!items.length" class="py-6 text-center text-sm text-gray-500 dark:text-gray-400">{{ $t('outbox.empty') }}</p>
      <ul v-else class="divide-y divide-gray-100 dark:divide-gray-800">
        <li v-for="item in items" :key="item.id" class="flex items-start gap-3 py-3">
          <UiIcon :name="iconFor(item)" class="mt-0.5 size-5 shrink-0" :class="item.state === 'failed' ? 'text-red-500' : 'text-gray-400'" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium text-gray-900 dark:text-gray-100">{{ item.subject || $t('list.noSubject') }}</p>
            <p class="truncate text-xs text-gray-500 dark:text-gray-400">
              {{ $t('outbox.to', { list: recipients(item) }) }} · {{ accountName(item.accountId) }}
            </p>
            <p class="mt-0.5 text-xs" :class="item.state === 'failed' ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-gray-400'">
              {{ stateText(item) }}
            </p>
          </div>
          <UiButton v-if="item.state === 'waiting' || item.state === 'failed'" size="xs" variant="outline" color="gray" @click="emit('edit', item.id)">
            {{ $t('outbox.edit') }}
          </UiButton>
        </li>
      </ul>
    </div>
    <div v-if="items.some((i) => i.state === 'waiting' && i.attempts > 0)" class="flex justify-end border-t border-gray-200 px-5 py-3 dark:border-gray-800">
      <UiButton size="sm" variant="outline" color="gray" @click="emit('retry')">
        <UiIcon name="mdi:refresh" class="size-4" />
        {{ $t('outbox.retry') }}
      </UiButton>
    </div>
  </UiModal>
</template>

<script setup>
/**
 * MailOutboxDialog — messages that have not left yet: waiting for a
 * connection, being sent, or refused by the server. A refused message can be
 * opened again to fix and resend.
 *
 * @emits {string} edit — Open this outbox item as a draft again.
 * @emits {void} retry — Try waiting messages now.
 * @emits {void} close
 */
import { displayName } from '~/utils/address.js'

const props = defineProps({
  show: { type: Boolean, default: false },
  items: { type: Array, default: () => [] },
  accountsById: { type: Map, required: true },
})
const emit = defineEmits(['edit', 'retry', 'close'])
const { t } = useI18n()

const accountName = (id) => props.accountsById.get(id)?.name ?? ''
const recipients = (item) => (item.to ?? []).map(displayName).join(', ')
const iconFor = (item) =>
  ({ failed: 'mdi:alert-circle-outline', sending: 'mdi:send-outline', sent: 'mdi:send-check-outline' })[item.state] ??
  'mdi:clock-outline'

function stateText(item) {
  if (item.state === 'failed') {
    const key = `errors.${item.lastError}`
    const reason = t(key)
    return t('outbox.state.failed', { reason: reason === key ? t('errors.generic') : reason })
  }
  if (item.state === 'sent') return t('outbox.state.filing')
  if (item.state === 'sending') return t('outbox.state.sending')
  return item.attempts > 0 ? t('outbox.state.offline') : t('outbox.state.waiting')
}
</script>
