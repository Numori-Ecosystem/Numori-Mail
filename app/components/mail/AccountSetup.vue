<template>
  <UiModal :show="show" max-width="lg" labelledby="setup-title" @close="close">
    <div class="flex items-center justify-between border-b border-gray-200 px-5 py-4 dark:border-gray-800">
      <h2 id="setup-title" class="text-base font-semibold text-gray-900 dark:text-gray-100">{{ title }}</h2>
      <UiButton variant="ghost" color="gray" icon-only :aria-label="$t('setup.close')" @click="close">
        <UiIcon name="mdi:close" class="size-5" />
      </UiButton>
    </div>

    <div class="max-h-[75dvh] overflow-y-auto px-5 py-5" aria-live="polite">
      <!-- Not on this platform yet -->
      <UiAlert v-if="!setup.available" color="blue" icon="mdi:information-outline">
        {{ $t('setup.unavailable') }}
      </UiAlert>

      <!-- 1. Address -->
      <form v-else-if="s.step === 'email'" class="space-y-4" novalidate @submit.prevent="setup.lookUp()">
        <p class="text-sm text-gray-600 dark:text-gray-400">{{ $t('setup.intro') }}</p>
        <UiFormField :label="$t('setup.yourName')" :hint="$t('setup.yourNameHint')">
          <UiInput v-model="s.name" autocomplete="name" />
        </UiFormField>
        <UiFormField :label="$t('setup.email')" :error="emailError">
          <UiInput ref="emailInput" v-model="s.email" type="email" autocomplete="email" inputmode="email" required />
        </UiFormField>
        <div class="flex items-center justify-between gap-3 pt-2">
          <p class="text-xs text-gray-500 dark:text-gray-400">{{ $t('setup.privacy') }}</p>
          <UiButton type="submit" :disabled="!s.email">{{ $t('setup.continue') }}</UiButton>
        </div>
      </form>

      <!-- Signing in on the provider's page -->
      <div v-else-if="s.step === 'oauth'" class="flex flex-col items-center gap-3 py-10 text-center" role="status">
        <UiSpinner size="lg" />
        <p class="text-sm text-gray-700 dark:text-gray-200">{{ $t('setup.oauthWaiting', { provider: oauthName }) }}</p>
        <p class="max-w-sm text-xs text-gray-500 dark:text-gray-400">{{ $t('setup.oauthWaitingHint') }}</p>
        <UiButton variant="ghost" color="gray" size="sm" @click="setup.cancelProviderSignIn()">{{ $t('setup.cancel') }}</UiButton>
      </div>

      <!-- Looking up / signing in -->
      <div v-else-if="s.step === 'discovering' || s.step === 'testing'" class="flex flex-col items-center gap-3 py-10 text-center" role="status">
        <UiSpinner size="lg" />
        <p class="text-sm text-gray-600 dark:text-gray-300">
          {{ s.step === 'discovering' ? $t('setup.lookingUp', { domain: setup.parts.value?.domain }) : $t('setup.signingIn') }}
        </p>
      </div>

      <!-- 2. Password -->
      <form v-else-if="s.step === 'password'" class="space-y-4" novalidate @submit.prevent="setup.signIn()">
        <div class="flex items-start gap-3 rounded-xl border border-gray-200 px-4 py-3 dark:border-gray-700">
          <UiIcon :name="s.provider ? 'mdi:check-decagram-outline' : 'mdi:server-network'" class="mt-0.5 size-5 shrink-0 text-primary-500" aria-hidden="true" />
          <div class="min-w-0 flex-1 text-sm">
            <p class="font-medium text-gray-900 dark:text-gray-100">{{ s.email }}</p>
            <p class="text-gray-500 dark:text-gray-400">{{ foundText }}</p>
            <p v-if="setup.isJmap.value" class="mt-1 truncate font-mono text-xs text-gray-500 dark:text-gray-400">JMAP · {{ s.incoming.sessionUrl }}</p>
            <p v-else-if="setup.isEws.value" class="mt-1 truncate font-mono text-xs text-gray-500 dark:text-gray-400">Exchange · {{ s.incoming.ewsUrl || $t('setup.ewsAutomatic') }}</p>
            <p v-else-if="s.incoming.host" class="mt-1 truncate font-mono text-xs text-gray-500 dark:text-gray-400">
              {{ s.incoming.host }}:{{ s.incoming.port }} · {{ s.outgoing.host }}:{{ s.outgoing.port }}
            </p>
          </div>
          <UiButton variant="ghost" color="gray" size="xs" @click="setup.editSettings()">{{ $t('setup.edit') }}</UiButton>
        </div>
        <!-- The domain offers JMAP as well as IMAP (or POP3): let the user pick. -->
        <UiFormField v-if="choiceOptions.length > 1" :label="$t('setup.connectWith')" :hint="choiceHint">
          <UiSegmented :model-value="s.protocol" block size="sm" :options="choiceOptions" @update:model-value="setup.setProtocol($event)" />
        </UiFormField>
        <UiAlert v-if="s.protocol === 'pop3'" color="blue" icon="mdi:information-outline">{{ $t('setup.pop3Note') }}</UiAlert>

        <!-- The provider's own sign-in (Microsoft, Google) -->
        <div v-if="setup.oauthId.value" class="space-y-3 rounded-xl border border-gray-200 px-4 py-3 text-sm dark:border-gray-700">
          <p class="text-gray-700 dark:text-gray-300">{{ $t('setup.oauthIntro', { provider: oauthName }) }}</p>
          <UiButton v-if="setup.oauthStatus.value === 'ready'" block @click="setup.signInWithProvider()">
            <UiIcon name="mdi:open-in-new" class="size-4" />
            {{ $t('setup.oauthSignIn', { provider: oauthName }) }}
          </UiButton>
          <p v-else class="text-gray-500 dark:text-gray-400">{{ $t(`setup.oauthStatus.${setup.oauthStatus.value}`, { provider: oauthName }) }}</p>
          <p v-if="oauthError" class="text-red-600 dark:text-red-400" role="alert">{{ oauthError }}</p>
        </div>
        <p v-if="setup.oauthId.value && s.provider?.auth !== 'oauth'" class="text-center text-xs text-gray-500 dark:text-gray-400">{{ $t('setup.oauthOr') }}</p>

        <!-- What this provider needs -->
        <UiAlert v-if="s.provider?.auth === 'unsupported'" color="amber" icon="mdi:block-helper">
          {{ $t('setup.unsupported', { provider: s.provider.name }) }}
        </UiAlert>
        <template v-else-if="s.provider?.auth !== 'oauth'">
          <div v-if="s.provider?.auth === 'appPassword'" class="rounded-xl bg-gray-50 px-4 py-3 text-sm text-gray-700 dark:bg-gray-800/60 dark:text-gray-300">
            <p class="font-medium text-gray-900 dark:text-gray-100">{{ $t('setup.appPassword.title', { provider: s.provider.name }) }}</p>
            <ol class="mt-2 list-decimal space-y-1 pl-5">
              <li>{{ $t('setup.appPassword.step1', { provider: s.provider.name }) }}</li>
              <li>{{ $t('setup.appPassword.step2') }}</li>
              <li>{{ $t('setup.appPassword.step3') }}</li>
            </ol>
            <UiButton v-if="s.provider.guide" class="mt-3" size="xs" variant="outline" color="gray" @click="openExternal(s.provider.guide)">
              <UiIcon name="mdi:open-in-new" class="size-4" />
              {{ $t('setup.appPassword.open', { provider: s.provider.name }) }}
            </UiButton>
          </div>
          <UiAlert v-if="s.provider?.auth === 'bridge'" color="blue" icon="mdi:bridge">
            {{ $t('setup.bridge', { provider: s.provider.name }) }}
          </UiAlert>
          <UiAlert v-if="s.provider?.enableImap" color="blue" icon="mdi:information-outline">
            {{ $t('setup.enableImap', { provider: s.provider.name }) }}
          </UiAlert>

          <UiFormField :label="passwordLabel" :error="passwordError">
            <UiInput ref="passwordInput" v-model="s.password" type="password" autocomplete="current-password" />
          </UiFormField>
        </template>

        <div class="flex items-center justify-between gap-3 pt-2">
          <UiButton variant="ghost" color="gray" @click="setup.back()">{{ $t('setup.back') }}</UiButton>
          <UiButton v-if="setup.canUsePassword.value" type="submit" :disabled="!s.password">{{ $t('setup.signIn') }}</UiButton>
        </div>
      </form>

      <!-- Manual settings -->
      <form v-else-if="s.step === 'manual'" class="space-y-5" novalidate @submit.prevent="setup.signIn()">
        <p class="text-sm text-gray-600 dark:text-gray-400">{{ s.discovery?.incoming ? $t('setup.manualIntro') : $t('setup.notFound', { domain: setup.parts.value?.domain }) }}</p>
        <UiFormField :label="$t('setup.protocol')">
          <UiSegmented
            :model-value="s.protocol"
            block
            size="sm"
            :options="protocolOptions"
            @update:model-value="setup.setProtocol($event)"
          />
        </UiFormField>
        <!-- Exchange: the EWS address, or found from the email address -->
        <fieldset v-if="setup.isEws.value" class="space-y-3">
          <legend class="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">{{ $t('setup.ewsServer') }}</legend>
          <UiFormField :label="$t('setup.ewsUrl')" :hint="$t('setup.ewsUrlHint')" :error="ewsUrlError">
            <UiInput v-model="s.incoming.ewsUrl" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://mail.example.com/EWS/Exchange.asmx" />
          </UiFormField>
          <UiFormField :label="$t('setup.username')" :hint="$t('setup.ewsUsernameHint')">
            <UiInput v-model="s.incoming.username" autocomplete="off" autocapitalize="off" spellcheck="false" />
          </UiFormField>
          <p v-if="httpTestError" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ httpTestError }}</p>
          <p v-else-if="s.test.incoming?.ok && s.test.outgoing?.ok" class="flex items-center gap-1 text-sm text-success-700 dark:text-success-300">
            <UiIcon name="mdi:check" class="size-4" aria-hidden="true" />{{ $t('setup.serverOk') }}
          </p>
        </fieldset>
        <UiAlert v-if="setup.isEws.value" color="blue" icon="mdi:information-outline">{{ $t('setup.ewsNote') }}</UiAlert>
        <UiAlert v-if="s.protocol === 'pop3'" color="blue" icon="mdi:information-outline">{{ $t('setup.pop3Note') }}</UiAlert>
        <!-- JMAP: one address for reading and sending -->
        <fieldset v-if="setup.isJmap.value" class="space-y-3">
          <legend class="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">{{ $t('setup.jmapServer') }}</legend>
          <UiFormField :label="$t('setup.sessionUrl')" :hint="$t('setup.sessionUrlHint')" :error="sessionUrlError">
            <UiInput v-model="s.incoming.sessionUrl" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://mail.example.com/.well-known/jmap" />
          </UiFormField>
          <UiFormField :label="$t('setup.username')">
            <UiInput v-model="s.incoming.username" autocomplete="off" autocapitalize="off" spellcheck="false" />
          </UiFormField>
          <p v-if="httpTestError" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ httpTestError }}</p>
          <p v-else-if="s.test.incoming?.ok && s.test.outgoing?.ok" class="flex items-center gap-1 text-sm text-success-700 dark:text-success-300">
            <UiIcon name="mdi:check" class="size-4" aria-hidden="true" />{{ $t('setup.serverOk') }}
          </p>
        </fieldset>
        <fieldset v-for="kind in setup.isHttp.value ? [] : ['incoming', 'outgoing']" :key="kind" class="space-y-3">
          <legend class="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
            {{ kind === 'incoming' && s.protocol === 'pop3' ? $t('setup.incomingPop3') : $t(`setup.${kind}`) }}
          </legend>
          <div class="grid grid-cols-[1fr_6rem] gap-3">
            <UiFormField :label="$t('setup.server')">
              <UiInput v-model="s[kind].host" autocomplete="off" autocapitalize="off" spellcheck="false" :placeholder="kind === 'incoming' ? 'imap.example.com' : 'smtp.example.com'" />
            </UiFormField>
            <UiFormField :label="$t('setup.port')">
              <UiInput v-model.number="s[kind].port" inputmode="numeric" pattern="[0-9]*" :maxlength="5" autocomplete="off" />
            </UiFormField>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <UiFormField :label="$t('setup.security')">
              <UiSegmented
                :model-value="s[kind].security"
                block
                size="sm"
                :options="[
                  { value: 'tls', label: $t('setup.tls') },
                  { value: 'starttls', label: $t('setup.starttls') },
                ]"
                @update:model-value="setup.setSecurity(kind, $event)"
              />
            </UiFormField>
            <UiFormField :label="$t('setup.username')">
              <UiInput v-model="s[kind].username" autocomplete="off" autocapitalize="off" spellcheck="false" />
            </UiFormField>
          </div>
          <p v-if="s.test[kind]?.error" class="text-sm text-red-600 dark:text-red-400" role="alert">
            {{ testError(kind) }}
          </p>
          <p v-else-if="s.test[kind]?.ok" class="flex items-center gap-1 text-sm text-success-700 dark:text-success-300">
            <UiIcon name="mdi:check" class="size-4" aria-hidden="true" />{{ $t('setup.serverOk') }}
          </p>
        </fieldset>
        <UiFormField :label="passwordLabel" :error="passwordError">
          <UiInput v-model="s.password" type="password" autocomplete="current-password" />
        </UiFormField>
        <p class="text-xs text-gray-500 dark:text-gray-400">{{ $t('setup.encryptedOnly') }}</p>
        <div class="flex items-center justify-between gap-3 pt-1">
          <UiButton variant="ghost" color="gray" @click="setup.back()">{{ $t('setup.back') }}</UiButton>
          <UiButton type="submit" :disabled="!s.password || !setup.complete.value">{{ $t('setup.signIn') }}</UiButton>
        </div>
      </form>

      <!-- Certificate -->
      <div v-else-if="s.step === 'certificate'" class="space-y-4">
        <UiAlert color="amber" icon="mdi:shield-alert-outline">{{ $t('setup.certificate.intro') }}</UiAlert>
        <section v-for="cert in s.certificates" :key="cert.fingerprint" class="space-y-2 rounded-xl border border-gray-200 px-4 py-3 text-sm dark:border-gray-700">
          <p class="font-medium text-gray-900 dark:text-gray-100">{{ $t(`setup.certificate.problem.${cert.problemKind}`) }}</p>
          <dl class="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1 text-gray-600 dark:text-gray-300">
            <dt class="text-gray-500">{{ $t('setup.certificate.servers') }}</dt>
            <dd class="break-all">{{ cert.hosts.join(', ') }}</dd>
            <dt class="text-gray-500">{{ $t('setup.certificate.issuedTo') }}</dt>
            <dd class="break-all">{{ cert.subject || '—' }}</dd>
            <dt class="text-gray-500">{{ $t('setup.certificate.issuedBy') }}</dt>
            <dd class="break-all">{{ cert.issuer || '—' }}</dd>
            <dt class="text-gray-500">{{ $t('setup.certificate.validUntil') }}</dt>
            <dd>{{ formatCertDate(cert.validTo) }}</dd>
            <dt class="text-gray-500">{{ $t('setup.certificate.fingerprint') }}</dt>
            <dd class="font-mono text-xs leading-relaxed break-all">{{ cert.fingerprint }}</dd>
          </dl>
        </section>
        <p class="text-sm text-gray-600 dark:text-gray-400">{{ $t('setup.certificate.advice') }}</p>
        <div class="flex items-center justify-between gap-3 pt-1">
          <UiButton variant="ghost" color="gray" @click="setup.back()">{{ $t('setup.back') }}</UiButton>
          <UiButton color="amber" @click="setup.trustCertificates()">{{ $t('setup.certificate.trust') }}</UiButton>
        </div>
      </div>

      <!-- Done -->
      <form v-else-if="s.step === 'done'" class="space-y-4" @submit.prevent="finish">
        <div class="flex items-center gap-3 rounded-xl bg-success-50 px-4 py-3 text-sm text-success-800 dark:bg-success-500/10 dark:text-success-200">
          <UiIcon name="mdi:check-circle" class="size-5 shrink-0" aria-hidden="true" />
          {{ $t('setup.connected', { email: s.email }) }}
        </div>
        <UiFormField :label="$t('setup.accountName')" :hint="$t('setup.accountNameHint')">
          <UiInput v-model="s.accountName" />
        </UiFormField>
        <fieldset>
          <legend class="mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">{{ $t('setup.colour') }}</legend>
          <div class="flex flex-wrap gap-2" role="radiogroup" :aria-label="$t('setup.colour')">
            <button
              v-for="color in ACCOUNT_COLORS"
              :key="color"
              type="button"
              role="radio"
              :aria-checked="s.color === color ? 'true' : 'false'"
              :aria-label="$t(`colors.${color}`)"
              class="flex size-8 items-center justify-center rounded-full ring-offset-2 ring-offset-white dark:ring-offset-gray-900"
              :class="[accountColorClasses(color).dot, s.color === color ? 'ring-2 ring-gray-900 dark:ring-gray-100' : '']"
              @click="s.color = color"
            >
              <UiIcon v-if="s.color === color" name="mdi:check" class="size-4 text-white" aria-hidden="true" />
            </button>
          </div>
        </fieldset>
        <div class="flex justify-end pt-1">
          <UiButton type="submit" :loading="saving">{{ $t('setup.add') }}</UiButton>
        </div>
      </form>

      <UiAlert v-if="generalError" color="red" icon="mdi:alert-circle-outline" class="mt-4" role="alert">{{ generalError }}</UiAlert>
    </div>
  </UiModal>
