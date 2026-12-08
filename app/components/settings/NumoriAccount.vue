<template>
  <div class="p-5 md:p-8">
    <div class="mx-auto max-w-2xl">
      <SettingsSectionHeader icon="mdi:account-circle-outline" :title="$t('settings.sections.numori.label')" :description="$t('account.settings.description')" />

      <!-- Signed out -->
      <template v-if="!auth.isSignedIn.value">
        <div class="space-y-4 rounded-xl border border-gray-200 p-5 dark:border-gray-700">
          <p class="text-sm leading-relaxed text-gray-700 dark:text-gray-300">{{ $t('account.settings.why') }}</p>
          <ul class="space-y-1.5 text-sm text-gray-600 dark:text-gray-400">
            <li v-for="n in 3" :key="n" class="flex gap-2">
              <UiIcon name="mdi:check" class="mt-0.5 size-4 shrink-0 text-success-600" aria-hidden="true" />
              <span>{{ $t(`account.settings.points.${n}`) }}</span>
            </li>
          </ul>
          <div class="flex flex-wrap gap-2">
            <UiButton @click="emit('sign-in', 'register')">{{ $t('account.create') }}</UiButton>
            <UiButton variant="outline" color="gray" @click="emit('sign-in', 'login')">{{ $t('account.signIn') }}</UiButton>
          </div>
        </div>
      </template>

      <!-- Signed in -->
      <template v-else>
        <div class="flex items-center gap-4 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
          <UiAvatar color="primary" :initials="initials" :alt="user.name || user.email" />
          <div class="min-w-0 flex-1">
            <p class="truncate font-medium text-gray-900 dark:text-gray-100">{{ user.name || user.email }}</p>
            <p class="truncate text-sm text-gray-500 dark:text-gray-400">{{ user.email }}</p>
          </div>
          <UiBadge :color="user.plan === 'paid' ? 'primary' : 'gray'">{{ $t(`account.plans.${user.plan}`) }}</UiBadge>
        </div>

        <!-- Sync -->
        <div class="mt-4 flex flex-wrap items-center gap-3 rounded-xl bg-gray-50 px-4 py-3 text-sm dark:bg-gray-800/60" role="status">
          <UiIcon :name="syncIcon" class="size-5 shrink-0" :class="sync.state.value === 'error' ? 'text-red-500' : 'text-primary-500'" aria-hidden="true" />
          <span class="min-w-0 flex-1 text-gray-700 dark:text-gray-300">{{ syncText }}</span>
          <UiButton size="xs" variant="outline" color="gray" :loading="sync.state.value === 'syncing'" @click="sync.syncNow()">{{ $t('account.sync.now') }}</UiButton>
        </div>
        <UiAlert v-if="sync.unreadable.value" color="amber" icon="mdi:lock-alert-outline" class="mt-3">
          {{ $t('account.sync.unreadable', { count: sync.unreadable.value }, sync.unreadable.value) }}
        </UiAlert>

        <UiAlert v-if="!user.emailVerified" color="amber" icon="mdi:email-alert-outline" class="mt-4">
          <div class="space-y-2">
            <p>{{ $t('account.settings.unverified') }}</p>
            <form v-if="verifying" class="flex flex-wrap items-end gap-2" novalidate @submit.prevent="verify">
              <UiFormField :label="$t('account.code')" class="w-36">
                <UiInput v-model="code" inputmode="numeric" autocomplete="one-time-code" :maxlength="6" />
              </UiFormField>
              <UiButton type="submit" size="sm" :disabled="code.length !== 6" :loading="auth.loading.value">{{ $t('account.verify') }}</UiButton>
            </form>
            <UiButton v-else size="xs" variant="outline" color="gray" @click="startVerify">{{ $t('account.settings.sendCode') }}</UiButton>
            <p v-if="verifyProblem" class="text-sm text-red-700 dark:text-red-300" role="alert">{{ verifyProblem }}</p>
          </div>
        </UiAlert>

        <!-- Profile -->
        <form class="mt-6 grid gap-3 sm:grid-cols-2" novalidate @submit.prevent="saveProfile">
          <UiFormField :label="$t('account.name')">
            <UiInput v-model="profile.name" autocomplete="name" />
          </UiFormField>
          <UiFormField :label="$t('account.email')" :error="profileProblem">
            <UiInput v-model="profile.email" type="email" autocomplete="email" />
          </UiFormField>
          <div class="flex items-center gap-3 sm:col-span-2">
            <UiButton type="submit" size="sm" variant="outline" color="gray" :disabled="!profileChanged" :loading="savingProfile">{{ $t('account.settings.saveProfile') }}</UiButton>
            <span v-if="profileSaved" class="text-sm text-success-700 dark:text-success-300" role="status">{{ $t('account.settings.saved') }}</span>
          </div>
        </form>

        <!-- Plan -->
        <section class="mt-8" aria-labelledby="plan-heading">
          <h4 id="plan-heading" class="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">{{ $t('account.settings.plan') }}</h4>
          <dl class="divide-y divide-gray-100 rounded-xl border border-gray-200 text-sm dark:divide-gray-800 dark:border-gray-700">
            <div class="flex items-start justify-between gap-4 px-4 py-3">
              <dt class="text-gray-700 dark:text-gray-300">
                {{ $t('account.settings.googleSignIn') }}
                <span class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{{ $t('account.settings.googleSignInHint') }}</span>
              </dt>
              <dd class="shrink-0" :class="auth.entitlements.value.googleOAuth ? 'text-success-700 dark:text-success-300' : 'text-gray-500 dark:text-gray-400'">
                {{ auth.entitlements.value.googleOAuth ? $t('account.settings.included') : $t('account.settings.paidOnly') }}
              </dd>
            </div>
            <div class="flex items-start justify-between gap-4 px-4 py-3">
              <dt class="text-gray-700 dark:text-gray-300">{{ $t('account.settings.everythingElse') }}</dt>
              <dd class="shrink-0 text-success-700 dark:text-success-300">{{ $t('account.settings.included') }}</dd>
            </div>
          </dl>
        </section>

        <!-- Security -->
        <UiListMenu :label="$t('account.settings.security')" preset="settings" class="mt-8">
          <UiListMenuItem icon="mdi:lifebuoy" :hint="$t('account.settings.recoveryHint')" :toggle="!!user.passwordRecoveryEnabled" @update:toggle="setRecovery">
            {{ $t('account.settings.recovery') }}
            <template #suffix><UiToggle :model-value="!!user.passwordRecoveryEnabled" readonly /></template>
          </UiListMenuItem>
          <UiListMenuItem icon="mdi:timer-outline" :hint="$t('account.settings.durationHint')" :select-ref="durationRef">
            {{ $t('account.settings.duration') }}
            <template #suffix>
              <UiSelect ref="durationRef" :model-value="user.sessionDuration ?? 604800" :options="durations" size="sm" :block="false" @update:model-value="auth.setSessionDuration($event)" />
            </template>
          </UiListMenuItem>
        </UiListMenu>

        <!-- Change password -->
        <section class="mt-8" aria-labelledby="pw-heading">
          <h4 id="pw-heading" class="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">{{ $t('account.settings.changePassword') }}</h4>
          <p class="mb-3 text-sm text-gray-500 dark:text-gray-400">{{ $t('account.settings.changePasswordHint') }}</p>
          <form class="grid gap-3 sm:grid-cols-2" novalidate @submit.prevent="changePassword">
            <UiFormField :label="$t('account.currentPassword')" class="sm:col-span-2">
              <UiInput v-model="pw.current" type="password" autocomplete="current-password" />
            </UiFormField>
            <UiFormField :label="$t('account.newPassword')" :hint="$t('account.passwordHint')">
              <UiInput v-model="pw.next" type="password" autocomplete="new-password" />
            </UiFormField>
            <UiFormField :label="$t('account.confirmPassword')" :error="pw.confirm && pw.confirm !== pw.next ? $t('account.errors.mismatch') : ''">
              <UiInput v-model="pw.confirm" type="password" autocomplete="new-password" />
            </UiFormField>
            <div class="sm:col-span-2">
              <UiAlert v-if="pwProblem" color="red" icon="mdi:alert-circle-outline" class="mb-3" role="alert">{{ pwProblem }}</UiAlert>
              <UiButton type="submit" size="sm" :disabled="!pw.current || pw.next.length < 8 || pw.next !== pw.confirm" :loading="auth.loading.value">
                {{ $t('account.settings.changePassword') }}
              </UiButton>
            </div>
          </form>
        </section>

        <!-- Sessions -->
        <section class="mt-8" aria-labelledby="sessions-heading">
          <div class="mb-2 flex items-center justify-between gap-2">
            <h4 id="sessions-heading" class="text-sm font-semibold text-gray-900 dark:text-gray-100">{{ $t('account.settings.sessions') }}</h4>
            <UiButton v-if="sessions.length > 1" variant="ghost" color="red" size="xs" @click="signOutOthers">{{ $t('account.settings.signOutOthers') }}</UiButton>
          </div>
          <p v-if="sessionsProblem" class="text-sm text-gray-500 dark:text-gray-400">{{ sessionsProblem }}</p>
          <ul v-else class="divide-y divide-gray-100 rounded-xl border border-gray-200 dark:divide-gray-800 dark:border-gray-700">
            <li v-for="session in sessions" :key="session.id" class="flex items-center gap-3 px-4 py-3 text-sm">
              <UiIcon :name="/Android|iOS|Mobile/.test(session.deviceName ?? '') ? 'mdi:cellphone' : 'mdi:monitor'" class="size-5 shrink-0 text-gray-400" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <p class="truncate text-gray-900 dark:text-gray-100">
                  {{ session.deviceName || $t('account.settings.unknownDevice') }}
                  <UiBadge v-if="session.isCurrent" color="primary" class="ml-1">{{ $t('account.settings.thisDevice') }}</UiBadge>
                </p>
                <p class="truncate text-xs text-gray-500 dark:text-gray-400">{{ $t('account.settings.lastUsed', { when: formatWhen(session.lastUsedAt) }) }}</p>
              </div>
              <UiButton v-if="!session.isCurrent" variant="ghost" color="gray" size="xs" @click="revoke(session.id)">{{ $t('account.settings.signOutSession') }}</UiButton>
            </li>
          </ul>
        </section>

        <!-- Sign out, delete -->
        <UiListMenu :label="$t('account.settings.leave')" preset="settings" class="mt-8">
          <UiListMenuItem icon="mdi:logout" :hint="$t('account.settings.signOutHint')" clickable @click="signOut">{{ $t('account.signOut') }}</UiListMenuItem>
          <UiListMenuItem icon="mdi:account-remove-outline" :hint="$t('account.settings.deleteHint')" danger clickable @click="confirmDelete = true">{{ $t('account.settings.delete') }}</UiListMenuItem>
        </UiListMenu>

        <UiPrompt
          :show="confirmDelete"
          icon="mdi:account-remove-outline"
          confirm-color="red"
          :confirm-on-enter="false"
          :title="$t('account.settings.deleteTitle')"
          :confirm-label="$t('account.settings.delete')"
          :cancel-label="$t('account.settings.keep')"
          :loading="auth.loading.value"
          @close="confirmDelete = false"
          @confirm="deleteAccount"
        >
          <p class="mb-3">{{ $t('account.settings.deleteBody') }}</p>
          <UiFormField :label="$t('account.password')" :error="deleteProblem">
            <UiInput v-model="deletePassword" type="password" autocomplete="current-password" />
          </UiFormField>
        </UiPrompt>
      </template>
    </div>
  </div>
