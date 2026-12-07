<template>
  <section class="flex h-full min-h-0 flex-col bg-white dark:bg-gray-925" :aria-label="$t('reader.label')">
    <template v-if="message">
      <!-- dark:border-gray-700: on the gray-925 reader surface, gray-800 is the
           same colour as the background and the divider would vanish. -->
      <header class="shrink-0 border-b border-gray-200 px-4 py-4 sm:px-6 dark:border-gray-700">
        <div v-if="showBack || $slots.actions" class="-mt-2 mb-2 flex items-center gap-2">
          <UiButton
            v-if="showBack"
            variant="ghost"
            color="gray"
            icon-only
            class="-ml-2 shrink-0"
            :aria-label="$t('reader.back')"
            @click="emit('back')"
          >
            <UiIcon name="mdi:arrow-left" class="size-5" />
          </UiButton>
          <span class="flex-1" />
          <slot name="actions" />
        </div>
        <div class="flex items-start gap-2">
          <h2 class="min-w-0 flex-1 text-lg font-semibold text-balance text-gray-900 dark:text-gray-50">
            {{ message.subject || $t('list.noSubject') }}
          </h2>
          <UiBadge v-if="account" color="gray" class="shrink-0">
            <span class="mr-1 inline-block size-1.5 rounded-full align-middle" :class="accountColorClasses(account.color).dot" aria-hidden="true" />
            {{ account.name }}
          </UiBadge>
        </div>

        <div class="mt-4 flex items-start gap-3">
          <UiAvatar color="gray" :initials="initialsOf(message.from)" :alt="displayName(message.from)" />
          <div class="min-w-0 flex-1 text-sm">
            <p class="truncate">
              <span class="font-semibold text-gray-900 dark:text-gray-100">{{ displayName(message.from) }}</span>
              <span v-if="message.from?.address" class="ml-1 text-gray-500 dark:text-gray-400">&lt;{{ message.from.address }}&gt;</span>
            </p>
            <dl class="mt-0.5 space-y-0.5 text-gray-500 dark:text-gray-400">
              <div v-if="message.to?.length" class="flex gap-1">
                <dt>{{ $t('reader.to') }}</dt>
                <dd class="min-w-0 truncate">{{ fullList(message.to) }}</dd>
              </div>
              <div v-if="message.cc?.length" class="flex gap-1">
                <dt>{{ $t('reader.cc') }}</dt>
                <dd class="min-w-0 truncate">{{ fullList(message.cc) }}</dd>
              </div>
            </dl>
          </div>
          <!-- Beside the sender from sm up; below it on phones, where it would
               otherwise squeeze the name down to a few letters. -->
          <time class="hidden shrink-0 text-xs text-gray-500 sm:block dark:text-gray-400" :datetime="new Date(message.date).toISOString()">
            {{ formatFullDate(message.date, { locale }) }}
          </time>
        </div>
        <time class="mt-2 block text-xs text-gray-500 sm:hidden dark:text-gray-400" :datetime="new Date(message.date).toISOString()">
          {{ formatFullDate(message.date, { locale }) }}
        </time>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto px-4 pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom,0px))] sm:px-6">
        <div v-if="(loading && !body) || view.parsing.value" class="max-w-2xl space-y-3">
          <UiSkeleton :lines="4" :label="$t('reader.loading')" />
          <UiSkeleton :lines="3" />
        </div>
        <UiAlert v-else-if="error && !body" color="amber" icon="mdi:alert-outline" class="max-w-2xl">
          <div class="flex flex-wrap items-center gap-3">
            <span class="flex-1">{{ errorMessage }}</span>
            <UiButton size="sm" variant="outline" color="gray" @click="emit('retry')">
              {{ $t('reader.retry') }}
            </UiButton>
          </div>
        </UiAlert>
        <template v-else-if="body">
          <div class="space-y-4">
            <!-- OpenPGP: encrypted, signed, or why it could not be opened -->
            <MailSecurityStatus
              :security="view.security.value"
              :can-lookup="view.canLookup"
              :looking-up="view.lookingUp.value"
              @unlock="view.unlock"
              @lookup="lookupSigner"
            />

            <!-- Remote content held back -->
            <div
              v-if="view.blockedRemote.value && !view.remoteAllowed.value"
              class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-600 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-300"
              role="status"
            >
              <UiIcon name="mdi:image-off-outline" class="size-4 shrink-0 text-gray-400" aria-hidden="true" />
              <span class="min-w-0 flex-1">{{ $t('reader.remoteBlocked') }}</span>
              <UiButton size="xs" variant="outline" color="gray" @click="view.allowOnce">
                {{ $t('reader.loadOnce') }}
              </UiButton>
              <UiButton v-if="message.from?.address" size="xs" variant="ghost" color="gray" @click="view.allowSender">
                {{ $t('reader.alwaysFrom', { sender: displayName(message.from) }) }}
              </UiButton>
            </div>
            <p v-else-if="view.senderAllowed.value" class="text-xs text-gray-500 dark:text-gray-400">
              {{ $t('reader.remoteAllowedFor', { sender: displayName(message.from) }) }}
              <button type="button" class="underline underline-offset-2 hover:text-gray-700 dark:hover:text-gray-200" @click="view.forgetSender">
                {{ $t('reader.stopLoading') }}
              </button>
            </p>

            <MailHtmlFrame
              v-if="view.html.value !== null"
              :key="`${message.id}:${view.remoteAllowed.value}`"
              :html="view.html.value"
              :allow-remote="view.remoteAllowed.value"
              :title="message.subject || $t('list.noSubject')"
              @link="onLink"
            />
            <MailTextBody v-else-if="view.blocks.value.length" :blocks="view.blocks.value" @link="onLink" />
            <p v-else-if="!view.security.value?.problem" class="text-sm text-gray-500 italic dark:text-gray-400">{{ $t('reader.emptyBody') }}</p>

            <MailAttachments :attachments="view.attachments.value" />
          </div>
        </template>
        <p v-else class="text-sm text-gray-500 dark:text-gray-400">{{ $t('reader.notDownloaded') }}</p>
      </div>
    </template>

    <UiEmptyState
      v-else
      class="m-auto"
      icon="mdi:email-outline"
      :title="$t('reader.empty.title')"
      :description="emptyDescription"
    />

    <UiPrompt
      :show="!!pendingLink"
      icon="mdi:shield-alert-outline"
      confirm-color="amber"
      :title="$t('reader.linkWarning.title')"
      :confirm-label="$t('reader.linkWarning.open')"
      :cancel-label="$t('reader.linkWarning.cancel')"
      @close="pendingLink = null"
      @confirm="confirmLink"
    >
      <i18n-t v-if="pendingLink" keypath="reader.linkWarning.body" tag="p">
        <template #shown><strong>{{ pendingLink.mismatch.shown }}</strong></template>
        <template #actual><strong>{{ pendingLink.mismatch.actual }}</strong></template>
      </i18n-t>
      <p v-if="pendingLink" class="mt-2 font-mono text-xs break-all text-gray-500">{{ pendingLink.href }}</p>
    </UiPrompt>
  </section>