</template>

<script setup>
/**
 * MailAccountSetup — the "Add account" dialog. The steps and checks live in
 * useAccountSetup(); this shows them.
 *
 * @emits {object} added — The saved account.
 * @emits {void} close
 */
import { ACCOUNT_COLORS, accountColorClasses } from '~/utils/accountColors.js'
import { isExchangeOnline, jmapEndpoint } from '~/composables/useAccountSetup.js'

const props = defineProps({
  show: { type: Boolean, default: false },
})
const emit = defineEmits(['added', 'close'])
const { t, locale } = useI18n()
const setup = useAccountSetup()
const s = setup.state
const saving = ref(false)
const emailInput = ref(null)
const passwordInput = ref(null)

watch(
  () => props.show,
  (open) => {
    if (open) setup.reset()
  },
)
watch(
  () => s.step,
  (step) => {
    if (step === 'done') setup.suggestColor()
  },
)

const title = computed(() =>
  s.step === 'certificate' ? t('setup.certificate.title') : s.step === 'done' ? t('setup.doneTitle') : t('setup.title'),
)

const foundText = computed(() => {
  const source = s.discovery?.source
  if (source === 'provider' || source === 'mx') return t('setup.found.provider', { provider: s.provider?.name })
  if (source) return t(`setup.found.${source}`, { domain: setup.parts.value?.domain })
  return ''
})

