<template>
  <UiAppShell max-width="none" :menu-label="$t('nav.openMenu')" :skip-label="$t('nav.skipToContent')">
    <template #sidebar>
      <UiSidebar :label="$t('nav.mailboxes')">
        <template #header>
          <div class="flex items-center gap-2 px-1">
            <span
              class="inline-flex size-7 items-center justify-center rounded-lg bg-primary-500 text-sm font-bold text-white"
              aria-hidden="true"
              >n</span
            >
            <strong class="font-bold tracking-tight">{{ $t('app.name') }}</strong>
          </div>
        </template>
        <UiSidebarItem icon="mdi:inbox-multiple-outline" active>
          {{ $t('nav.allInboxes') }}
        </UiSidebarItem>
      </UiSidebar>
    </template>

    <template #header>
      <span class="flex-1" />
      <ClientOnly>
        <UiThemeToggle :is-dark="isDark" @toggle="toggleTheme" />
      </ClientOnly>
    </template>

    <UiEmptyState
      icon="mdi:email-outline"
      :title="$t('empty.noAccounts.title')"
      :description="$t('empty.noAccounts.description')"
    />
  </UiAppShell>
</template>

<script setup>
/**
 * The application shell. Everything in Numori Mail lives on this one route:
 * the sidebar lists the unified inbox and each account's folders, and the
 * content area holds the message list and reader.
 */
const colorMode = useColorMode()

const isDark = computed(() => colorMode.value === 'dark')

const toggleTheme = () => {
  colorMode.preference = isDark.value ? 'light' : 'dark'
}
</script>
