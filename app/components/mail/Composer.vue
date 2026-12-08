<template>
  <form
    v-if="draft"
    class="flex h-full min-h-0 flex-col bg-white dark:bg-gray-900"
    data-shortcuts="off"
    novalidate
    @submit.prevent="onSend()"
    @keydown="onKeydown"
    @dragover="onDragOver"
    @dragleave="dropping = false"
    @drop="onDrop"
  >
    <header class="flex h-12 shrink-0 items-center gap-1 border-b border-gray-200 pr-2 pl-4 dark:border-gray-800">
      <h2 :id="titleId" class="min-w-0 flex-1 truncate text-sm font-semibold text-gray-900 dark:text-gray-100">
        {{ title }}
      </h2>
      <slot name="window-controls" />
      <UiButton variant="ghost" color="gray" size="sm" icon-only :aria-label="$t('compose.close')" @click="compose.close()">
        <UiIcon name="mdi:close" class="size-5" />
      </UiButton>
    </header>

    <div ref="scrollRef" class="relative min-h-0 flex-1 overflow-y-auto">
      <div class="py-1">
        <div v-if="fromOptions.length > 1" class="flex items-center gap-2 px-4 py-1">
          <span :id="fromId" class="w-14 shrink-0 text-sm text-gray-500 dark:text-gray-400">{{ $t('compose.from') }}</span>
          <div class="min-w-0 flex-1 [&_button]:min-w-0 [&_button_span]:truncate">
            <UiSelect
              :model-value="fromValue"
              :options="fromOptions"
              :aria-label="$t('compose.from')"
              size="sm"
              @update:model-value="onFrom"
            />
          </div>
        </div>

        <MailRecipientField ref="toRef" v-model="draft.to" :label="$t('compose.to')" :suggest="compose.suggest">
          <div class="flex shrink-0 gap-0.5 pt-1.5">
            <UiButton v-if="!showCc" variant="ghost" color="gray" size="xs" @click="reveal('cc')">{{ $t('compose.cc') }}</UiButton>
            <UiButton v-if="!showBcc" variant="ghost" color="gray" size="xs" @click="reveal('bcc')">{{ $t('compose.bcc') }}</UiButton>
          </div>
        </MailRecipientField>
        <MailRecipientField v-if="showCc" ref="ccRef" v-model="draft.cc" :label="$t('compose.cc')" :suggest="compose.suggest" />
        <MailRecipientField v-if="showBcc" ref="bccRef" v-model="draft.bcc" :label="$t('compose.bcc')" :suggest="compose.suggest" />

        <div class="flex items-center gap-2 px-4 py-1">
          <label :for="subjectId" class="w-14 shrink-0 text-sm text-gray-500 dark:text-gray-400">{{ $t('compose.subject') }}</label>
          <input
            :id="subjectId"
            ref="subjectRef"
            v-model="draft.subject"
            type="text"
            maxlength="998"
            autocomplete="off"
            class="min-h-10 min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 text-sm text-gray-900 focus:border-primary-500 focus:ring-2 focus:ring-primary-500/30 focus:outline-none dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
          >
        </div>
      </div>

      <UiAlert v-if="problem" color="red" icon="mdi:alert-circle-outline" class="mx-4 my-2" role="alert">
        {{ problem }}
      </UiAlert>

      <!-- OpenPGP: who has no key, and what is not encrypted -->
      <UiAlert v-if="protection.encrypt && security.missing.length" color="amber" icon="mdi:key-alert-outline" class="mx-4 my-2" data-testid="pgp-missing">
        <div class="flex flex-wrap items-center gap-2">
          <span class="min-w-0 flex-1">{{ $t(smime ? 'smime.compose.missing' : 'pgp.compose.missing', { list: security.missing.join(', ') }, security.missing.length) }}</span>
          <UiButton v-if="canLookup && !smime" size="xs" variant="outline" color="gray" :loading="compose.lookingUp.value" @click="lookupKeys">
            {{ $t('pgp.compose.lookUp') }}
          </UiButton>
          <UiButton size="xs" variant="ghost" color="gray" @click="compose.setEncrypt(false)">{{ $t('pgp.compose.dontEncrypt') }}</UiButton>
        </div>
      </UiAlert>
      <p v-else-if="protection.encrypt" class="mx-4 my-1 flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400" data-testid="pgp-encrypting">
        <UiIcon name="mdi:lock-outline" class="size-3.5 shrink-0 text-green-600 dark:text-green-400" aria-hidden="true" />
        {{ $t(smime ? 'smime.compose.encrypting' : 'pgp.compose.encrypting') }}
      </p>

      <MailEditor
        ref="editorRef"
        v-model="draft.html"
        class="border-t border-gray-100 dark:border-gray-800 [&_.ProseMirror]:min-h-48"
        :label="$t('compose.body')"
        :placeholder="$t('compose.placeholder')"
        @submit="onSend()"
      />

      <!-- Signature: kept apart from the text, so changing identity changes it. -->
      <div v-if="identity.signature?.trim()" class="px-4 pb-2">
        <div class="flex items-start gap-3 rounded-lg border border-dashed border-gray-200 px-3 py-2 dark:border-gray-700">
          <p
            class="min-w-0 flex-1 text-sm whitespace-pre-line"
            :class="draft.includeSignature ? 'text-gray-600 dark:text-gray-300' : 'text-gray-400 line-through dark:text-gray-600'"
          >
            {{ identity.signature.trim() }}
          </p>
          <UiToggle
            :model-value="draft.includeSignature"
            size="sm"
            :aria-label="$t('compose.includeSignature')"
            @update:model-value="draft.includeSignature = $event"
          />
        </div>
      </div>

      <!-- The quoted original, outside the editor (see app/mail/compose.js). -->
      <div v-if="draft.quote" class="px-4 pb-3">
        <div class="flex flex-wrap items-center gap-2">
          <UiButton variant="outline" color="gray" size="xs" :aria-expanded="quoteOpen ? 'true' : 'false'" @click="quoteOpen = !quoteOpen">
            <UiIcon name="mdi:dots-horizontal" class="size-4" />
            {{ quoteOpen ? $t('compose.hideQuote') : draft.quote.kind === 'forward' ? $t('compose.showForwarded') : $t('compose.showQuote') }}
          </UiButton>
          <UiButton variant="ghost" color="gray" size="xs" @click="draft.quote = null">
            {{ draft.quote.kind === 'forward' ? $t('compose.removeForwarded') : $t('compose.removeQuote') }}
          </UiButton>
        </div>
        <div v-if="quoteOpen" class="mt-2 overflow-hidden rounded-lg border border-gray-200 bg-white dark:border-gray-700">
          <MailHtmlFrame :html="draft.quote.html" :title="$t('compose.quotedText')" />
        </div>
      </div>

      <!-- Attachments -->
      <div v-if="draft.attachments.length" class="px-4 pb-3">
        <h3 class="sr-only">{{ $t('compose.attachments') }}</h3>
        <ul class="flex flex-wrap gap-2">
          <li
            v-for="file in draft.attachments"
            :key="file.id"
            class="flex max-w-64 items-center gap-2 rounded-lg border border-gray-200 bg-gray-50 py-1.5 pr-1 pl-2.5 dark:border-gray-700 dark:bg-gray-800"
          >
            <UiIcon name="mdi:paperclip" class="size-4 shrink-0 text-gray-400" aria-hidden="true" />
            <span class="min-w-0">
              <span class="block truncate text-sm text-gray-800 dark:text-gray-200">{{ file.filename }}</span>
              <span class="block text-xs text-gray-500 dark:text-gray-400">{{ formatSize(file.size, { locale }) }}</span>
            </span>
            <UiButton
              variant="ghost"
              color="gray"
              size="xs"
              icon-only
              :aria-label="$t('compose.removeAttachment', { name: file.filename })"
              @click="compose.removeAttachment(file.id)"
            >
              <UiIcon name="mdi:close" class="size-4" />
            </UiButton>
          </li>
        </ul>
      </div>

      <div
        v-if="dropping"
        class="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-primary-400 bg-primary-50/90 text-sm font-medium text-primary-700 dark:bg-primary-500/15 dark:text-primary-200"
      >
        {{ $t('compose.dropFiles') }}
      </div>
    </div>

    <footer class="flex shrink-0 items-center gap-2 border-t border-gray-200 px-3 py-2 dark:border-gray-800">
      <UiTooltip :text="`${$t('compose.send')} (${modLabel}↵)`" position="top">
        <UiButton type="submit" size="sm" :aria-keyshortcuts="`${modKey}+Enter`">
          <UiIcon name="mdi:send" class="size-4" />
          {{ $t('compose.send') }}
        </UiButton>
      </UiTooltip>
      <UiTooltip :text="$t('compose.attach')" position="top">
        <UiButton variant="ghost" color="gray" size="sm" icon-only :aria-label="$t('compose.attach')" @click="fileRef?.click()">
          <UiIcon name="mdi:paperclip" class="size-5" />
        </UiButton>
      </UiTooltip>
      <input ref="fileRef" type="file" multiple class="hidden" tabindex="-1" aria-hidden="true" @change="onFiles" >
      <template v-if="security.ownKey">
        <!-- OpenPGP or S/MIME, when you have both for this address -->
        <UiTooltip v-if="security.available.length > 1" :text="$t('security.switchTo', { name: $t(`security.technology.${smime ? 'pgp' : 'smime'}`) })" position="top">
          <UiButton
            variant="ghost"
            color="gray"
            size="sm"
            :aria-label="$t('security.technologyLabel', { name: $t(`security.technology.${protection.technology}`) })"
            data-testid="security-technology"
            @click="compose.setTechnology(smime ? 'pgp' : 'smime')"
          >
            <span class="text-xs font-semibold">{{ $t(`security.technology.${protection.technology}`) }}</span>
          </UiButton>
        </UiTooltip>
        <UiTooltip :text="protection.encrypt ? $t('pgp.compose.encryptOn') : $t('pgp.compose.encryptOff')" position="top">
          <UiButton
            variant="ghost"
            :color="protection.encrypt ? 'primary' : 'gray'"
            size="sm"
            icon-only
            :aria-label="$t('pgp.compose.encrypt')"
            :aria-pressed="protection.encrypt ? 'true' : 'false'"
            data-testid="pgp-encrypt"
            @click="compose.setEncrypt(!protection.encrypt)"
          >
            <UiIcon :name="protection.encrypt ? 'mdi:lock-outline' : 'mdi:lock-open-variant-outline'" class="size-5" />
          </UiButton>
        </UiTooltip>
        <UiTooltip :text="protection.sign ? $t('pgp.compose.signOn') : $t('pgp.compose.signOff')" position="top">
          <UiButton
            variant="ghost"
            :color="protection.sign ? 'primary' : 'gray'"
            size="sm"
            icon-only
            :aria-label="$t('pgp.compose.sign')"
            :aria-pressed="protection.sign ? 'true' : 'false'"
            data-testid="pgp-sign"
            @click="compose.setSign(!protection.sign)"
          >
            <UiIcon :name="protection.sign ? 'mdi:check-decagram-outline' : 'mdi:decagram-outline'" class="size-5" />
          </UiButton>
        </UiTooltip>
      </template>
      <span class="min-w-0 flex-1 truncate text-xs text-gray-500 dark:text-gray-400" role="status">
        {{ savedLabel }}
      </span>
      <UiTooltip :text="$t('compose.discard')" position="top">
        <UiButton variant="ghost" color="gray" size="sm" icon-only :aria-label="$t('compose.discard')" @click="compose.discard()">
          <UiIcon name="mdi:delete-outline" class="size-5" />
        </UiButton>
      </UiTooltip>
    </footer>

    <UiPrompt
      :show="warnings.length > 0"
      icon="mdi:alert-outline"
      confirm-color="primary"
      :title="$t('compose.warnings.title')"
      :confirm-label="$t('compose.warnings.sendAnyway')"
      :cancel-label="$t('compose.warnings.back')"
      @close="warnings = []"
      @confirm="sendAnyway"
    >
      <ul class="list-disc space-y-1 pl-5">
        <li v-for="w in warnings" :key="w">{{ $t(`compose.warnings.${w}`) }}</li>
      </ul>
    </UiPrompt>
  </form>