const passwordLabel = computed(() =>
  s.provider?.auth === 'appPassword'
    ? t('setup.appPasswordLabel')
    : s.provider?.auth === 'bridge'
      ? t('setup.bridgePasswordLabel')
      : t('setup.password'),
)

const ERRORS = new Set(['invalidEmail', 'alreadyAdded'])
const emailError = computed(() => (ERRORS.has(s.error) ? t(`setup.errors.${s.error}`) : ''))

/** The provider's own name for its sign-in ("Microsoft", "Google"). */
const OAUTH_NAMES = { google: 'Google', microsoft: 'Microsoft' }
const oauthName = computed(() => OAUTH_NAMES[setup.oauthId.value] ?? s.provider?.name ?? '')

/** What went wrong with the provider's sign-in, said in its box. */
const oauthError = computed(() => {
  if (s.error === 'oauthCancelled') return t('setup.errors.oauthCancelled')
  if (s.error === 'oauthOtherAccount') return t('setup.errors.oauthOtherAccount', { email: s.oauthEmail, address: s.email })
  if (s.oauth && ['incoming', 'outgoing'].some((k) => s.test[k]?.error?.code === 'AUTH_FAILED'))
    return t('setup.errors.oauthRefused', { provider: oauthName.value })
  return ''
})

/** A wrong password, said next to the password field. */
const passwordError = computed(() => {
  if (s.oauth) return ''
  const failed = ['incoming', 'outgoing'].filter((k) => s.test[k]?.error?.code === 'AUTH_FAILED')
  if (!failed.length) return ''
  return s.provider?.auth === 'appPassword'
    ? t('setup.errors.authAppPassword', { provider: s.provider.name })
    : t('setup.errors.auth')
})

