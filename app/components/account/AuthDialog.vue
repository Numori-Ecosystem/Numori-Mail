<template>
  <UiModal :show="show" max-width="sm" labelledby="auth-title" @close="emit('close')">
    <div class="p-5">
      <div class="mb-4 flex items-center justify-between">
        <h2 id="auth-title" class="text-base font-semibold text-gray-900 dark:text-gray-100">{{ title }}</h2>
        <UiButton variant="ghost" color="gray" icon-only size="sm" :aria-label="$t('account.close')" @click="emit('close')">
          <UiIcon name="mdi:close" class="size-5" />
        </UiButton>
      </div>

      <!-- Sign in / create -->
      <template v-if="step === 'auth'">
        <UiSegmented
          v-model="mode"
          block
          class="mb-4"
          :aria-label="$t('account.title')"
          :options="[
            { value: 'login', label: $t('account.signIn') },
            { value: 'register', label: $t('account.create') },
          ]"
        />
        <p class="mb-4 text-sm text-gray-600 dark:text-gray-400">
          {{ mode === 'login' ? $t('account.signInIntro') : $t('account.createIntro') }}
        </p>
        <form class="space-y-3" novalidate @submit.prevent="submit">
          <UiFormField v-if="mode === 'register'" :label="$t('account.name')">
            <UiInput v-model="name" autocomplete="name" />
          </UiFormField>
          <UiFormField :label="$t('account.email')">
            <UiInput v-model="email" type="email" autocomplete="email" inputmode="email" required />
          </UiFormField>
          <UiFormField :label="$t('account.password')" :hint="mode === 'register' ? $t('account.passwordHint') : ''">
            <UiInput v-model="password" type="password" :autocomplete="mode === 'register' ? 'new-password' : 'current-password'" required />
          </UiFormField>
          <UiFormField v-if="mode === 'register'" :label="$t('account.confirmPassword')" :error="mismatch ? $t('account.errors.mismatch') : ''">
            <UiInput v-model="confirm" type="password" autocomplete="new-password" required />
          </UiFormField>
          <UiAlert v-if="mode === 'register'" color="amber" icon="mdi:key-alert-outline">{{ $t('account.rememberPassword') }}</UiAlert>
          <UiAlert v-if="problem" color="red" icon="mdi:alert-circle-outline" role="alert">{{ problem }}</UiAlert>
          <UiButton type="submit" block :loading="auth.loading.value" :disabled="!canSubmit">
            {{ mode === 'login' ? $t('account.signIn') : $t('account.create') }}
          </UiButton>
        </form>
        <p v-if="mode === 'login'" class="mt-3 text-center">
          <button type="button" class="text-sm text-primary-600 hover:underline dark:text-primary-400" @click="startRecovery">
            {{ $t('account.forgot') }}
          </button>
        </p>
      </template>

      <!-- Verify the email after creating the account -->
      <form v-else-if="step === 'verify'" class="space-y-3" novalidate @submit.prevent="verify">
        <p class="text-sm text-gray-600 dark:text-gray-400">{{ $t('account.verifyIntro', { email: auth.user.value?.email }) }}</p>
        <UiFormField :label="$t('account.code')">
          <UiInput v-model="code" inputmode="numeric" autocomplete="one-time-code" :maxlength="6" />
        </UiFormField>
        <UiAlert v-if="problem" color="red" icon="mdi:alert-circle-outline" role="alert">{{ problem }}</UiAlert>
        <UiButton type="submit" block :loading="auth.loading.value" :disabled="code.length !== 6">{{ $t('account.verify') }}</UiButton>
        <div class="flex justify-between">
          <button type="button" class="text-sm text-primary-600 hover:underline dark:text-primary-400" @click="resend">{{ $t('account.resend') }}</button>
          <button type="button" class="text-sm text-gray-500 hover:underline dark:text-gray-400" @click="emit('close')">{{ $t('account.later') }}</button>
        </div>
      </form>

      <!-- Recovery: address -->
      <form v-else-if="step === 'recovery-email'" class="space-y-3" novalidate @submit.prevent="requestRecovery">
        <UiAlert color="amber" icon="mdi:database-remove-outline">{{ $t('account.recovery.warning') }}</UiAlert>
        <p class="text-sm text-gray-600 dark:text-gray-400">{{ $t('account.recovery.intro') }}</p>
        <UiFormField :label="$t('account.email')">
          <UiInput v-model="email" type="email" autocomplete="email" inputmode="email" required />
        </UiFormField>
        <UiAlert v-if="problem" color="red" icon="mdi:alert-circle-outline" role="alert">{{ problem }}</UiAlert>
        <UiButton type="submit" block :loading="auth.loading.value" :disabled="!email">{{ $t('account.recovery.send') }}</UiButton>
        <p class="text-center">
          <button type="button" class="text-sm text-primary-600 hover:underline dark:text-primary-400" @click="step = 'auth'">{{ $t('account.backToSignIn') }}</button>
        </p>
      </form>

      <!-- Recovery: code -->
      <form v-else-if="step === 'recovery-code'" class="space-y-3" novalidate @submit.prevent="checkCode">
        <p class="text-sm text-gray-600 dark:text-gray-400">{{ $t('account.recovery.sent', { email }) }}</p>
        <UiFormField :label="$t('account.code')">
          <UiInput v-model="code" inputmode="numeric" autocomplete="one-time-code" :maxlength="6" />
        </UiFormField>
        <UiAlert v-if="problem" color="red" icon="mdi:alert-circle-outline" role="alert">{{ problem }}</UiAlert>
        <UiButton type="submit" block :loading="auth.loading.value" :disabled="code.length !== 6">{{ $t('account.verify') }}</UiButton>
      </form>

      <!-- Recovery: new password -->
      <form v-else-if="step === 'recovery-password'" class="space-y-3" novalidate @submit.prevent="reset">
        <UiAlert color="red" icon="mdi:database-remove-outline">{{ $t('account.recovery.final') }}</UiAlert>
        <UiFormField :label="$t('account.newPassword')" :hint="$t('account.passwordHint')">
          <UiInput v-model="password" type="password" autocomplete="new-password" required />
        </UiFormField>
        <UiFormField :label="$t('account.confirmPassword')" :error="mismatch ? $t('account.errors.mismatch') : ''">
          <UiInput v-model="confirm" type="password" autocomplete="new-password" required />
        </UiFormField>
        <UiAlert v-if="problem" color="red" icon="mdi:alert-circle-outline" role="alert">{{ problem }}</UiAlert>
        <UiButton type="submit" color="red" block :loading="auth.loading.value" :disabled="password.length < 8 || mismatch || !confirm">
          {{ $t('account.recovery.reset') }}
        </UiButton>
      </form>
    </div>
  </UiModal>