</template>

<script setup>
/**
 * SettingsNumoriAccount — the optional Numori account: sign in or create one;
 * once signed in, the profile, the plan and what it includes, email
 * verification, password recovery and session length, changing the password,
 * the devices signed in, signing out and deleting the account.
 *
 * @emits {'login' | 'register'} sign-in — Open the sign-in dialog in this mode.
 */
import { initialsOf } from '~/utils/address.js'

const emit = defineEmits(['sign-in'])
const { t, locale } = useI18n()
const auth = useAuth()
const toast = useToast()
const sync = useAccountSync()
const now = useNow({ scheduler: (update) => useIntervalFn(update, 30_000) })
const syncIcon = computed(() =>
  ({ syncing: 'mdi:sync', error: 'mdi:sync-alert', offline: 'mdi:cloud-off-outline' })[sync.state.value] ?? 'mdi:cloud-check-outline',
)
const syncText = computed(() => {
  if (sync.state.value === 'syncing') return t('account.sync.syncing')
  if (sync.state.value === 'error') return t('account.sync.error')
  if (sync.state.value === 'offline') return t('account.sync.offline')
  const at = sync.lastSyncedAt.value
  if (!at) return t('account.sync.pending')
  const minutes = Math.floor((now.value.getTime() - at) / 60_000)
  return minutes < 1 ? t('account.sync.justNow') : t('account.sync.minutesAgo', { count: minutes }, minutes)
})
const user = computed(() => auth.user.value ?? {})
const initials = computed(() => initialsOf({ name: user.value.name, address: user.value.email }))

