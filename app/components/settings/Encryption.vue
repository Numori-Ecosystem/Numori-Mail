<template>
  <div class="p-5 md:p-8">
    <div class="mx-auto max-w-2xl">
      <SettingsSectionHeader icon="mdi:lock-outline" :title="$t('settings.sections.encryption.label')" :description="$t('settings.encryption.description')" />

      <!-- Your keys -->
      <UiListMenu :label="$t('settings.encryption.yourKeys')" preset="settings" data-testid="pgp-own-keys">
        <UiListMenuItem
          v-for="row in ownKeys"
          :key="row.id"
          icon="mdi:key-outline"
          clickable
          :hint="keyHint(row)"
          @click="details = row"
        >
          {{ userIdLabel(row.userIds[0]) ?? row.emails[0] }}
          <template v-if="unlocked.has(row.fingerprint)" #suffix>
            <UiBadge color="amber" icon="mdi:lock-open-variant-outline">{{ $t('settings.encryption.unlocked') }}</UiBadge>
          </template>
        </UiListMenuItem>
        <UiListMenuItem v-if="!ownKeys.length" icon="mdi:key-outline" :hint="$t('settings.encryption.noKeysHint')">
          {{ $t('settings.encryption.noKeys') }}
        </UiListMenuItem>
      </UiListMenu>
      <div class="mt-3 flex flex-wrap gap-2 px-1">
        <UiButton size="sm" :disabled="!identities.length" @click="creating = true">
          <UiIcon name="mdi:key-plus" class="size-4" />
          {{ $t('settings.encryption.create') }}
        </UiButton>
        <UiButton size="sm" variant="outline" color="gray" @click="importing = true">
          <UiIcon name="mdi:file-key-outline" class="size-4" />
          {{ $t('settings.encryption.import') }}
        </UiButton>
        <UiButton v-if="anyUnlocked" size="sm" variant="ghost" color="gray" @click="pgp.lockAll()">
          <UiIcon name="mdi:lock-outline" class="size-4" />
          {{ $t('settings.encryption.lockAll') }}
        </UiButton>
      </div>
      <p v-if="withoutKey.length && ownKeys.length" class="mt-2 px-1 text-xs text-gray-500 dark:text-gray-400">
        {{ $t('settings.encryption.withoutKey', { list: withoutKey.join(', ') }, withoutKey.length) }}
      </p>

      <!-- Options -->
      <UiListMenu :label="$t('settings.encryption.options')" preset="settings" class="mt-6">
        <UiListMenuItem icon="mdi:lock-outline" :hint="$t('settings.encryption.encryptWhenPossibleHint')" :toggle="pgp.encryptWhenPossible.value" @update:toggle="pgp.encryptWhenPossible.value = $event">
          {{ $t('settings.encryption.encryptWhenPossible') }}
          <template #suffix><UiToggle :model-value="pgp.encryptWhenPossible.value" readonly /></template>
        </UiListMenuItem>
        <UiListMenuItem icon="mdi:check-decagram-outline" :hint="$t('settings.encryption.signByDefaultHint')" :toggle="pgp.signByDefault.value" @update:toggle="pgp.signByDefault.value = $event">
          {{ $t('settings.encryption.signByDefault') }}
          <template #suffix><UiToggle :model-value="pgp.signByDefault.value" readonly /></template>
        </UiListMenuItem>
        <UiListMenuItem icon="mdi:key-arrow-right" :hint="$t('settings.encryption.autocryptHint')" :toggle="pgp.autocrypt.value" @update:toggle="pgp.autocrypt.value = $event">
          {{ $t('settings.encryption.autocrypt') }}
          <template #suffix><UiToggle :model-value="pgp.autocrypt.value" readonly /></template>
        </UiListMenuItem>
        <UiListMenuItem icon="mdi:cloud-search-outline" :hint="$t('settings.encryption.keyserverHint')" :toggle="pgp.keyserver.value" @update:toggle="pgp.keyserver.value = $event">
          {{ $t('settings.encryption.keyserver') }}
          <template #suffix><UiToggle :model-value="pgp.keyserver.value" readonly /></template>
        </UiListMenuItem>
        <UiListMenuItem icon="mdi:swap-horizontal" :hint="$t('settings.encryption.preferredHint')" :select-ref="preferredRef">
          {{ $t('settings.encryption.preferred') }}
          <template #suffix>
            <UiSelect
              ref="preferredRef"
              v-model="pgp.preferred.value"
              :options="preferredOptions"
              size="sm"
              :block="false"
              :aria-label="$t('settings.encryption.preferred')"
            />
          </template>
        </UiListMenuItem>
      </UiListMenu>

      <!-- Other people's keys -->
      <UiListMenu :label="$t('settings.encryption.otherKeys')" preset="settings" class="mt-6" data-testid="pgp-other-keys">
        <UiListMenuItem
          v-for="row in otherKeys"
          :key="row.id"
          icon="mdi:account-key-outline"
          clickable
          :hint="keyHint(row)"
          @click="details = row"
        >
          {{ row.emails.join(', ') || userIdLabel(row.userIds[0]) }}
          <template #suffix>
            <UiBadge color="gray">{{ $t(`settings.encryption.source.${row.source}`) }}</UiBadge>
          </template>
        </UiListMenuItem>
        <UiListMenuItem v-if="!otherKeys.length" icon="mdi:account-key-outline" :hint="$t('settings.encryption.noOtherKeysHint')">
          {{ $t('settings.encryption.noOtherKeys') }}
        </UiListMenuItem>
      </UiListMenu>

      <SettingsSmime class="mt-8" />

      <p class="mt-5 px-1 text-xs text-gray-500 dark:text-gray-400">{{ $t('settings.encryption.private') }}</p>
    </div>

    <SettingsKeyCreate :show="creating" :identities="identities" :suggested="withoutKey[0] ?? null" @close="creating = false" @created="onCreated" />
    <SettingsKeyImport :show="importing" @close="importing = false" @imported="onImported" />
    <SettingsKeyDetails :row="details" @close="details = null" />
  </div>