</template>

<script setup>
/**
 * AccountAuthDialog — signing in to a Numori account, creating one,
 * verifying its email, and recovering a forgotten password. Adapted from
 * Numori Clips' AuthModal.
 *
 * @emits {object} signed-in — The user, after signing in, creating or resetting.
 * @emits {void} close
 */
const props = defineProps({
  show: { type: Boolean, default: false },
  /** 'login' or 'register'. */
  initialMode: { type: String, default: 'login' },
})
const emit = defineEmits(['signed-in', 'close'])
const { t } = useI18n()
const auth = useAuth()

const step = ref('auth')
const mode = ref('login')
const name = ref('')
const email = ref('')
const password = ref('')
const confirm = ref('')
const code = ref('')
const recoveryToken = ref(null)
const problem = ref('')

watch(
  () => props.show,
  (open) => {
    if (!open) return
    step.value = 'auth'
    mode.value = props.initialMode
    name.value = ''
    email.value = ''
    password.value = ''
    confirm.value = ''
    code.value = ''
    recoveryToken.value = null
    problem.value = ''
  },
)
watch(mode, () => {
  problem.value = ''
  confirm.value = ''
})

const title = computed(() => {
  if (step.value === 'verify') return t('account.verifyTitle')
  if (step.value.startsWith('recovery')) return t('account.recovery.title')
  return mode.value === 'login' ? t('account.signInTitle') : t('account.createTitle')
})
const mismatch = computed(() => !!confirm.value && confirm.value !== password.value)
const canSubmit = computed(() =>
  mode.value === 'login'
    ? !!email.value && !!password.value
    : !!email.value && password.value.length >= 8 && password.value === confirm.value,
)

/** A failure in words, chosen by what was being done and the HTTP status. */
function explain(error, during) {
  const status = error?.status ?? 0
  if (status === 0) return t('account.errors.unreachable')
  if (during === 'login' && status === 401) return t('account.errors.credentials')
  if (during === 'register' && status === 409) return t('account.errors.taken')
  if ((during === 'code' || during === 'verify') && (status === 400 || status === 401)) return t('account.errors.code')
  if (status === 429) return t('account.errors.tooMany')
  return t('account.errors.generic')
}

async function submit() {
  problem.value = ''
  if (!canSubmit.value) return
  try {
    if (mode.value === 'login') {
      const user = await auth.login(email.value.trim(), password.value)
      emit('signed-in', user)
      emit('close')
    } else {
      const user = await auth.register(email.value.trim(), password.value, name.value.trim())
      emit('signed-in', user)
      code.value = ''
      step.value = 'verify'
    }
  } catch (error) {
    problem.value = explain(error, mode.value)
  } finally {
    password.value = ''
    confirm.value = ''
  }
}

async function verify() {
  problem.value = ''
  try {
    await auth.verifyEmail(code.value)
    emit('close')
  } catch (error) {
    problem.value = explain(error, 'verify')
  }
}

async function resend() {
  problem.value = ''
  try {
    await auth.sendVerification()
  } catch (error) {
    problem.value = explain(error, 'resend')
  }
}

function startRecovery() {
  problem.value = ''
  step.value = 'recovery-email'
}

async function requestRecovery() {
  problem.value = ''
  try {
    await auth.forgotPassword(email.value.trim())
    code.value = ''
    step.value = 'recovery-code'
  } catch (error) {
    problem.value = explain(error, 'recovery')
  }
}

async function checkCode() {
  problem.value = ''
  try {
    recoveryToken.value = await auth.verifyRecovery(email.value.trim(), code.value)
    password.value = ''
    confirm.value = ''
    step.value = 'recovery-password'
  } catch (error) {
    problem.value = explain(error, 'code')
  }
}

async function reset() {
  problem.value = ''
  try {
    await auth.resetPassword(recoveryToken.value, password.value)
    emit('signed-in', auth.user.value)
    emit('close')
  } catch (error) {
    problem.value = explain(error, 'reset')
  }
}
</script>
