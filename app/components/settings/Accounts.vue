<template>
  <div class="p-5 md:p-8">
    <div class="mx-auto max-w-2xl">
      <!-- The list -->
      <template v-if="!current">
        <SettingsSectionHeader icon="mdi:account-multiple-outline" :title="$t('settings.sections.accounts.label')" :description="$t('settings.accounts.description')" />
        <UiListMenu v-if="accounts.length" :label="$t('settings.accounts.yours')" preset="settings">
          <UiListMenuItem
            v-for="account in accounts"
            :key="account.id"
            clickable
            :hint="account.email"
            @click="selectedId = account.id"
          >
            <span class="flex items-center gap-2">
              <span class="size-2.5 shrink-0 rounded-full" :class="accountColorClasses(account.color).dot" aria-hidden="true" />
              {{ account.name }}
            </span>
            <template #suffix>
              <span class="mr-2 text-xs text-gray-500 dark:text-gray-400">{{ statusText(account.id) }}</span>
              <UiIcon name="mdi:chevron-right" class="size-4 text-gray-300 dark:text-gray-600" aria-hidden="true" />
            </template>
          </UiListMenuItem>
        </UiListMenu>
        <UiButton class="mt-5" variant="outline" color="gray" @click="emit('add-account')">
          <UiIcon name="mdi:account-plus-outline" class="size-4" />
          {{ $t('setup.open') }}
        </UiButton>
      </template>

      <!-- One account -->
      <template v-else>
        <button type="button" class="mb-4 flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200" @click="selectedId = null">
          <UiIcon name="mdi:chevron-left" class="size-4" aria-hidden="true" />
          {{ $t('settings.accounts.all') }}
        </button>
        <SettingsSectionHeader icon="mdi:account-outline" :title="current.name" :description="current.email" />

        <div class="space-y-4">
          <UiFormField :label="$t('setup.accountName')" :hint="$t('setup.accountNameHint')">
            <UiInput :model-value="current.name" @update:model-value="patch({ name: $event })" />
          </UiFormField>
          <fieldset>
            <legend class="mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">{{ $t('setup.colour') }}</legend>
            <div class="flex flex-wrap gap-2" role="radiogroup" :aria-label="$t('setup.colour')">
              <button
                v-for="color in ACCOUNT_COLORS"
                :key="color"
                type="button"
                role="radio"
                :aria-checked="current.color === color ? 'true' : 'false'"
                :aria-label="$t(`colors.${color}`)"
                class="flex size-8 items-center justify-center rounded-full ring-offset-2 ring-offset-white dark:ring-offset-gray-925"
                :class="[accountColorClasses(color).dot, current.color === color ? 'ring-2 ring-gray-900 dark:ring-gray-100' : '']"
                @click="patch({ color })"
              >
                <UiIcon v-if="current.color === color" name="mdi:check" class="size-4 text-white" aria-hidden="true" />
              </button>
            </div>
          </fieldset>
        </div>

        <!-- Identities -->
        <section class="mt-8" aria-labelledby="identities-heading">
          <h4 id="identities-heading" class="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">{{ $t('settings.accounts.identities') }}</h4>
          <p class="mb-3 text-sm text-gray-500 dark:text-gray-400">{{ $t('settings.accounts.identitiesHint') }}</p>
          <div class="space-y-4">
            <div v-for="(identity, index) in identities" :key="identity.id" class="space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
              <div class="grid gap-3 sm:grid-cols-2">
                <UiFormField :label="$t('settings.accounts.identityName')">
                  <UiInput :model-value="identity.name" autocomplete="off" @update:model-value="setIdentity(index, { name: $event })" />
                </UiFormField>
                <UiFormField :label="$t('settings.accounts.identityEmail')" :error="identityError(identity)">
                  <UiInput :model-value="identity.email" type="email" autocomplete="off" :disabled="index === 0" @update:model-value="setIdentity(index, { email: $event.trim().toLowerCase() })" />
                </UiFormField>
              </div>
              <UiFormField :label="$t('settings.accounts.signature')" :hint="$t('settings.accounts.signatureHint')">
                <UiInput :model-value="identity.signature" type="textarea" :rows="3" resize="vertical" @update:model-value="setIdentity(index, { signature: $event })" />
              </UiFormField>
              <div v-if="index > 0" class="flex justify-end">
                <UiButton variant="ghost" color="red" size="xs" @click="removeIdentity(index)">{{ $t('settings.accounts.removeIdentity') }}</UiButton>
              </div>
            </div>
          </div>
          <UiButton class="mt-3" variant="outline" color="gray" size="sm" @click="addIdentity">
            <UiIcon name="mdi:plus" class="size-4" />
            {{ $t('settings.accounts.addIdentity') }}
          </UiButton>
        </section>

        <!-- Sending -->
        <!-- JMAP and Exchange servers file sent mail themselves. -->
        <UiListMenu v-if="!singleEndpoint" :label="$t('settings.accounts.sending')" preset="settings" class="mt-8">
          <UiListMenuItem icon="mdi:send-check-outline" :hint="$t('settings.accounts.sentCopyHint')" :toggle="current.saveSentCopy !== false" @update:toggle="patch({ saveSentCopy: $event })">
            {{ $t('settings.accounts.sentCopy') }}
            <template #suffix><UiToggle :model-value="current.saveSentCopy !== false" readonly /></template>
          </UiListMenuItem>
        </UiListMenu>

        <!-- Servers -->
        <section class="mt-8" aria-labelledby="servers-heading">
          <h4 id="servers-heading" class="mb-3 text-sm font-semibold text-gray-900 dark:text-gray-100">{{ $t('settings.accounts.servers') }}</h4>
          <dl class="divide-y divide-gray-100 rounded-xl border border-gray-200 text-sm dark:divide-gray-800 dark:border-gray-700">
            <div v-if="singleEndpoint" class="px-4 py-3">
              <dt class="text-xs text-gray-500 dark:text-gray-400">{{ $t(`settings.accounts.${current.protocol}`) }}</dt>
              <dd class="mt-0.5 font-mono text-xs break-all text-gray-800 dark:text-gray-200">{{ current.incoming?.sessionUrl ?? current.incoming?.ewsUrl }} · {{ current.incoming?.username }}</dd>
              <dd v-if="current.incoming?.trustedCertificate" class="mt-1 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
                <UiIcon name="mdi:shield-key-outline" class="size-3.5" aria-hidden="true" />{{ $t('settings.accounts.pinned') }}
              </dd>
            </div>
            <div v-for="kind in singleEndpoint ? [] : ['incoming', 'outgoing']" :key="kind" class="px-4 py-3">
              <dt class="text-xs text-gray-500 dark:text-gray-400">{{ kind === 'incoming' && current.protocol === 'pop3' ? $t('setup.incomingPop3') : $t(`setup.${kind}`) }}</dt>
              <dd class="mt-0.5 font-mono text-xs text-gray-800 dark:text-gray-200">
                {{ current[kind]?.host }}:{{ current[kind]?.port }} · {{ current[kind]?.security === 'tls' ? $t('setup.tls') : $t('setup.starttls') }} · {{ current[kind]?.username }}
              </dd>
              <dd v-if="current[kind]?.trustedCertificate" class="mt-1 flex items-center gap-1 text-xs text-amber-700 dark:text-amber-300">
                <UiIcon name="mdi:shield-key-outline" class="size-3.5" aria-hidden="true" />{{ $t('settings.accounts.pinned') }}
              </dd>
            </div>
          </dl>
        </section>

        <!-- Password -->
        <section v-if="canTest && current.auth?.method === 'password'" class="mt-8" aria-labelledby="password-heading">
          <h4 id="password-heading" class="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">{{ $t('settings.accounts.password') }}</h4>
          <p class="mb-3 text-sm text-gray-500 dark:text-gray-400">{{ $t('settings.accounts.passwordHint') }}</p>
          <form class="flex flex-col gap-2 sm:flex-row sm:items-start" novalidate @submit.prevent="changePassword">
            <UiFormField class="flex-1" :label="$t('settings.accounts.newPassword')" :error="passwordError">
              <UiInput v-model="newPassword" type="password" autocomplete="new-password" />
            </UiFormField>
            <UiButton class="sm:mt-6" type="submit" :loading="testing" :disabled="!newPassword">{{ $t('settings.accounts.testAndSave') }}</UiButton>
          </form>
          <p v-if="passwordSaved" class="mt-2 flex items-center gap-1 text-sm text-success-700 dark:text-success-300" role="status">
            <UiIcon name="mdi:check" class="size-4" aria-hidden="true" />{{ $t('settings.accounts.passwordSaved') }}
          </p>
        </section>

        <!-- Signed in with a provider (Microsoft, Google) -->
        <section v-if="current.auth?.method === 'oauth2'" class="mt-8" aria-labelledby="signin-heading">
          <h4 id="signin-heading" class="mb-1 text-sm font-semibold text-gray-900 dark:text-gray-100">{{ $t('settings.accounts.signInHeading') }}</h4>
          <p class="mb-3 text-sm text-gray-500 dark:text-gray-400">{{ $t('settings.accounts.signedInWith', { provider: providerName(current) }) }}</p>
          <UiButton variant="outline" color="gray" size="sm" :loading="reSigning" :disabled="!canReSignIn" @click="signInAgain">
            <UiIcon name="mdi:open-in-new" class="size-4" />
            {{ $t('settings.accounts.signInAgain') }}
          </UiButton>
          <p v-if="reSignError" class="mt-2 text-sm text-red-600 dark:text-red-400" role="alert">{{ reSignError }}</p>
          <p v-else-if="reSigned" class="mt-2 flex items-center gap-1 text-sm text-success-700 dark:text-success-300" role="status">
            <UiIcon name="mdi:check" class="size-4" aria-hidden="true" />{{ $t('settings.accounts.signedInAgain') }}
          </p>
        </section>

        <!-- Remove -->
        <UiListMenu :label="$t('settings.accounts.danger')" preset="settings" danger class="mt-8">
          <UiListMenuItem icon="mdi:account-remove-outline" :hint="$t('settings.accounts.removeHint')" danger clickable @click="confirmRemove = true">
            {{ $t('settings.accounts.remove') }}
          </UiListMenuItem>
        </UiListMenu>

        <UiPrompt
          :show="confirmRemove"
          icon="mdi:account-remove-outline"
          confirm-color="red"
          :title="$t('settings.accounts.removeTitle', { name: current.name })"
          :confirm-label="$t('settings.accounts.remove')"
          :cancel-label="$t('settings.accounts.keep')"
          @close="confirmRemove = false"
          @confirm="remove"
        >
          <p>{{ $t('settings.accounts.removeBody') }}</p>
        </UiPrompt>
      </template>
    </div>
  </div>