const explain = (error) =>
  error?.status === 0 ? t('account.errors.unreachable') : error?.status === 401 ? t('account.errors.wrongPassword') : t('account.errors.generic')

// ── Profile ──
const profile = reactive({ name: '', email: '' })
watch(
  () => auth.user.value,
  (u) => {
    if (u) Object.assign(profile, { name: u.name ?? '', email: u.email ?? '' })
  },
  { immediate: true },
)
const profileChanged = computed(() => profile.name !== (user.value.name ?? '') || profile.email !== (user.value.email ?? ''))
const savingProfile = ref(false)
const profileSaved = ref(false)
const profileProblem = ref('')
async function saveProfile() {
  savingProfile.value = true
  profileSaved.value = false
  profileProblem.value = ''
  try {
    await auth.updateProfile({ name: profile.name.trim(), email: profile.email.trim() })
    profileSaved.value = true
  } catch (error) {
    profileProblem.value = error.status === 409 ? t('account.errors.taken') : explain(error)
  } finally {
    savingProfile.value = false
  }
}

// ── Verification ──
const verifying = ref(false)
const code = ref('')
const verifyProblem = ref('')
async function startVerify() {
  verifyProblem.value = ''
  try {
    await auth.sendVerification()
    verifying.value = true
  } catch (error) {
    verifyProblem.value = explain(error)
  }
}
async function verify() {
  verifyProblem.value = ''
  try {
    await auth.verifyEmail(code.value)
    verifying.value = false
  } catch (error) {
    verifyProblem.value = error.status === 400 ? t('account.errors.code') : explain(error)
  }
}

