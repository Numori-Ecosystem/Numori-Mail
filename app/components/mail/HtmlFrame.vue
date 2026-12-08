<template>
  <iframe
    ref="frameRef"
    :srcdoc="documentHtml"
    sandbox="allow-same-origin"
    referrerpolicy="no-referrer"
    :title="title"
    class="block w-full rounded-xl border border-gray-200 bg-white dark:border-gray-700"
    :style="{ height: `${height}px` }"
    @load="onLoad"
  />
</template>

<script setup>
/**
 * MailHtmlFrame — shows a sanitised HTML message in a sandboxed iframe.
 *
 * The sandbox grants `allow-same-origin` and nothing else: no scripts, no
 * forms, no popups, no navigation of the frame or the app. Same-origin is
 * what lets this component measure the content (so the frame grows to fit
 * and the reader pane scrolls as one) and intercept link clicks; it is safe
 * only because nothing in the frame can run script — the sanitiser removed it,
 * the sandbox forbids it, and the frame's own CSP has no `script-src`.
 *
 * Links never navigate. A click (or Enter) on a link emits `link` with the
 * address and the visible text, and the reader decides what to do.
 *
 * The message sits on a white surface in both themes: HTML mail is written
 * for white, and recolouring it breaks more messages than it improves.
 *
 * @emits {{ href: string, text: string }} link — A link was activated.
 */
import { frameDocument } from '~/mail/mime/render.js'

const props = defineProps({
  /** Sanitised HTML (see sanitizeMail). */
  html: { type: String, required: true },
  allowRemote: { type: Boolean, default: false },
  /** Accessible name for the frame, usually the subject. */
  title: { type: String, default: '' },
})

const emit = defineEmits(['link'])

const frameRef = ref(null)
const height = ref(120)
const documentHtml = computed(() => frameDocument(props.html, { allowRemote: props.allowRemote }))

let observer = null

/**
 * Size the frame to its content, so the reader pane is the only thing that
 * scrolls. The style height includes the frame's own border (border-box), and
 * a wide message's horizontal scrollbar takes room from the content too, so
 * both are added; the content height is rounded up, since it is fractional.
 */
function measure() {
  const frame = frameRef.value
  const doc = frame?.contentDocument
  const root = doc?.documentElement
  if (!root) return
  const content = Math.max(root.scrollHeight, root.getBoundingClientRect().height)
  const scrollbar = (doc.defaultView?.innerHeight ?? root.clientHeight) - root.clientHeight
  const border = frame.offsetHeight - frame.clientHeight
  height.value = Math.max(80, Math.ceil(content) + scrollbar + border)
}

function onLink(event) {
  const anchor = event.target?.closest?.('a')
  if (!anchor) return
  event.preventDefault()
  const href = anchor.getAttribute('href')
  if (href && !href.startsWith('#')) emit('link', { href, text: anchor.textContent ?? '' })
}

function onLoad() {
  observer?.disconnect()
  const doc = frameRef.value?.contentDocument
  if (!doc) return
  measure()
  doc.addEventListener('click', onLink)
  // Images arriving late (inline blobs, allowed remote images) change height.
  for (const img of doc.images) img.addEventListener('load', measure, { once: true })
  if (typeof ResizeObserver !== 'undefined' && doc.body) {
    observer = new ResizeObserver(measure)
    observer.observe(doc.body)
  }
}

onBeforeUnmount(() => observer?.disconnect())
</script>
