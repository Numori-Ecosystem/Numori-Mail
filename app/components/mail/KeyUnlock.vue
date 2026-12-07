<template>
  <UiModal :show="!!pgp.request.value" max-width="sm" :labelledby="titleId" z="z-[60]" @close="pgp.cancel()">
    <form v-if="row" class="space-y-4 p-5" novalidate @submit.prevent="submit">
      <div class="flex items-center gap-3">
        <UiIconTile icon="mdi:key-outline" color="primary" />
        <h2 :id="titleId" class="text-base font-semibold text-gray-900 dark:text-gray-100">{{ smime ? $t('smime.unlock.title') : $t('pgp.unlock.title') }}</h2>
      </div>
      <p class="text-sm text-gray-600 dark:text-gray-400">
        {{ smime ? $t('smime.unlock.body', { name: row.subject, email: row.emails[0] ?? '' }) : $t('pgp.unlock.body', { key: userIdLabel(row.userIds[0]) ?? row.emails[0] }) }}
      </p>
      <p class="font-mono text-xs break-all text-gray-500 dark:text-gray-400">{{ formatFingerprint(row.fingerprint) }}</p>
      <UiFormField :label="smime ? $t('smime.password') : $t('pgp.passphrase')" :error="wrong ? (smime ? $t('smime.errors.BAD_PASSWORD') : $t('pgp.errors.BAD_PASSPHRASE')) : ''">
        <UiInput ref="inputRef" v-model="passphrase" type="password" autocomplete="current-password" show-toggle />
      </UiFormField>
      <p class="text-xs text-gray-500 dark:text-gray-400">{{ $t('pgp.unlock.session') }}</p>
      <div class="flex justify-end gap-2">
        <UiButton variant="ghost" color="gray" @click="pgp.cancel()">{{ $t('pgp.cancel') }}</UiButton>
        <UiButton type="submit" :loading="busy" :disabled="!passphrase">{{ $t('pgp.unlock.action') }}</UiButton>
      </div>
    </form>
  </UiModal>
</template>

<script setup>
/**
 * MailKeyUnlock — asks for a secret key's passphrase (OpenPGP) or a
 * certificate's password (S/MIME) when reading or sending needs the key
 * (useEncryption `unlock`). Mounted once, on the page. The key stays
 * unlocked in memory until the app closes or Settings → Encryption locks it.
 */
import { formatFingerprint, userIdLabel } from '~/utils/pgp.js'
import { isSmime } from '~/composables/useEncryption.js'

const pgp = useEncryption()
const titleId = useId()
const row = computed(() => pgp.request.value?.row ?? null)
const smime = computed(() => isSmime(row.value))
const passphrase = ref('')
const wrong = ref(false)
const busy = ref(false)
const inputRef = ref(null)

watch(row, (value) => {
  passphrase.value = ''
  wrong.value = false
  if (value) nextTick(() => inputRef.value?.focus())
})

async function submit() {
  if (!passphrase.value || busy.value) return
  busy.value = true
  wrong.value = false
  try {
    await pgp.answer(passphrase.value)
  } catch {
    wrong.value = true
  } finally {
    busy.value = false
  }
}
</script>
