<template>
  <UiModal :show="show" max-width="md" :labelledby="titleId" @close="close">
    <form class="space-y-4 p-5" novalidate data-testid="pgp-create" @submit.prevent="submit">
      <div class="flex items-center justify-between">
        <h2 :id="titleId" class="text-base font-semibold text-gray-900 dark:text-gray-100">{{ $t('settings.encryption.createTitle') }}</h2>
        <UiButton variant="ghost" color="gray" icon-only size="sm" :aria-label="$t('pgp.cancel')" @click="close">
          <UiIcon name="mdi:close" class="size-5" />
        </UiButton>
      </div>
      <p class="text-sm text-gray-600 dark:text-gray-400">{{ $t('settings.encryption.createIntro') }}</p>
      <UiFormField :label="$t('settings.encryption.address')">
        <UiSelect v-model="email" :options="options" :aria-label="$t('settings.encryption.address')" />
      </UiFormField>
      <UiFormField :label="$t('pgp.passphrase')" :hint="$t('settings.encryption.passphraseHint')" :error="tooShort ? $t('settings.encryption.passphraseShort') : ''">
        <UiInput v-model="passphrase" type="password" autocomplete="new-password" show-toggle />
      </UiFormField>
      <UiFormField :label="$t('settings.encryption.confirmPassphrase')" :error="mismatch ? $t('settings.encryption.passphraseMismatch') : ''">
        <UiInput v-model="confirm" type="password" autocomplete="new-password" />
      </UiFormField>
      <UiAlert color="amber" icon="mdi:key-alert-outline">{{ $t('settings.encryption.rememberPassphrase') }}</UiAlert>
      <UiAlert v-if="problem" color="red" icon="mdi:alert-circle-outline" role="alert">{{ problem }}</UiAlert>
      <div class="flex justify-end gap-2">
        <UiButton variant="ghost" color="gray" @click="close">{{ $t('pgp.cancel') }}</UiButton>
        <UiButton type="submit" :loading="busy" :disabled="!canSubmit">{{ $t('settings.encryption.createAction') }}</UiButton>
      </div>
    </form>
  </UiModal>
</template>

<script setup>
/**
 * SettingsKeyCreate — make a new OpenPGP key for one of your addresses,
 * protected by a passphrase.
 *
 * @emits {object} created — The new key's row.
 * @emits {void} close
 */
const MIN_PASSPHRASE = 8

const props = defineProps({
  show: { type: Boolean, default: false },
  /** `[{ email, name }]` you send from. */
  identities: { type: Array, required: true },
  /** The address to start with (one without a key). */
  suggested: { type: String, default: null },
})
const emit = defineEmits(['created', 'close'])
const { t } = useI18n()
const pgp = useEncryption()
const titleId = useId()

const email = ref('')
const passphrase = ref('')
const confirm = ref('')
const busy = ref(false)
const problem = ref('')

const options = computed(() =>
  props.identities.map((i) => ({ value: i.email, label: i.name ? `${i.name} <${i.email}>` : i.email })),
)
const tooShort = computed(() => passphrase.value.length > 0 && passphrase.value.length < MIN_PASSPHRASE)
const mismatch = computed(() => confirm.value.length > 0 && confirm.value !== passphrase.value)
const canSubmit = computed(
  () => !!email.value && passphrase.value.length >= MIN_PASSPHRASE && confirm.value === passphrase.value,
)

watch(
  () => props.show,
  (shown) => {
    if (!shown) return
    email.value = props.suggested ?? props.identities[0]?.email ?? ''
    passphrase.value = ''
    confirm.value = ''
    problem.value = ''
  },
  { immediate: true },
)

async function submit() {
  if (!canSubmit.value || busy.value) return
  busy.value = true
  problem.value = ''
  try {
    const identity = props.identities.find((i) => i.email === email.value)
    const row = await pgp.keyring.generate({ name: identity?.name || undefined, email: email.value, passphrase: passphrase.value })
    // Just made with this passphrase: no need to ask for it straight away.
    await pgp.keyring.unlock(row.id, passphrase.value)
    passphrase.value = ''
    confirm.value = ''
    emit('created', row)
  } catch (error) {
    console.error('[pgp] making a key', error)
    problem.value = t('settings.encryption.createFailed')
  } finally {
    busy.value = false
  }
}

function close() {
  passphrase.value = ''
  confirm.value = ''
  emit('close')
}
</script>
