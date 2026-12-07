<template>
  <UiModal :show="show" max-width="lg" :fullscreen-mobile="false" labelledby="shortcuts-title" @close="emit('close')">
    <div class="flex items-center justify-between border-b border-gray-200 px-5 py-4 dark:border-gray-800">
      <h2 id="shortcuts-title" class="text-base font-semibold text-gray-900 dark:text-gray-100">{{ $t('shortcuts.title') }}</h2>
      <UiButton variant="ghost" color="gray" icon-only :aria-label="$t('shortcuts.close')" @click="emit('close')">
        <UiIcon name="mdi:close" class="size-5" />
      </UiButton>
    </div>
    <div class="max-h-[70vh] space-y-5 overflow-y-auto px-5 py-4" tabindex="0" role="region" :aria-label="$t('shortcuts.title')">
      <section v-for="group in groups" :key="group">
        <h3 class="mb-2 text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
          {{ $t(`shortcuts.groups.${group}`) }}
        </h3>
        <dl class="divide-y divide-gray-100 dark:divide-gray-800">
          <div v-for="entry in byGroup(group)" :key="entry.keys.join()" class="flex items-center justify-between py-1.5 text-sm">
            <dt class="text-gray-700 dark:text-gray-300">{{ $t(`shortcuts.commands.${entry.command}`) }}</dt>
            <dd class="flex items-center gap-1">
              <template v-for="(key, i) in entry.keys" :key="key">
                <span v-if="i > 0" class="text-xs text-gray-500 dark:text-gray-400">{{ entry.chord ? '+' : entry.sequence ? $t('shortcuts.then') : $t('shortcuts.or') }}</span>
                <UiKbd>{{ key === '⌘' ? modLabel : key }}</UiKbd>
              </template>
            </dd>
          </div>
        </dl>
      </section>
    </div>
  </UiModal>
</template>

<script setup>
/**
 * MailShortcutsHelp — every keyboard shortcut, from the same list the handler
 * uses, so the help can never describe a key that does not work.
 *
 * @emits {void} close
 */
import { SHORTCUTS } from '~/composables/useKeyboardShortcuts.js'

defineProps({
  show: { type: Boolean, default: false },
  /** ⌘ on Apple platforms, Ctrl elsewhere. */
  modLabel: { type: String, default: 'Ctrl' },
})
const emit = defineEmits(['close'])

const groups = [...new Set(SHORTCUTS.map((s) => s.group))]
const byGroup = (group) => SHORTCUTS.filter((s) => s.group === group)
</script>