</template>

<script setup>
/**
 * MailComposer — the form for writing a message: From, To, Cc, Bcc,
 * Subject, the text, the signature, the quoted original and attachments.
 *
 * It edits the open draft of useCompose() (injected as `compose`), which
 * saves as you type; closing keeps the draft, the bin icon discards it (with
 * Undo). Cmd/Ctrl+Enter sends. Files can be dropped anywhere on the form.
 *
 * Keyboard shortcuts of the mail list are off inside it (`data-shortcuts`).
 *
 * @slot window-controls — Extra header buttons (minimise, expand) from the window.
 */
import { identityOf } from '~/mail/drafts.js'
import { formatSize } from '~/utils/format.js'

const props = defineProps({
  /** The heading's id, for the window's aria-labelledby. */
  titleId: { type: String, required: true },
  /** `[{ account, ... }]`: accounts that can send. */
  accounts: { type: Array, required: true },
})

const compose = inject('compose')
const { t, locale } = useI18n()
const draft = computed(() => compose.current.value)

const isMac = import.meta.client && /Mac|iPhone|iPad/.test(navigator.platform)
const modLabel = isMac ? '⌘' : 'Ctrl+'
const modKey = isMac ? 'Meta' : 'Control'

const account = computed(() => props.accounts.find((a) => a.id === draft.value?.accountId) ?? null)
const identity = computed(() => identityOf(account.value, draft.value?.identityId))

