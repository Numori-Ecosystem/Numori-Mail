<template>
  <div class="p-5 md:p-8">
    <div class="mx-auto max-w-2xl">
      <SettingsSectionHeader icon="mdi:tune-variant" :title="$t('settings.sections.general.label')" :description="$t('settings.general.description')" />

      <UiListMenu :label="$t('settings.general.appearance')" preset="settings">
        <UiListMenuItem icon="mdi:theme-light-dark" :hint="$t('settings.general.themeHint')">
          {{ $t('settings.general.theme') }}
          <template #suffix>
            <UiSegmented
              :model-value="colorMode.preference"
              size="sm"
              :aria-label="$t('settings.general.theme')"
              :options="[
                { value: 'system', label: $t('settings.general.themes.system') },
                { value: 'light', label: $t('settings.general.themes.light') },
                { value: 'dark', label: $t('settings.general.themes.dark') },
              ]"
              @update:model-value="colorMode.preference = $event"
            />
          </template>
        </UiListMenuItem>
      </UiListMenu>

      <UiListMenu v-if="desktop" :label="$t('settings.general.desktop')" preset="settings" class="mt-5">
        <UiListMenuItem
          icon="mdi:email-arrow-right-outline"
          :hint="defaultApp.canChange ? $t('settings.general.defaultAppHint') : $t('settings.general.defaultAppDev')"
          :toggle="defaultApp.canChange ? defaultApp.isDefault : undefined"
          :disabled="!defaultApp.canChange"
          @update:toggle="setDefault"
        >
          {{ $t('settings.general.defaultApp') }}
          <template #suffix>
            <UiToggle :model-value="defaultApp.isDefault" :disabled="!defaultApp.canChange" readonly />
          </template>
        </UiListMenuItem>
      </UiListMenu>

      <UiListMenu :label="$t('settings.general.keyboard')" preset="settings" class="mt-5">
        <UiListMenuItem icon="mdi:keyboard-outline" :hint="$t('settings.general.shortcutsHint')" clickable @click="emit('show-shortcuts')">
          {{ $t('settings.general.shortcuts') }}
        </UiListMenuItem>
      </UiListMenu>
    </div>
  </div>
</template>

<script setup>
/**
 * SettingsGeneral — theme, being the system's mail app (desktop), shortcuts.
 *
 * @emits {void} show-shortcuts
 */
const emit = defineEmits(['show-shortcuts'])
const colorMode = useColorMode()
const bridge = import.meta.client ? window.electronAPI?.app : null
const desktop = !!bridge
const defaultApp = reactive({ isDefault: false, canChange: false })

onMounted(async () => {
  if (!bridge) return
  const response = await bridge.isDefaultMailApp().catch(() => null)
  if (response?.ok) Object.assign(defaultApp, response.value)
})

async function setDefault(on) {
  const response = await bridge.setDefaultMailApp(on).catch(() => null)
  if (response?.value) defaultApp.isDefault = response.value.isDefault
}
</script>
