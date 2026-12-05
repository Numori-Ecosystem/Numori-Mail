<template>
  <div class="p-5 md:p-8">
    <div class="mx-auto max-w-2xl">
      <SettingsSectionHeader icon="mdi:bell-outline" :title="$t('settings.sections.notifications.label')" :description="$t('settings.notifications.description')" />
      <UiAlert v-if="!notifications.supported" color="blue" icon="mdi:information-outline" class="mb-5">
        {{ $t('settings.notifications.unsupported') }}
      </UiAlert>
      <UiAlert v-else-if="permission === 'denied' && enabled" color="amber" icon="mdi:bell-off-outline" class="mb-5">
        {{ $t('settings.notifications.denied') }}
      </UiAlert>
      <UiListMenu :label="$t('settings.notifications.newMail')" preset="settings">
        <UiListMenuItem icon="mdi:bell-outline" :hint="$t('settings.notifications.enabledHint')" :toggle="enabled" @update:toggle="setEnabled">
          {{ $t('settings.notifications.enabled') }}
          <template #suffix><UiToggle :model-value="enabled" readonly /></template>
        </UiListMenuItem>
        <UiListMenuItem icon="mdi:eye-outline" :hint="$t('settings.notifications.previewHint')" :toggle="preview" :disabled="!enabled" @update:toggle="preview = $event">
          {{ $t('settings.notifications.preview') }}
          <template #suffix><UiToggle :model-value="preview" :disabled="!enabled" readonly /></template>
        </UiListMenuItem>
      </UiListMenu>
      <UiListMenu v-if="accounts.length > 1" :label="$t('settings.notifications.accounts')" preset="settings" class="mt-5">
        <UiListMenuItem
          v-for="account in accounts"
          :key="account.id"
          icon="mdi:account-outline"
          :hint="account.email"
          :toggle="!muted.includes(account.id)"
          :disabled="!enabled"
          @update:toggle="setAccount(account.id, $event)"
        >
          {{ account.name }}
          <template #suffix><UiToggle :model-value="!muted.includes(account.id)" :disabled="!enabled" readonly /></template>
        </UiListMenuItem>
      </UiListMenu>
      <p class="mt-5 px-1 text-xs text-gray-500 dark:text-gray-400">{{ $t('settings.notifications.private') }}</p>
    </div>
  </div>
</template>

<script setup>
/**
 * SettingsNotifications — new-mail notifications on this device: on or off,
 * whether they show who wrote and the subject, and which accounts. These
 * settings are this device's own; they are not synced.
 */
defineProps({
  accounts: { type: Array, required: true },
})

const notifications = useNotifications()
const { enabled, preview, muted } = notifications
const permission = ref('granted')
onMounted(async () => {
  permission.value = await notifications.permission()
})

async function setEnabled(on) {
  enabled.value = on
  if (on && permission.value === 'prompt') permission.value = await notifications.request()
}

function setAccount(id, on) {
  muted.value = on ? muted.value.filter((a) => a !== id) : [...new Set([...muted.value, id])]
}
</script>
