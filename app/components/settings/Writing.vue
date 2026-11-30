<template>
  <div class="p-5 md:p-8">
    <div class="mx-auto max-w-2xl">
      <SettingsSectionHeader icon="mdi:pencil-outline" :title="$t('settings.sections.writing.label')" :description="$t('settings.writing.description')" />

      <UiListMenu :label="$t('settings.writing.sending')" preset="settings">
        <UiListMenuItem icon="mdi:send-clock-outline" :hint="$t('settings.writing.undoHint')" :select-ref="delayRef">
          {{ $t('settings.writing.undo') }}
          <template #suffix>
            <UiSelect ref="delayRef" v-model="delay" :options="delayOptions" size="sm" :block="false" :aria-label="$t('settings.writing.undo')" />
          </template>
        </UiListMenuItem>
        <UiListMenuItem icon="mdi:paperclip" :hint="$t('settings.writing.attachmentHint')" :toggle="attachmentCheck" @update:toggle="attachmentCheck = $event">
          {{ $t('settings.writing.attachment') }}
          <template #suffix><UiToggle :model-value="attachmentCheck" readonly /></template>
        </UiListMenuItem>
      </UiListMenu>

      <p class="mt-5 px-1 text-sm text-gray-500 dark:text-gray-400">{{ $t('settings.writing.signatures') }}</p>
    </div>
  </div>
</template>

<script setup>
/** SettingsWriting — the undo-send window and the forgotten-attachment check. */
import { SEND_DELAY } from '~/mail/outbox.js'

const { t } = useI18n()
const delay = usePreference('writing.sendDelay', SEND_DELAY)
const attachmentCheck = usePreference('writing.attachmentCheck', true)
const delayRef = ref(null)
const delayOptions = computed(() => [
  { value: 0, label: t('settings.writing.delays.off') },
  ...[5, 10, 20, 30].map((s) => ({ value: s * 1000, label: t('settings.writing.delays.seconds', { count: s }, s) })),
])
</script>
