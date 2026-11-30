<template>
  <div class="p-5 md:p-8">
    <div class="mx-auto max-w-2xl">
      <SettingsSectionHeader icon="mdi:information-outline" :title="$t('settings.sections.about.label')" :description="$t('settings.about.description')" />
      <dl class="divide-y divide-gray-100 rounded-xl border border-gray-200 text-sm dark:divide-gray-800 dark:border-gray-700">
        <div class="flex justify-between gap-4 px-4 py-3">
          <dt class="text-gray-500 dark:text-gray-400">{{ $t('settings.about.version') }}</dt>
          <dd class="font-mono text-gray-900 dark:text-gray-100">{{ version }}</dd>
        </div>
        <div class="flex justify-between gap-4 px-4 py-3">
          <dt class="text-gray-500 dark:text-gray-400">{{ $t('settings.about.licence') }}</dt>
          <dd class="text-gray-900 dark:text-gray-100">{{ licence }}</dd>
        </div>
      </dl>
      <p class="mt-5 px-1 text-sm leading-relaxed text-gray-600 dark:text-gray-400">{{ $t('settings.about.privacy') }}</p>
    </div>
  </div>
</template>

<script setup>
/** SettingsAbout — version, licence and what the app does with your data. */
const config = useRuntimeConfig()
const version = config.public.appVersion ?? '—'
const licence = config.public.appLicence ?? '—'
</script>