/** Anything else that went wrong, below the step. */
const generalError = computed(() => {
  // Sign-in problems with the provider are said in its box.
  if (!s.error || ERRORS.has(s.error) || s.error.startsWith('oauth')) return ''
  if (s.error === 'noPassword') return t('setup.errors.noPassword')
  if (s.error === 'incomplete') return t('setup.errors.incomplete')
  if (s.error === 'ewsNotFound') return t('setup.errors.ewsNotFound')
  const key = `errors.${s.error}`
  return t(key) === key ? t('errors.generic') : t(key)
})

/** Every protocol this platform can use, for the manual settings. */
const protocolOptions = [
  { value: 'imap', label: 'IMAP' },
  { value: 'pop3', label: 'POP3' },
  { value: 'jmap', label: 'JMAP' },
  { value: 'ews', label: 'Exchange' },
].filter((option) => setup.protocols.includes(option.value))

/** Protocols the domain offers, to choose between on the password step. */
const choiceOptions = computed(() => {
  const d = s.discovery
  return [
    ...(d?.jmap ? [{ value: 'jmap', label: 'JMAP' }] : []),
    ...(d?.exchange ? [{ value: 'ews', label: 'Exchange' }] : []),
    ...(d?.incoming ? [{ value: d.protocol ?? 'imap', label: (d.protocol ?? 'imap').toUpperCase() }] : []),
  ]
})
const choiceHint = computed(() =>
  setup.isJmap.value ? t('setup.jmapHint') : setup.isEws.value ? t('setup.ewsHint') : '',
)

