<template>
  <UiModal :show="show" max-width="lg" :labelledby="titleId" @close="close">
    <form class="space-y-4 p-5" novalidate data-testid="pgp-import" @submit.prevent="submit">
      <div class="flex items-center justify-between">
        <h2 :id="titleId" class="text-base font-semibold text-gray-900 dark:text-gray-100">{{ $t('settings.encryption.importTitle') }}</h2>
        <UiButton variant="ghost" color="gray" icon-only size="sm" :aria-label="$t('pgp.cancel')" @click="close">
          <UiIcon name="mdi:close" class="size-5" />
        </UiButton>
      </div>
      <p class="text-sm text-gray-600 dark:text-gray-400">{{ $t('settings.encryption.importIntro') }}</p>

      <template v-if="!needsPassphrase">
        <UiFormField :label="$t('settings.encryption.paste')">
          <UiInput
            v-model="text"
            type="textarea"
            :rows="6"
            resize="vertical"
            class="font-mono text-xs"
            :placeholder="'-----BEGIN PGP PUBLIC KEY BLOCK-----'"
          />
        </UiFormField>
        <div class="flex items-center gap-3">
          <UiFileInput accept=".asc,.gpg,.pgp,.key,application/pgp-keys" @select="onFile">
            <UiButton tag="span" size="sm" variant="outline" color="gray">
              <UiIcon name="mdi:file-key-outline" class="size-4" />
              {{ $t('settings.encryption.chooseFile') }}
            </UiButton>
          </UiFileInput>
          <span v-if="fileName" class="min-w-0 truncate text-xs text-gray-500 dark:text-gray-400">{{ fileName }}</span>
        </div>
      </template>

      <!-- A secret key with no passphrase of its own -->
      <template v-else>
        <UiAlert color="amber" icon="mdi:key-alert-outline">{{ $t('settings.encryption.unprotected') }}</UiAlert>
        <UiFormField :label="$t('pgp.passphrase')" :error="tooShort ? $t('settings.encryption.passphraseShort') : ''">
          <UiInput v-model="passphrase" type="password" autocomplete="new-password" show-toggle />
        </UiFormField>
        <UiFormField :label="$t('settings.encryption.confirmPassphrase')" :error="mismatch ? $t('settings.encryption.passphraseMismatch') : ''">
          <UiInput v-model="confirm" type="password" autocomplete="new-password" />
        </UiFormField>
      </template>

      <UiAlert v-if="problem" color="red" icon="mdi:alert-circle-outline" role="alert">{{ problem }}</UiAlert>
      <div class="flex justify-end gap-2">
        <UiButton variant="ghost" color="gray" @click="close">{{ $t('pgp.cancel') }}</UiButton>
        <UiButton type="submit" :loading="busy" :disabled="!canSubmit">{{ $t('settings.encryption.importAction') }}</UiButton>
      </div>
    </form>
  </UiModal>
</template>

<script setup>
/**
 * SettingsKeyImport — add keys from pasted text or a file: other people's
 * public keys, or your own secret key (a backup, or one from another
 * program). A secret key without a passphrase is given one before it is
 * stored, because keys are only ever stored protected.
 *
 * @emits {object[]} imported — The rows added or updated.
 * @emits {void} close
 */
import { PGP_ERROR_CODES } from '~/mail/pgp/keyring.js'

const MIN_PASSPHRASE = 8

const props = defineProps({
  show: { type: Boolean, default: false },
})
const emit = defineEmits(['imported', 'close'])
const { t } = useI18n()
const pgp = useEncryption()
const titleId = useId()

const text = ref('')
const bytes = shallowRef(null)
const fileName = ref('')
const needsPassphrase = ref(false)
const passphrase = ref('')
const confirm = ref('')
const busy = ref(false)
const problem = ref('')

const tooShort = computed(() => passphrase.value.length > 0 && passphrase.value.length < MIN_PASSPHRASE)
const mismatch = computed(() => confirm.value.length > 0 && confirm.value !== passphrase.value)
const canSubmit = computed(() =>
  needsPassphrase.value
    ? passphrase.value.length >= MIN_PASSPHRASE && confirm.value === passphrase.value
    : !!text.value.trim() || !!bytes.value,
)

function reset() {
  text.value = ''
  bytes.value = null
  fileName.value = ''
  needsPassphrase.value = false
  passphrase.value = ''
  confirm.value = ''
  problem.value = ''
}

watch(
  () => props.show,
  (shown) => {
    if (shown) reset()
  },
)

/** @param {File} file UiFileInput gives the one file chosen. */
async function onFile(file) {
  if (!file) return
  bytes.value = new Uint8Array(await file.arrayBuffer())
  fileName.value = file.name
  text.value = ''
}

watch(text, (value) => {
  if (value) {
    bytes.value = null
    fileName.value = ''
  }
})

async function submit() {
  if (!canSubmit.value || busy.value) return
  busy.value = true
  problem.value = ''
  try {
    const input = bytes.value ?? text.value
    const rows = await pgp.keyring.import(input, needsPassphrase.value ? { passphrase: passphrase.value } : {})
    reset()
    emit('imported', rows)
  } catch (error) {
    if (error?.code === PGP_ERROR_CODES.NEEDS_PASSPHRASE) needsPassphrase.value = true
    else problem.value = t(`pgp.errors.${error?.code ?? 'INVALID_KEY'}`)
  } finally {
    busy.value = false
  }
}

function close() {
  reset()
  emit('close')
}
</script>
