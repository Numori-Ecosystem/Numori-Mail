<template>
  <template v-if="compose.current.value">
    <!-- Wide screens: a panel docked bottom right. Not modal, so you can
         read, scroll and copy from other messages while writing. -->
    <section
      v-if="wide"
      role="dialog"
      aria-modal="false"
      :aria-labelledby="titleId"
      class="fixed right-4 bottom-4 z-40 flex flex-col rounded-xl border border-gray-200 bg-white shadow-2xl dark:border-gray-700 dark:bg-gray-900"
      :class="frameClass"
    >
      <button
        v-if="compose.minimized.value"
        type="button"
        class="flex h-12 w-full items-center gap-2 rounded-xl px-4 text-left text-sm font-semibold text-gray-900 hover:bg-gray-50 dark:text-gray-100 dark:hover:bg-gray-800"
        :aria-label="$t('compose.restore')"
        @click="compose.minimized.value = false"
      >
        <UiIcon name="mdi:pencil-outline" class="size-4 text-gray-400" aria-hidden="true" />
        <span :id="titleId" class="min-w-0 flex-1 truncate">{{ minimizedTitle }}</span>
        <UiIcon name="mdi:chevron-up" class="size-5 text-gray-400" aria-hidden="true" />
      </button>
      <MailComposer v-else class="rounded-xl" :title-id="titleId" :accounts="accounts">
        <template #window-controls>
          <UiButton variant="ghost" color="gray" size="sm" icon-only :aria-label="$t('compose.minimize')" @click="compose.minimized.value = true">
            <UiIcon name="mdi:minus" class="size-5" />
          </UiButton>
          <UiButton
            variant="ghost"
            color="gray"
            size="sm"
            icon-only
            :aria-label="expanded ? $t('compose.shrink') : $t('compose.expand')"
            :aria-pressed="expanded ? 'true' : 'false'"
            @click="expanded = !expanded"
          >
            <UiIcon :name="expanded ? 'mdi:arrow-collapse' : 'mdi:arrow-expand'" class="size-4" />
          </UiButton>
        </template>
      </MailComposer>
    </section>

    <!-- Small screens: a full-height sheet. Back (gesture, button) keeps the draft. -->
    <UiDrawer v-else :show="true" side="bottom" size="full" :handle="false" :labelledby="titleId" @close="compose.close()">
      <MailComposer :title-id="titleId" :accounts="accounts" />
    </UiDrawer>
  </template>
</template>

<script setup>
/**
 * MailComposeWindow — where the composer lives: docked bottom right on wide
 * screens (minimise, expand), a full-height sheet on phones.
 */
defineProps({
  accounts: { type: Array, required: true },
})

const compose = inject('compose')
const { t } = useI18n()
const wide = useMediaQuery('(min-width: 48rem)')
const titleId = useId()
const expanded = usePreference('compose.expanded', false)

const frameClass = computed(() => {
  if (compose.minimized.value) return 'w-80'
  return expanded.value
    ? 'top-4 left-[max(1rem,calc(100vw-64rem))]'
    : 'h-[min(42rem,calc(100dvh-5rem))] w-[min(40rem,calc(100vw-2rem))]'
})

const minimizedTitle = computed(() => {
  const d = compose.current.value
  return d?.subject?.trim() || t(`compose.title.${d?.mode ?? 'new'}`)
})
</script>
