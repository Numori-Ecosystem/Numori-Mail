<template>
  <section class="flex h-full min-h-0 flex-col bg-white dark:bg-gray-925" :aria-label="$t('reader.label')">
    <template v-if="message">
      <!-- dark:border-gray-700: on the gray-925 reader surface, gray-800 is the
           same colour as the background and the divider would vanish. -->
      <header class="shrink-0 border-b border-gray-200 px-4 py-4 sm:px-6 dark:border-gray-700">
        <div class="flex items-start gap-2">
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

      <div class="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div v-if="loading && !body" class="max-w-2xl space-y-3">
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
        <!-- Plain text for now; Task 6 replaces this with the sanitised,
             sandboxed HTML renderer. -->
        <div
          v-else-if="body?.text"
          class="max-w-2xl text-sm leading-relaxed whitespace-pre-wrap text-gray-800 select-text dark:text-gray-200"
        >{{ body.text }}</div>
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
  </section>
</template>

<script setup>
/**
 * MailReader — the reading pane: subject, sender, recipients, date and body.
 *
 * @emits {void} back — The back button was pressed (small screens).
 * @emits {void} retry — Try downloading the body again.
 */
import { displayName, initialsOf } from '~/utils/address.js'
import { formatFullDate } from '~/utils/format.js'
import { accountColorClasses } from '~/utils/accountColors.js'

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

const emit = defineEmits(['back', 'retry'])
const { t, locale } = useI18n()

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
