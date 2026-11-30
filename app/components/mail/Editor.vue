<template>
  <div class="flex min-h-0 flex-col">
    <div
      v-if="editor"
      class="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-gray-100 px-2 py-1 dark:border-gray-800"
      role="toolbar"
      :aria-label="$t('compose.format.toolbar')"
    >
      <UiTooltip v-for="item in tools" :key="item.id" :text="item.hint" position="bottom">
        <UiButton
          variant="ghost"
          color="gray"
          size="xs"
          icon-only
          :aria-label="item.label"
          :aria-pressed="item.active ? 'true' : 'false'"
          :class="item.active ? 'bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-50' : ''"
          @mousedown.prevent
          @click="item.run()"
        >
          <UiIcon :name="item.icon" class="size-4" />
        </UiButton>
      </UiTooltip>
    </div>

    <EditorContent :editor="editor" class="mail-editor min-h-0 flex-1 overflow-y-auto" />

    <UiPopup :show="linkOpen" :x="linkAt.x" :y="linkAt.y" width="w-80" panel-z="z-[70]" backdrop-z="z-[65]" @close="closeLink">
      <form class="space-y-2 p-3" @submit.prevent="applyLink">
        <label :for="linkInputId" class="block text-xs font-medium text-gray-600 dark:text-gray-300">{{ $t('compose.format.linkAddress') }}</label>
        <input
          :id="linkInputId"
          ref="linkInput"
          v-model="linkHref"
          type="url"
          inputmode="url"
          autocomplete="off"
          placeholder="https://"
          class="block w-full rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-sm text-gray-900 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/20 focus:outline-none dark:border-gray-700 dark:bg-gray-900 dark:text-gray-100"
        >
        <div class="flex justify-end gap-2">
          <UiButton v-if="hadLink" size="xs" variant="ghost" color="gray" @click="removeLink">{{ $t('compose.format.removeLink') }}</UiButton>
          <UiButton size="xs" type="submit">{{ $t('compose.format.applyLink') }}</UiButton>
        </div>
      </form>
    </UiPopup>
  </div>
</template>

<script setup>
/**
 * MailEditor — the rich-text body of a message (Tiptap).
 *
 * What it allows is what survives every mail client: paragraphs, bold,
 * italic, underline, strike, links, lists and quotes. No fonts, colours or
 * sizes, which render unpredictably elsewhere and make replies messy.
 *
 * Pasted HTML is reduced to that same set by the schema, so a paste from a
 * web page cannot bring scripts, styles or tracking images along. Links are
 * limited to http(s) and mailto.
 *
 * Keyboard: the usual Cmd/Ctrl+B, I, U, Shift+X (strike), Cmd/Ctrl+K for a
 * link, Shift+Cmd/Ctrl+7 / 8 for lists, Shift+Cmd/Ctrl+B for a quote.
 *
 * @emits {string} update:modelValue — The HTML changed.
 */
import { EditorContent, useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { Placeholder } from '@tiptap/extensions'
import { Extension } from '@tiptap/core'

const props = defineProps({
  /** HTML. */
  modelValue: { type: String, default: '' },
  placeholder: { type: String, default: '' },
  /** Accessible name of the text area. */
  label: { type: String, default: '' },
  /** Focus the editor when it appears. */
  autofocus: { type: Boolean, default: false },
})

const emit = defineEmits(['update:modelValue', 'submit'])
const { t } = useI18n()

/** Cmd/Ctrl+K opens the link box; Cmd/Ctrl+Enter asks to send. */
const Shortcuts = Extension.create({
  name: 'numoriShortcuts',
  addKeyboardShortcuts() {
    return {
      'Mod-k': () => {
        openLink()
        return true
      },
      'Mod-Enter': () => {
        emit('submit')
        return true
      },
    }
  },
})

const editor = useEditor({
  content: props.modelValue,
  autofocus: props.autofocus ? 'start' : false,
  extensions: [
    StarterKit.configure({
      heading: false,
      codeBlock: false,
      code: false,
      horizontalRule: false,
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        defaultProtocol: 'https',
        protocols: ['https', 'http', 'mailto'],
        isAllowedUri: (url) => /^(https?:|mailto:)/i.test(url),
        HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
      },
    }),
    Placeholder.configure({ placeholder: () => props.placeholder }),
    Shortcuts,
  ],
  editorProps: {
    attributes: {
      class: 'px-4 py-3 min-h-full text-[15px] leading-relaxed text-gray-900 dark:text-gray-100 focus:outline-none',
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': props.label,
    },
  },
  onUpdate: ({ editor: e }) => emit('update:modelValue', e.isEmpty ? '' : e.getHTML()),
})

// Content replaced from outside (another draft opened) — not our own echo.
watch(
  () => props.modelValue,
  (html) => {
    const e = editor.value
    if (!e) return
    const current = e.isEmpty ? '' : e.getHTML()
    if (html !== current) e.commands.setContent(html || '', { emitUpdate: false })
  },
)