const ewsUrlError = computed(() => {
  const url = s.incoming.ewsUrl?.trim()
  if (!url) return ''
  if (!jmapEndpoint(url)) return t('setup.errors.sessionUrl')
  return isExchangeOnline(url) ? t('setup.errors.ews365') : ''
})

const sessionUrlError = computed(() =>
  s.incoming.sessionUrl?.trim() && !jmapEndpoint(s.incoming.sessionUrl) ? t('setup.errors.sessionUrl') : '',
)

/** A JMAP or Exchange failure: signing in first; if that worked, sending. */
const httpTestError = computed(() => {
  if (s.test.incoming?.error?.code === 'UNSUPPORTED') {
    if (!setup.isEws.value) return t('setup.errors.noJmap')
    return isExchangeOnline(s.incoming.ewsUrl) ? t('setup.errors.ews365') : t('setup.errors.noEws')
  }
  if (s.test.incoming?.error) return testError('incoming')
  if (s.test.outgoing?.error?.code === 'UNSUPPORTED') return t('setup.errors.jmapNoSending')
  return s.test.outgoing?.error ? testError('outgoing') : ''
})

function testError(kind) {
  const error = s.test[kind]?.error
  if (!error) return ''
  const endpoint = setup.isHttp.value
    ? jmapEndpoint(setup.isEws.value ? s.incoming.ewsUrl : s.incoming.sessionUrl)
    : s[kind]
  const server = `${endpoint?.host}:${endpoint?.port}`
  switch (error.code) {
    case 'AUTH_FAILED':
      return t('setup.errors.serverAuth')
    case 'CONNECT_FAILED':
      return t('setup.errors.unreachable', { server })
    case 'TIMEOUT':
      return t('setup.errors.timeout', { server })
    case 'TLS_ERROR':
      return t('setup.errors.tls', { server })
    default: {
      const key = `errors.${error.code}`
      return t(key) === key ? t('errors.generic') : t(key)
    }
  }
}

const formatCertDate = (value) => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(locale.value, { dateStyle: 'long' }).format(date)
}

function openExternal(url) {
  window.open(url, '_blank', 'noopener,noreferrer')
}

async function finish() {
  saving.value = true
  try {
    const account = await setup.save()
    emit('added', account)
  } finally {
    saving.value = false
  }
}

function close() {
  emit('close')
}
</script>
