<template>
  <div class="max-w-3xl space-y-3 text-sm leading-relaxed text-gray-800 select-text dark:text-gray-200">
    <template v-for="(block, b) in blocks" :key="b">
      <div v-if="!block.quoted" class="whitespace-pre-wrap">
        <template v-for="(line, l) in block.lines" :key="l"
          ><template v-for="(segment, s) in line" :key="s"
            ><a
              v-if="segment.href"
              :href="segment.href"
              class="text-primary-700 underline underline-offset-2 hover:text-primary-800 dark:text-primary-300"
              @click.prevent="emit('link', { href: segment.href, text: segment.text })"
              >{{ segment.text }}</a
            ><template v-else>{{ segment.text }}</template></template
          >{{ l < block.lines.length - 1 ? '\n' : '' }}</template
        >
      </div>
      <div v-else>
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-800"
          :aria-expanded="open.has(b) ? 'true' : 'false'"
          @click="toggle(b)"
        >
          <UiIcon name="mdi:dots-horizontal" class="size-4" />
          {{ open.has(b) ? $t('reader.hideQuoted') : $t('reader.showQuoted') }}
        </button>
        <blockquote
          v-if="open.has(b)"
          class="mt-2 border-l-2 border-gray-200 pl-3 whitespace-pre-wrap text-gray-500 dark:border-gray-700 dark:text-gray-400"
        >
          <template v-for="(line, l) in block.lines" :key="l"
            ><template v-for="(segment, s) in line" :key="s"
              ><a
                v-if="segment.href"
                :href="segment.href"
                class="underline underline-offset-2"
                @click.prevent="emit('link', { href: segment.href, text: segment.text })"
                >{{ segment.text }}</a
              ><template v-else>{{ segment.text }}</template></template
            >{{ l < block.lines.length - 1 ? '\n' : '' }}</template
          >
        </blockquote>
      </div>
    </template>
  </div>
</template>

<script setup>
/**
 * MailTextBody — a plain-text message, with links made clickable and quoted
 * replies collapsed behind a "Show quoted text" button.
 *
 * Rendered as text nodes, never as HTML, so nothing in a plain-text message
 * can become markup.
 *
 * @emits {{ href: string, text: string }} link — A link was activated.
 */
defineProps({
  /** From textBlocks(). */
  blocks: { type: Array, required: true },
})

const emit = defineEmits(['link'])

const open = ref(new Set())
const toggle = (index) => {
  const next = new Set(open.value)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  open.value = next
}
</script>