const mod = import.meta.client && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+'
const tools = computed(() => {
  const e = editor.value
  if (!e) return []
  const chain = () => e.chain().focus()
  const item = (id, icon, shortcut, isActive, run) => ({
    id,
    icon,
    label: t(`compose.format.${id}`),
    hint: `${t(`compose.format.${id}`)} (${shortcut})`,
    active: isActive,
    run,
  })
  return [
    item('bold', 'mdi:format-bold', `${mod}B`, e.isActive('bold'), () => chain().toggleBold().run()),
    item('italic', 'mdi:format-italic', `${mod}I`, e.isActive('italic'), () => chain().toggleItalic().run()),
    item('underline', 'mdi:format-underline', `${mod}U`, e.isActive('underline'), () => chain().toggleUnderline().run()),
    item('strike', 'mdi:format-strikethrough', `${mod}⇧X`, e.isActive('strike'), () => chain().toggleStrike().run()),
    item('link', 'mdi:link-variant', `${mod}K`, e.isActive('link'), () => openLink()),
    item('bulletList', 'mdi:format-list-bulleted', `${mod}⇧8`, e.isActive('bulletList'), () => chain().toggleBulletList().run()),
    item('orderedList', 'mdi:format-list-numbered', `${mod}⇧7`, e.isActive('orderedList'), () => chain().toggleOrderedList().run()),
    item('blockquote', 'mdi:format-quote-open', `${mod}⇧B`, e.isActive('blockquote'), () => chain().toggleBlockquote().run()),
    item('clear', 'mdi:format-clear', '', false, () => chain().unsetAllMarks().clearNodes().run()),
  ].map((i) => (i.id === 'clear' ? { ...i, hint: i.label } : i))
})

// ── Links ──
const linkOpen = ref(false)
const linkHref = ref('')
const hadLink = ref(false)
const linkAt = reactive({ x: 0, y: 0 })
const linkInput = ref(null)
const linkInputId = useId()

function openLink() {
  const e = editor.value
  if (!e) return
  const existing = e.getAttributes('link').href ?? ''
  hadLink.value = !!existing
  linkHref.value = existing
  const { from } = e.state.selection
  const coords = e.view.coordsAtPos(from)
  linkAt.x = Math.max(8, Math.min(coords.left, window.innerWidth - 330))
  linkAt.y = coords.bottom + 6
  linkOpen.value = true
  nextTick(() => linkInput.value?.focus())
}

function closeLink() {
  linkOpen.value = false
  editor.value?.commands.focus()
}

function applyLink() {
  const e = editor.value
  let href = linkHref.value.trim()
  if (href && !/^[a-z][a-z0-9+.-]*:/i.test(href)) href = /@/.test(href) && !/\//.test(href) ? `mailto:${href}` : `https://${href}`
  if (!href || !/^(https?:|mailto:)/i.test(href)) {
    removeLink()
    return
  }
  const chain = e.chain().focus().extendMarkRange('link')
  if (e.state.selection.empty && !hadLink.value) {
    chain.insertContent({ type: 'text', text: href.replace(/^mailto:/, ''), marks: [{ type: 'link', attrs: { href } }] }).run()
  } else {
    chain.setLink({ href }).run()
  }
  linkOpen.value = false
}

function removeLink() {
  editor.value?.chain().focus().extendMarkRange('link').unsetLink().run()
  linkOpen.value = false
}

defineExpose({
  focus: (position = 'end') => editor.value?.commands.focus(position),
  /** The text the user wrote, for checks such as "mentions an attachment". */
  text: () => editor.value?.getText() ?? '',
})
</script>

<style>
.mail-editor .ProseMirror p {
  margin: 0 0 0.75em;
}
.mail-editor .ProseMirror ul,
.mail-editor .ProseMirror ol {
  margin: 0 0 0.75em;
  padding-left: 1.5em;
}
.mail-editor .ProseMirror ul {
  list-style: disc;
}
.mail-editor .ProseMirror ol {
  list-style: decimal;
}
.mail-editor .ProseMirror li > p {
  margin: 0;
}
.mail-editor .ProseMirror blockquote {
  margin: 0 0 0.75em;
  padding-left: 0.9em;
  border-left: 3px solid var(--color-gray-300);
  color: var(--color-gray-600);
}
.dark .mail-editor .ProseMirror blockquote {
  border-left-color: var(--color-gray-600);
  color: var(--color-gray-400);
}
.mail-editor .ProseMirror a {
  color: var(--color-primary-600);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.dark .mail-editor .ProseMirror a {
  color: var(--color-primary-400);
}
.mail-editor .ProseMirror p.is-editor-empty:first-child::before {
  content: attr(data-placeholder);
  float: left;
  height: 0;
  pointer-events: none;
  color: var(--color-gray-400);
}
</style>
