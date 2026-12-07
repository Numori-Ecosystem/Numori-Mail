<template>
  <UiModal :show="!!mode" max-width="lg" :labelledby="titleId" @close="close">
    <form v-if="mode" class="space-y-4 p-5" novalidate data-testid="smime-import" @submit.prevent="submit">
      <div class="flex items-center justify-between">
        <h2 :id="titleId" class="text-base font-semibold text-gray-900 dark:text-gray-100">{{ $t(`smime.import.${mode}.title`) }}</h2>
        <UiButton variant="ghost" color="gray" icon-only size="sm" :aria-label="$t('pgp.cancel')" @click="close">
          <UiIcon name="mdi:close" class="size-5" />
        </UiButton>
      </div>
      <p class="text-sm text-gray-600 dark:text-gray-400">{{ $t(`smime.import.${mode}.intro`) }}</p>

      <UiFormField v-if="mode !== 'identity'" :label="$t('smime.import.paste')">
        <UiInput v-model="text" type="textarea" :rows="5" resize="vertical" class="font-mono text-xs" placeholder="-----BEGIN CERTIFICATE-----" />
      </UiFormField>
      <div class="flex items-center gap-3">
        <UiFileInput :accept="accept" @select="onFile">
          <UiButton tag="span" size="sm" variant="outline" color="gray">
            <UiIcon name="mdi:file-certificate-outline" class="size-4" />
            {{ $t('settings.encryption.chooseFile') }}
          </UiButton>
        </UiFileInput>
        <span v-if="fileName" class="min-w-0 truncate text-xs text-gray-500 dark:text-gray-400" data-testid="smime-file">{{ fileName }}</span>
      </div>

      <template v-if="mode === 'identity'">
        <UiFormField :label="$t('smime.password')" :hint="$t('smime.import.identity.passwordHint')">
          <UiInput v-model="password" type="password" autocomplete="current-password" show-toggle />
        </UiFormField>
      </template>
      <UiAlert v-if="mode === 'ca'" color="amber" icon="mdi:shield-alert-outline">{{ $t('smime.import.ca.warning') }}</UiAlert>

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
 * SettingsCertImport — add S/MIME certificates:
 *   identity  your certificate and private key, from a .p12 / .pfx file and
 *             its password (which then protects the key on this device);
 *   cert      someone's certificate (.cer, .crt, .pem), to encrypt to them;
 *   ca        an authority to trust (a company CA), for its certificates.
 *
 * @emits {object[]} imported
 * @emits {void} close
 */
const props = defineProps({
  /** 'identity' | 'cert' | 'ca', or null when closed. */
  mode: { type: String, default: null },
})
const emit = defineEmits(['imported', 'close'])
const { t } = useI18n()
const security = useEncryption()
const titleId = useId()

const text = ref('')
const bytes = shallowRef(null)
const fileName = ref('')
const password = ref('')
const busy = ref(false)
const problem = ref('')

const accept = computed(() =>
  props.mode === 'identity' ? '.p12,.pfx,application/x-pkcs12' : '.cer,.crt,.pem,.der,application/x-x509-ca-cert,application/pkix-cert',
)
const canSubmit = computed(() =>
  props.mode === 'identity' ? !!bytes.value && !!password.value : !!bytes.value || !!text.value.trim(),
)

function reset() {
  text.value = ''
  bytes.value = null
  fileName.value = ''
  password.value = ''
  problem.value = ''
}
watch(() => props.mode, reset)

/** @param {File} file */
async function onFile(file) {
  if (!file) return
  bytes.value = new Uint8Array(await file.arrayBuffer())
  fileName.value = file.name
  text.value = ''
}

async function submit() {
  if (!canSubmit.value || busy.value) return
  busy.value = true
  problem.value = ''
  try {
    const rows =
      props.mode === 'identity'
        ? await security.certs.importPkcs12(bytes.value, password.value)
        : await security.certs.importCertificates(bytes.value ?? text.value, { asAuthority: props.mode === 'ca' })
    reset()
    emit('imported', rows)
  } catch (error) {
    console.warn('[smime] import', error)
    problem.value = t(`smime.errors.${error?.code ?? 'INVALID_FILE'}`)
  } finally {
    busy.value = false
  }
}

function close() {
  reset()
  emit('close')
}
</script>