</template>

<script setup>
/**
 * SettingsAccounts — each account's name, colour, identities and signatures,
 * where sent mail is filed, its servers, its password, and removing it.
 *
 * Changes save as they are made. A new password is tested on both servers
 * before it replaces the old one. Removing an account deletes everything this
 * device keeps for it; nothing on the server is touched.
 *
 * @emits {void} add-account
 */
import db from '~/db.js'
import { removeAccount } from '~/utils/accounts.js'
import { ACCOUNT_COLORS, accountColorClasses } from '~/utils/accountColors.js'
import { isValidAddress } from '~/mail/compose.js'
import { platformMail } from '~/mail/transports/index.js'

const props = defineProps({
  accounts: { type: Array, required: true },
  statuses: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['add-account'])
const { t } = useI18n()

const selectedId = ref(null)
const current = computed(() => props.accounts.find((a) => a.id === selectedId.value) ?? null)
/** One HTTPS address for reading and sending (JMAP, Exchange). */
const singleEndpoint = computed(() => ['jmap', 'ews'].includes(current.value?.protocol))
watch(current, (now, before) => {
  if (now?.id !== before?.id) {
    newPassword.value = ''
    passwordError.value = ''
    passwordSaved.value = false
    reSignError.value = ''
    reSigned.value = false
  }
})

const statusText = (id) => {
  const state = props.statuses[id]?.state
  return state ? t(`settings.accounts.status.${state}`) : ''
}

/**
 * Save fields of the open account. Name, colour and identities do not restart
 * its connection. Values must be plain data: IndexedDB cannot store Vue proxies.
 */
const patch = (fields) =>
  db.accounts.update(selectedId.value, fields).catch((error) => console.error('[settings] saving the account', error))

// ── Identities ──
const identities = computed(() =>
  current.value?.identities?.length
    ? current.value.identities
    : [{ id: 'main', name: current.value?.name ?? '', email: current.value?.email ?? '', signature: '' }],
)
const plainIdentities = () =>
  identities.value.map((i) => ({ id: i.id, name: i.name ?? '', email: i.email ?? '', signature: i.signature ?? '' }))
let identityTimer = null
/** Edits typed but not saved yet (plain objects, deliberately not reactive). */
let pending = null
function setIdentity(index, fields) {
  const list = pending ?? plainIdentities()
  list[index] = { ...list[index], ...fields }
  pending = list
  clearTimeout(identityTimer)
  identityTimer = setTimeout(() => {
    patch({ identities: pending })
    pending = null
  }, 400)
}
function addIdentity() {
  patch({ identities: [...plainIdentities(), { id: crypto.randomUUID(), name: identities.value[0]?.name ?? '', email: '', signature: '' }] })
}
function removeIdentity(index) {
  patch({ identities: plainIdentities().filter((_, i) => i !== index) })
}
const identityError = (identity) => (identity.email && !isValidAddress(identity.email) ? t('settings.accounts.badEmail') : '')

// ── Password ──
const bridge = platformMail()
const canTest = !!bridge?.test
const newPassword = ref('')
const passwordError = ref('')
const passwordSaved = ref(false)
const testing = ref(false)

async function changePassword() {
  const account = current.value
  passwordError.value = ''
  passwordSaved.value = false
  testing.value = true
  try {
    const config = {
      protocol: account.protocol,
      incoming: { ...toRaw(account.incoming) },
      outgoing: account.outgoing ? { ...toRaw(account.outgoing) } : null,
      auth: { method: 'password', password: newPassword.value },
    }
    const response = await bridge.test(config)
    const result = response.ok ? response.value : null
    if (!result?.incoming.ok || !result?.outgoing.ok) {
      const code = result ? (result.incoming.error ?? result.outgoing.error)?.code : response.error?.code
      passwordError.value = code === 'AUTH_FAILED' ? t('setup.errors.auth') : t(`errors.${code}`) === `errors.${code}` ? t('errors.generic') : t(`errors.${code}`)
      return
    }
    // A new updatedAt restarts the account's connection with the new password.
    await db.accounts.update(account.id, { auth: { method: 'password', password: newPassword.value }, updatedAt: Date.now() })
    newPassword.value = ''
    passwordSaved.value = true
  } finally {
    testing.value = false
  }
}

// ── Signing in again (OAuth) ──
const reSigning = ref(false)
const reSignError = ref('')
const reSigned = ref(false)
const canReSignIn = computed(() => !!bridge?.oauthSignIn)
/** Provider id → name, from the platform ("Google", "Microsoft"). */
const oauthNames = ref({ google: 'Google', microsoft: 'Microsoft' })
bridge
  ?.oauthProviders?.()
  .then((r) => {
    if (r?.ok) oauthNames.value = { ...oauthNames.value, ...Object.fromEntries(r.value.map((p) => [p.id, p.name])) }
  })
  .catch(() => {})
const providerName = (account) => oauthNames.value[account.auth?.provider] ?? account.auth?.provider ?? ''

async function signInAgain() {
  const account = current.value
  reSignError.value = ''
  reSigned.value = false
  reSigning.value = true
  try {
    const response = await bridge.oauthSignIn({ provider: account.auth.provider, email: account.email })
    if (!response.ok) {
      const code = response.error?.code
      reSignError.value = code === 'CANCELLED' ? t('setup.errors.oauthCancelled') : t(`errors.${code}`) === `errors.${code}` ? t('errors.generic') : t(`errors.${code}`)
      return
    }
    const { auth, email } = response.value
    if (email && email !== account.email.toLowerCase()) {
      reSignError.value = t('setup.errors.oauthOtherAccount', { email, address: account.email })
      return
    }
    // A new updatedAt restarts the account's connection with the new sign-in.
    await db.accounts.update(account.id, { auth: { ...auth }, updatedAt: Date.now() })
    reSigned.value = true
  } finally {
    reSigning.value = false
  }
}

// ── Removing ──
const confirmRemove = ref(false)
async function remove() {
  const id = selectedId.value
  confirmRemove.value = false
  selectedId.value = null
  await removeAccount(db, id)
}
</script>
