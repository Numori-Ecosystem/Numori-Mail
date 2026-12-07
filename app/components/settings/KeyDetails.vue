<template>
  <UiModal :show="!!row" max-width="lg" :labelledby="titleId" @close="emit('close')">
    <div v-if="row" class="space-y-4 p-5" data-testid="pgp-details">
      <div class="flex items-start justify-between gap-3">
        <div class="flex min-w-0 items-center gap-3">
          <UiIconTile :icon="secret ? 'mdi:key-outline' : 'mdi:account-key-outline'" :color="secret ? 'primary' : 'gray'" />
          <h2 :id="titleId" class="min-w-0 truncate text-base font-semibold text-gray-900 dark:text-gray-100">
            {{ userIdLabel(row.userIds[0]) ?? row.emails[0] }}
          </h2>
        </div>
        <UiButton variant="ghost" color="gray" icon-only size="sm" :aria-label="$t('pgp.close')" @click="emit('close')">
          <UiIcon name="mdi:close" class="size-5" />
        </UiButton>
      </div>

      <div>
        <p class="text-xs font-medium text-gray-500 dark:text-gray-400">{{ $t('settings.encryption.fingerprint') }}</p>
        <p class="mt-1 font-mono text-sm break-all text-gray-900 select-all dark:text-gray-100">{{ formatFingerprint(row.fingerprint) }}</p>
        <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">{{ $t('settings.encryption.compare') }}</p>
      </div>

      <UiDescriptionList :items="facts" />

      <UiAlert v-if="secret" color="blue" icon="mdi:information-outline">{{ $t('settings.encryption.backupHint') }}</UiAlert>

      <div class="flex flex-wrap gap-2">
        <UiButton size="sm" variant="outline" color="gray" @click="exportPublic">
          <UiIcon name="mdi:download" class="size-4" />
          {{ $t('settings.encryption.exportPublic') }}
        </UiButton>
        <UiButton size="sm" variant="outline" color="gray" @click="copyPublic">
          <UiIcon name="mdi:content-copy" class="size-4" />
          {{ $t('settings.encryption.copyPublic') }}
        </UiButton>
        <UiButton v-if="secret" size="sm" variant="outline" color="gray" @click="exportSecret">
          <UiIcon name="mdi:content-save-outline" class="size-4" />
          {{ $t('settings.encryption.exportSecret') }}
        </UiButton>
        <span class="flex-1" />
        <UiButton size="sm" variant="ghost" color="red" @click="confirming = true">
          <UiIcon name="mdi:delete-outline" class="size-4" />
          {{ $t('settings.encryption.remove') }}
        </UiButton>
      </div>
    </div>

    <UiPrompt
      :show="confirming"
      icon="mdi:delete-outline"
      confirm-color="red"
      :title="$t('settings.encryption.removeTitle')"
      :confirm-label="$t('settings.encryption.remove')"
      :cancel-label="$t('pgp.cancel')"
      @close="confirming = false"
      @confirm="remove"
    >
      {{ secret ? $t('settings.encryption.removeSecret') : $t('settings.encryption.removePublic') }}
    </UiPrompt>
  </UiModal>
</template>

<script setup>
/**
 * SettingsKeyDetails — one key: its fingerprint (to compare with its owner),
 * addresses, dates and where it came from; export it, back it up, or
 * remove it.
 *
 * @emits {void} close
 */
import { formatFingerprint, keyFilename, userIdLabel } from '~/utils/pgp.js'
import { saveFile } from '~/utils/saveFile.js'

const props = defineProps({
  /** A `keys` row, or null when closed. */
  row: { type: Object, default: null },
})
const emit = defineEmits(['close'])
const { t, locale } = useI18n()
const toast = useToast()
const pgp = useEncryption()
const titleId = useId()
const confirming = ref(false)

const secret = computed(() => props.row?.type === 'pgp-secret')
const dateOf = (ms) => new Date(ms).toLocaleDateString(locale.value, { dateStyle: 'medium' })

const facts = computed(() => {
  const r = props.row
  if (!r) return []
  const items = [
    { label: t('settings.encryption.addresses'), value: r.emails.join(', ') || '—' },
    { label: t('settings.encryption.created_at'), value: dateOf(r.created) },
    {
      label: t('settings.encryption.expiry'),
      value: r.revoked ? t('settings.encryption.revoked') : r.expires ? dateOf(r.expires) : t('settings.encryption.never'),
    },
    { label: t('settings.encryption.algorithm'), value: r.algorithm + (r.bits ? ` ${r.bits}` : '') },
    { label: t('settings.encryption.origin'), value: t(`settings.encryption.source.${r.source}`) },
  ]
  if (!r.canEncrypt) items.push({ label: t('settings.encryption.usable'), value: t('settings.encryption.cannotEncrypt') })
  return items
})

const encoder = new TextEncoder()

async function exportPublic() {
  const armored = await pgp.keyring.exportPublic(props.row.id)
  await saveFile({ name: keyFilename(props.row), bytes: encoder.encode(armored), title: t('settings.encryption.exportPublic') })
}

async function copyPublic() {
  const armored = await pgp.keyring.exportPublic(props.row.id)
  await navigator.clipboard.writeText(armored)
  toast.show(t('settings.encryption.copied'), { icon: 'mdi:content-copy' })
}

async function exportSecret() {
  const armored = await pgp.keyring.exportSecret(props.row.id)
  await saveFile({ name: keyFilename(props.row, true), bytes: encoder.encode(armored), title: t('settings.encryption.exportSecret') })
}

async function remove() {
  confirming.value = false
  await pgp.keyring.remove(props.row.id)
  emit('close')
}
</script>
