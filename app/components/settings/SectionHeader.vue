<template>
  <div class="mb-8 border-b border-gray-200/60 pb-4 dark:border-gray-700/40">
    <div class="flex items-center gap-3">
      <div class="flex size-9 items-center justify-center rounded-xl bg-primary-50 dark:bg-primary-900/30">
        <UiIcon :name="icon" class="size-5 text-primary-500 dark:text-primary-400" aria-hidden="true" />
      </div>
      <div>
        <h3 class="text-base leading-tight font-semibold text-gray-900 dark:text-gray-100">{{ title }}</h3>
        <p v-if="description" class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{{ description }}</p>
      </div>
    </div>
  </div>
</template>

<script setup>
/** SettingsSectionHeader — the icon, title and line of description atop a settings section (as in Numori Notes). */
defineProps({
  icon: { type: String, required: true },
  title: { type: String, required: true },
  description: { type: String, default: '' },
})
</script>
