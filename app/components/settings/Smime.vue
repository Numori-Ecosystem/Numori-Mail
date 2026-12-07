<template>
  <div data-testid="smime-settings">
    <h3 class="mb-1 px-1 text-sm font-semibold text-gray-900 dark:text-gray-100">{{ $t('smime.settings.title') }}</h3>
    <p class="mb-4 px-1 text-xs text-gray-500 dark:text-gray-400">{{ $t('smime.settings.description') }}</p>

    <!-- Your certificates -->
    <UiListMenu :label="$t('smime.settings.yours')" preset="settings" data-testid="smime-own">
      <UiListMenuItem v-for="row in own" :key="row.id" icon="mdi:card-account-details-outline" clickable :hint="hint(row)" @click="details = row">
        {{ row.emails[0] ?? row.subject }}
        <template v-if="unlocked.has(row.fingerprint)" #suffix>
          <UiBadge color="amber" icon="mdi:lock-open-variant-outline">{{ $t('settings.encryption.unlocked') }}</UiBadge>
        </template>
      </UiListMenuItem>
      <UiListMenuItem v-if="!own.length" icon="mdi:card-account-details-outline" :hint="$t('smime.settings.noneYoursHint')">
        {{ $t('smime.settings.noneYours') }}
      </UiListMenuItem>
    </UiListMenu>
    <div class="mt-3 flex flex-wrap gap-2 px-1">
      <UiButton size="sm" variant="outline" color="gray" @click="importing = 'identity'">
        <UiIcon name="mdi:file-certificate-outline" class="size-4" />
        {{ $t('smime.settings.importIdentity') }}
      </UiButton>
    </div>

    <!-- Other people's certificates -->
    <UiListMenu :label="$t('smime.settings.others')" preset="settings" class="mt-6" data-testid="smime-others">
      <UiListMenuItem v-for="row in others" :key="row.id" icon="mdi:card-account-mail-outline" clickable :hint="hint(row)" @click="details = row">
        {{ row.emails.join(', ') || row.subject }}
        <template #suffix>
          <UiBadge color="gray">{{ $t(`smime.settings.source.${row.source}`) }}</UiBadge>
        </template>
      </UiListMenuItem>
      <UiListMenuItem v-if="!others.length" icon="mdi:card-account-mail-outline" :hint="$t('smime.settings.noneOthersHint')">
        {{ $t('smime.settings.noneOthers') }}
      </UiListMenuItem>
    </UiListMenu>

    <!-- Authorities you trust -->
    <UiListMenu :label="$t('smime.settings.authorities')" preset="settings" class="mt-6" data-testid="smime-authorities">
      <UiListMenuItem v-for="row in authorities" :key="row.id" icon="mdi:certificate-outline" clickable :hint="hint(row)" @click="details = row">
        {{ row.subject }}
      </UiListMenuItem>
      <UiListMenuItem icon="mdi:shield-check-outline" :hint="$t('smime.settings.builtInHint')">
        {{ $t('smime.settings.builtIn') }}
      </UiListMenuItem>
    </UiListMenu>
    <div class="mt-3 flex flex-wrap gap-2 px-1">
      <UiButton size="sm" variant="outline" color="gray" @click="importing = 'cert'">
        <UiIcon name="mdi:file-certificate-outline" class="size-4" />
        {{ $t('smime.settings.importCert') }}
      </UiButton>
      <UiButton size="sm" variant="ghost" color="gray" @click="importing = 'ca'">
        <UiIcon name="mdi:certificate-outline" class="size-4" />
        {{ $t('smime.settings.importCa') }}
      </UiButton>
    </div>

    <SettingsCertImport :mode="importing" @close="importing = null" @imported="onImported" />
    <SettingsCertDetails :row="details" @close="details = null" />
  </div>
</template>

<script setup>
/**
 * SettingsSmime — S/MIME certificates on this device: yours (imported from a
 * .p12 or .pfx file, with its private key), other people's (from their
 * signed messages, or imported), and authorities you trust besides the
 * built-in ones (Mozilla's list). Part of Settings → Encryption.
 */
const { t, locale } = useI18n()
const toast = useToast()
const security = useEncryption()

const { value: rows } = useLiveQuery(() => security.certs.list(), [])
const byName = (a, b) => (a.emails[0] ?? a.subject).localeCompare(b.emails[0] ?? b.subject)
const own = computed(() => rows.value.filter((r) => r.type === 'smime-identity').sort(byName))
const others = computed(() => rows.value.filter((r) => r.type === 'smime-cert').sort(byName))
const authorities = computed(() => rows.value.filter((r) => r.type === 'smime-ca').sort(byName))
const unlocked = computed(() => {
  void security.revision.value
  return new Set(security.certs.unlockedFingerprints())
})

const importing = ref(null)
const details = ref(null)

const dateOf = (ms) => new Date(ms).toLocaleDateString(locale.value, { dateStyle: 'medium' })
function hint(row) {
  const expiry =
    row.notAfter < Date.now()
      ? t('settings.encryption.expired', { date: dateOf(row.notAfter) })
      : t('settings.encryption.expires', { date: dateOf(row.notAfter) })
  return [row.issuer, expiry].filter(Boolean).join(' · ')
}

function onImported(list) {
  importing.value = null
  toast.show(t('smime.settings.imported', { count: list.length }, list.length), { type: 'success', icon: 'mdi:file-certificate-outline' })
}
</script>