const title = computed(() => {
  const d = draft.value
  if (!d) return ''
  if (d.subject.trim()) return d.subject
  return t(`compose.title.${d.mode ?? 'new'}`)
})

// ── From ──
const fromId = useId()
const fromOptions = computed(() =>
  props.accounts.flatMap((a) => {
    const list = a.identities?.length ? a.identities : [identityOf(a)]
    return list.map((i) => ({
      value: `${a.id}|${i.id ?? ''}`,
      label: i.name ? `${i.name} <${i.email}>` : i.email,
      group: props.accounts.length > 1 ? a.name : undefined,
    }))
  }),
)
const fromValue = computed(() => `${draft.value?.accountId}|${identity.value?.id ?? ''}`)
function onFrom(value) {
  const [accountId, identityId] = String(value).split('|')
  compose.setFrom(accountId, identityId || null)
}

// ── OpenPGP ──
const security = computed(() => compose.security.value)
const protection = computed(() => compose.effective.value)
const smime = computed(() => protection.value.technology === 'smime')
const pgp = useEncryption()
const canLookup = pgp.canLookup()
const toast = useToast()

async function lookupKeys() {
  const wanted = security.value.missing.length
  const found = await compose.lookupMissing()
  if (found < wanted) toast.show(t('pgp.compose.notFound', { count: wanted - found }, wanted - found), { icon: 'mdi:key-alert-outline' })
}

