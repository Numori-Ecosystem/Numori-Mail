<template>
  <UiModal :show="!!row" max-width="lg" :labelledby="titleId" @close="emit('close')">
    <div v-if="row" class="space-y-4 p-5" data-testid="smime-details">
      <div class="flex items-start justify-between gap-3">
        <div class="flex min-w-0 items-center gap-3">
          <UiIconTile :icon="row.type === 'smime-ca' ? 'mdi:certificate-outline' : 'mdi:card-account-details-outline'" :color="row.type === 'smime-identity' ? 'primary' : 'gray'" />
          <h2 :id="titleId" class="min-w-0 truncate text-base font-semibold text-gray-900 dark:text-gray-100">{{ row.subject }}</h2>
        </div>
        <UiButton variant="ghost" color="gray" icon-only size="sm" :aria-label="$t('pgp.close')" @click="emit('close')">
          <UiIcon name="mdi:close" class="size-5" />
        </UiButton>
      </div>

      <UiAlert v-if="trust" :color="trust.trusted ? 'green' : 'amber'" :icon="trust.trusted ? 'mdi:shield-check-outline' : 'mdi:shield-alert-outline'" data-testid="smime-trust">
        {{ trust.trusted ? $t('smime.settings.trusted', { root: trust.root ?? '' }) : $t(`smime.read.trust.${trust.reason}`) }}
      </UiAlert>

      <div>
        <p class="text-xs font-medium text-gray-500 dark:text-gray-400">{{ $t('smime.settings.fingerprint') }}</p>
        <p class="mt-1 font-mono text-xs break-all text-gray-900 select-all dark:text-gray-100">{{ formatFingerprint(row.fingerprint) }}</p>
      </div>

      <UiDescriptionList :items="facts" />

      <div class="flex flex-wrap gap-2">
        <UiButton size="sm" variant="outline" color="gray" @click="exportCert">
          <UiIcon name="mdi:download" class="size-4" />
          {{ $t('smime.settings.export') }}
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
      :title="$t('smime.settings.removeTitle')"
      :confirm-label="$t('settings.encryption.remove')"
      :cancel-label="$t('pgp.cancel')"
      @close="confirming = false"
      @confirm="remove"
    >
      {{ $t(`smime.settings.remove.${row?.type ?? 'smime-cert'}`) }}
    </UiPrompt>
  </UiModal>
</template>

<script setup>
/**
 * SettingsCertDetails — one S/MIME certificate: whom it is for, who issued
 * it, its dates, whether it is trusted for email now and through which
 * root; save it (to give to others), or remove it.
 *
 * @emits {void} close
 */
import { formatFingerprint } from '~/utils/pgp.js'
import { saveFile, safeFilename } from '~/utils/saveFile.js'

const props = defineProps({
  /** A `keys` row of an S/MIME type, or null when closed. */
  row: { type: Object, default: null },
})
const emit = defineEmits(['close'])
const { t, locale } = useI18n()
const security = useEncryption()
const titleId = useId()
const confirming = ref(false)
const trust = ref(null)

watch(
  () => props.row,
  async (row) => {
    trust.value = null
    if (!row || row.type === 'smime-ca') return
    const result = await security.certs.trust(await security.certs.certOf(row))
    if (props.row?.id === row.id) trust.value = result
  },
  { immediate: true },
)

const dateOf = (ms) => new Date(ms).toLocaleDateString(locale.value, { dateStyle: 'medium' })
const facts = computed(() => {
  const r = props.row
  if (!r) return []
  const uses = [r.canSign && t('smime.settings.uses.sign'), r.canEncrypt && t('smime.settings.uses.encrypt')].filter(Boolean)
  return [
    { label: t('settings.encryption.addresses'), value: r.emails.join(', ') || '—' },
    { label: t('smime.settings.issuer'), value: r.issuer },
    { label: t('smime.settings.validFrom'), value: dateOf(r.notBefore) },
    { label: t('smime.settings.validTo'), value: dateOf(r.notAfter) },
    { label: t('settings.encryption.algorithm'), value: r.algorithm },
    { label: t('settings.encryption.usable'), value: r.forEmail ? uses.join(', ') || '—' : t('smime.read.trust.notForEmail') },
    { label: t('smime.settings.serial'), value: r.serial, mono: true },
    { label: t('settings.encryption.origin'), value: t(`smime.settings.source.${r.source}`) },
  ]
})

async function exportCert() {
  const pem = await security.certs.exportCertificate(props.row.id)
  const name = safeFilename(`${props.row.emails[0] ?? props.row.subject}.pem`)
  await saveFile({ name, bytes: new TextEncoder().encode(pem), title: t('smime.settings.export') })
}

async function remove() {
  confirming.value = false
  await security.certs.remove(props.row.id)
  emit('close')
}
</script>
