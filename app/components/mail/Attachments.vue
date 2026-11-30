<template>
  <section v-if="attachments.length" :aria-label="$t('reader.attachments', { count: attachments.length }, attachments.length)">
    <h3 class="mb-2 text-xs font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
      {{ $t('reader.attachments', { count: attachments.length }, attachments.length) }}
    </h3>
    <ul class="flex flex-wrap gap-2">
      <li v-for="item in attachments" :key="item.index">
        <button
          type="button"
          class="group flex max-w-64 items-center gap-2.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-left transition-colors hover:border-primary-300 hover:bg-primary-50 dark:border-gray-700 dark:bg-gray-900 dark:hover:border-primary-500/50 dark:hover:bg-primary-400/10"
          :disabled="!item.content"
          :aria-label="$t('reader.download', { name: nameOf(item) })"
          @click="download(item)"
        >
          <UiIcon :name="iconFor(item.mimeType)" class="size-6 shrink-0 text-gray-400 group-hover:text-primary-600 dark:group-hover:text-primary-300" aria-hidden="true" />
          <span class="min-w-0">
            <span class="block truncate text-sm font-medium text-gray-800 dark:text-gray-200">{{ nameOf(item) }}</span>
            <span class="block text-xs text-gray-500 dark:text-gray-400">{{ formatSize(sizeOf(item), { locale }) }}</span>
          </span>
          <UiIcon name="mdi:download" class="size-4 shrink-0 text-gray-400 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true" />
        </button>
      </li>
    </ul>
  </section>
</template>

<script setup>
/**
 * MailAttachments — the files attached to a message, each a button that
 * saves it.
 *
 * Attachments are never opened in the app: a downloaded file goes to the
 * system, which opens it with whatever the user has chosen, under the
 * operating system's own protections. Saving uses a blob URL that is revoked
 * straight afterwards.
 */
import { formatSize } from '~/utils/format.js'

defineProps({
  /** `{ index, filename, mimeType, content?, size? }` */
  attachments: { type: Array, required: true },
})

const { t, locale } = useI18n()

const nameOf = (item) => item.filename || t('reader.unnamedAttachment')
const sizeOf = (item) => item.content?.byteLength ?? item.size ?? 0

function iconFor(type = '') {
  if (type.startsWith('image/')) return 'mdi:file-image-outline'
  if (type === 'application/pdf') return 'mdi:file-pdf-box'
  if (type.startsWith('text/')) return 'mdi:file-document-outline'
  if (/zip|compressed|tar|gzip|7z|rar/.test(type)) return 'mdi:folder-zip-outline'
  if (/spreadsheet|excel|csv/.test(type)) return 'mdi:file-table-outline'
  if (/word|document|rtf|opendocument\.text/.test(type)) return 'mdi:file-word-outline'
  if (/calendar/.test(type)) return 'mdi:calendar-outline'
  return 'mdi:file-outline'
}

/** A file name safe on every platform: no separators, reserved or control characters. */
const safeFilename = (name) =>
  [...name].map((c) => (c.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(c) ? '_' : c)).join('')

function download(item) {
  if (!item.content) return
  // Saved as an opaque download whatever the claimed type, so the app never
  // renders attachment content itself.
  const url = URL.createObjectURL(new Blob([item.content], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = safeFilename(item.filename || 'attachment')
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
</script>