// ── Fields ──
const subjectId = useId()
const toRef = ref(null)
const ccRef = ref(null)
const bccRef = ref(null)
const subjectRef = ref(null)
const editorRef = ref(null)
const scrollRef = ref(null)
const openCc = ref(false)
const openBcc = ref(false)
const showCc = computed(() => openCc.value || (draft.value?.cc.length ?? 0) > 0)
const showBcc = computed(() => openBcc.value || (draft.value?.bcc.length ?? 0) > 0)
const quoteOpen = ref(false)
/** Why the last Send did not go (an error message), and what to confirm. */
const problem = ref('')
const warnings = ref([])

function reveal(which) {
  if (which === 'cc') openCc.value = true
  else openBcc.value = true
  nextTick(() => (which === 'cc' ? ccRef : bccRef).value?.focus())
}

// A newly opened draft: reset the toggles and put the cursor where the work is.
watch(
  () => draft.value?.id,
  (id) => {
    if (!id) return
    openCc.value = false
    openBcc.value = false
    quoteOpen.value = false
    problem.value = ''
    nextTick(() => {
      const d = draft.value
      if (!d) return
      if (!d.to.length) toRef.value?.focus()
      else if (!d.subject.trim()) subjectRef.value?.focus()
      else editorRef.value?.focus('start')
    })
  },
  { immediate: true },
)

// ── Saved status ──
const now = useNow({ scheduler: (update) => useIntervalFn(update, 15_000) })
const savedLabel = computed(() => {
  const at = draft.value?.serverSavedAt
  if (!at) return ''
  const minutes = Math.floor((now.value.getTime() - at) / 60_000)
  return minutes < 1 ? t('compose.savedJustNow') : t('compose.savedMinutesAgo', { count: minutes }, minutes)
})

// ── Attachments ──
const fileRef = ref(null)
const dropping = ref(false)

function onFiles(event) {
  compose.addFiles([...(event.target.files ?? [])])
  event.target.value = ''
}

const hasFiles = (event) => [...(event.dataTransfer?.types ?? [])].includes('Files')

function onDragOver(event) {
  if (!hasFiles(event)) return
  event.preventDefault()
  dropping.value = true
}

function onDrop(event) {
  dropping.value = false
  if (!hasFiles(event)) return
  event.preventDefault()
  compose.addFiles([...event.dataTransfer.files])
}

// ── Sending ──
async function onSend(force = false) {
  problem.value = ''
  const result = await compose.send({ text: editorRef.value?.text() ?? '', force })
  if (result.sent) return
  if (result.errors?.length) {
    const first = result.errors[0]
    problem.value =
      first === 'invalidRecipients' || first === 'missingKeys' || first === 'missingCertificates'
        ? t(`compose.errors.${first}`, { list: result.invalid.join(', ') })
        : t(`compose.errors.${first}`)
    scrollRef.value?.scrollTo({ top: 0, behavior: 'smooth' })
    if (first === 'noRecipients') toRef.value?.focus()
    return
  }
  if (result.warnings?.length) warnings.value = result.warnings
}

function sendAnyway() {
  warnings.value = []
  onSend(true)
}

function onKeydown(event) {
  // The editor handles its own Cmd/Ctrl+Enter (and prevents the default).
  if (event.defaultPrevented) return
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    onSend()
  }
}
</script>