</template>

<script setup>
/**
 * MailReader — the reading pane: subject, sender, recipients, date and body.
 *
 * @emits {void} back — The back button was pressed (small screens).
 * @emits {void} retry — Try downloading the body again.
 * @emits {string} mailto — A mailto: link was activated (the full URL).
 * @slot actions — Buttons for the open message, at the top right.
 */
import { displayName, initialsOf } from '~/utils/address.js'
import { formatFullDate } from '~/utils/format.js'
import { accountColorClasses } from '~/utils/accountColors.js'
import { linkMismatch } from '~/mail/mime/render.js'

const props = defineProps({
  message: { type: Object, default: null },
  body: { type: Object, default: null },
  /** The message's account, shown as a badge. */
  account: { type: Object, default: null },
  loading: { type: Boolean, default: false },
  /** Why the body could not be loaded (a MailError), if it could not. */
  error: { type: Object, default: null },
  /** Show a back button (single-pane layout). */
  showBack: { type: Boolean, default: false },
  emptyDescription: { type: String, default: '' },
})

const emit = defineEmits(['back', 'retry', 'mailto'])
const { t, locale } = useI18n()

const view = useMessageView({
  message: toRef(props, 'message'),
  body: toRef(props, 'body'),
})

// ── Links ──
// http(s) links open in the system browser; a link whose text names a
// different site from where it goes asks first. mailto: links start a message.
const pendingLink = ref(null)

function openExternal(href) {
  window.open(href, '_blank', 'noopener,noreferrer')
}

function onLink({ href, text }) {
  if (/^mailto:/i.test(href)) {
    emit('mailto', href)
    return
  }
  if (!/^https?:/i.test(href)) return
  const mismatch = linkMismatch(href, text)
  if (mismatch) pendingLink.value = { href, mismatch }
  else openExternal(href)
}

const toast = useToast()

async function lookupSigner() {
  const row = await view.lookupSigner()
  if (!row) toast.show(t('pgp.read.notFound'), { icon: 'mdi:key-remove' })
}

function confirmLink() {
  const href = pendingLink.value?.href
  pendingLink.value = null
  if (href) openExternal(href)
}

/** A translated explanation, chosen by error code. */
const errorMessage = computed(() => {
  const code = props.error?.code
  const key = `errors.${code}`
  const message = code ? t(key) : ''
  return message && message !== key ? message : t('errors.generic')
})

const fullList = (list) =>
  list.map((a) => (a.name ? `${displayName(a)} <${a.address}>` : a.address)).join(', ')
</script>
