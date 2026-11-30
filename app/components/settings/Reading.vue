<template>
  <div class="p-5 md:p-8">
    <div class="mx-auto max-w-2xl">
      <SettingsSectionHeader icon="mdi:email-open-outline" :title="$t('settings.sections.reading.label')" :description="$t('settings.reading.description')" />

      <UiListMenu :label="$t('settings.reading.messages')" preset="settings">
        <UiListMenuItem icon="mdi:email-check-outline" :hint="$t('settings.reading.markReadHint')" :toggle="markRead" @update:toggle="markRead = $event">
          {{ $t('settings.reading.markRead') }}
          <template #suffix><UiToggle :model-value="markRead" readonly /></template>
        </UiListMenuItem>
      </UiListMenu>

      <UiListMenu :label="$t('settings.reading.privacy')" preset="settings" class="mt-5">
        <UiListMenuItem icon="mdi:image-outline" :hint="$t('settings.reading.remoteAlwaysHint')" :toggle="remoteAlways" @update:toggle="remoteAlways = $event">
          {{ $t('settings.reading.remoteAlways') }}
          <template #suffix><UiToggle :model-value="remoteAlways" readonly /></template>
        </UiListMenuItem>
      </UiListMenu>

      <section class="mt-5" aria-labelledby="remote-senders">
        <h4 id="remote-senders" class="mb-2 px-1 text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
          {{ $t('settings.reading.senders') }}
        </h4>
        <p v-if="!senders.length" class="rounded-xl border border-dashed border-gray-200 px-4 py-4 text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
          {{ $t('settings.reading.noSenders') }}
        </p>
        <ul v-else class="divide-y divide-gray-100 rounded-xl border border-gray-200 dark:divide-gray-800 dark:border-gray-700">
          <li v-for="address in senders" :key="address" class="flex items-center gap-3 px-4 py-2">
            <span class="min-w-0 flex-1 truncate text-sm text-gray-800 dark:text-gray-200">{{ address }}</span>
            <UiButton variant="ghost" color="gray" size="xs" :aria-label="$t('settings.reading.forget', { address })" @click="forget(address)">
              {{ $t('settings.reading.remove') }}
            </UiButton>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<script setup>
/** SettingsReading — marking as read, and remote content (images and the like that tell senders you opened a message). */
const markRead = usePreference('reading.markReadOnOpen', true)
const remoteAlways = usePreference('privacy.remoteContentAlways', false)
const allowed = usePreference('privacy.remoteContentSenders', [])
const senders = computed(() => [...allowed.value].sort())
const forget = (address) => {
  allowed.value = allowed.value.filter((a) => a !== address)
}
</script>