</template>

<script setup>
/**
 * SettingsEncryption — OpenPGP: your keys (make, import, back up, remove),
 * other people's keys (imported, looked up, or learnt from Autocrypt), and
 * when to sign and encrypt; then S/MIME certificates (SettingsSmime). Keys and these settings belong to this device;
 * they are not synced.
 */
import { formatFingerprint, userIdLabel } from '~/utils/pgp.js'

const props = defineProps({
  accounts: { type: Array, required: true },
})
const { t, locale } = useI18n()
const toast = useToast()
const pgp = useEncryption()
const revision = pgp.revision

const { value: rows } = useLiveQuery(() => pgp.keyring.list(), [])
const ownKeys = computed(() => rows.value.filter((r) => r.type === 'pgp-secret').sort((a, b) => b.created - a.created))
const otherKeys = computed(() =>
  rows.value.filter((r) => r.type === 'pgp-public').sort((a, b) => (a.emails[0] ?? '').localeCompare(b.emails[0] ?? '')),
)
/** Fingerprints of unlocked keys; follows the keyring's revision, as the keyring itself is not reactive. */
const unlocked = computed(() => {
  void revision.value
  return new Set([...pgp.keyring.unlockedFingerprints(), ...pgp.certs.unlockedFingerprints()])
})
const anyUnlocked = computed(() => unlocked.value.size > 0)

/** Every address you send from, with a name for the key's user ID. */
const identities = computed(() => {
  const seen = new Map()
  for (const account of props.accounts) {
    const list = account.identities?.length ? account.identities : [{ email: account.email, name: account.name }]
    for (const i of list) {
      const email = String(i.email ?? '').toLowerCase()
      if (email && !seen.has(email)) seen.set(email, { email, name: i.name ?? '' })
    }
  }
  return [...seen.values()]
})
const withoutKey = computed(() => {
  const covered = new Set(ownKeys.value.flatMap((r) => r.emails))
  return identities.value.map((i) => i.email).filter((e) => !covered.has(e))
})

const preferredRef = ref(null)
const preferredOptions = computed(() => [
  { value: 'pgp', label: t('security.technology.pgp') },
  { value: 'smime', label: t('security.technology.smime') },
])

const creating = ref(false)
const importing = ref(false)
const details = ref(null)

const dateOf = (ms) => new Date(ms).toLocaleDateString(locale.value, { dateStyle: 'medium' })

function keyHint(row) {
  const parts = [formatFingerprint(row.fingerprint).slice(-19)]
  if (row.revoked) parts.push(t('settings.encryption.revoked'))
  else if (row.expires && row.expires < Date.now()) parts.push(t('settings.encryption.expired', { date: dateOf(row.expires) }))
  else if (row.expires) parts.push(t('settings.encryption.expires', { date: dateOf(row.expires) }))
  return parts.join(' · ')
}

function onCreated(row) {
  creating.value = false
  toast.show(t('settings.encryption.created', { email: row.emails[0] }), { type: 'success', icon: 'mdi:key-plus' })
  details.value = row
}

function onImported(list) {
  importing.value = false
  toast.show(t('settings.encryption.imported', { count: list.length }, list.length), { type: 'success', icon: 'mdi:file-key-outline' })
}
</script>