// ── Security ──
const durationRef = ref(null)
const durations = computed(() => [
  { value: 3600, label: t('account.settings.durations.hour') },
  { value: 86400, label: t('account.settings.durations.day') },
  { value: 604800, label: t('account.settings.durations.week') },
  { value: 2592000, label: t('account.settings.durations.month') },
])
const setRecovery = (enabled) => auth.setPasswordRecovery(enabled).catch(() => {})

// ── Password ──
const pw = reactive({ current: '', next: '', confirm: '' })
const pwProblem = ref('')
async function changePassword() {
  pwProblem.value = ''
  try {
    await auth.changePassword(pw.current, pw.next)
    Object.assign(pw, { current: '', next: '', confirm: '' })
    toast.show(t('account.settings.passwordChanged'), { type: 'success', icon: 'mdi:check-circle-outline', duration: 6000 })
    emit('sign-in', 'login')
  } catch (error) {
    pwProblem.value = error.status === 401 ? t('account.errors.wrongPassword') : explain(error)
  }
}

// ── Sessions ──
const sessions = ref([])
const sessionsProblem = ref('')
async function loadSessions() {
  if (!auth.isSignedIn.value) return
  try {
    sessions.value = await auth.sessions()
    sessionsProblem.value = ''
  } catch (error) {
    sessionsProblem.value = explain(error)
  }
}
watch(() => auth.isSignedIn.value, loadSessions, { immediate: true })
async function revoke(id) {
  await auth.revokeSession(id).catch(() => {})
  await loadSessions()
}
async function signOutOthers() {
  await auth.revokeOtherSessions().catch(() => {})
  await loadSessions()
}
const formatWhen = (value) => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

// ── Leaving ──
async function signOut() {
  await auth.logout()
  toast.show(t('account.signedOut'), { icon: 'mdi:logout' })
}
const confirmDelete = ref(false)
const deletePassword = ref('')
const deleteProblem = ref('')
watch(confirmDelete, () => {
  deletePassword.value = ''
  deleteProblem.value = ''
})
async function deleteAccount() {
  deleteProblem.value = ''
  try {
    await auth.remove(deletePassword.value)
    confirmDelete.value = false
    toast.show(t('account.settings.deleted'), { icon: 'mdi:account-remove-outline', duration: 6000 })
  } catch (error) {
    deleteProblem.value = error.status === 401 ? t('account.errors.wrongPassword') : explain(error)
  }
}
</script>
