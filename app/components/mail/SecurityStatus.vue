<template>
  <div v-if="security" class="space-y-2" data-testid="pgp-status">
    <!-- Could not be opened -->
    <UiAlert v-if="security.problem" :color="security.problem === 'failed' ? 'red' : 'amber'" icon="mdi:lock-outline" role="status">
      <div class="flex flex-wrap items-center gap-3">
        <span class="min-w-0 flex-1">{{ $t(`pgp.read.${security.problem}`) }}</span>
        <UiButton v-if="security.problem === 'locked'" size="xs" variant="outline" color="gray" @click="emit('unlock')">
          {{ $t('pgp.unlock.action') }}
        </UiButton>
      </div>
    </UiAlert>

    <div v-else class="flex flex-wrap items-center gap-2 text-sm" role="status">
      <UiBadge v-if="security.encrypted" color="green" icon="mdi:lock-outline">{{ $t('pgp.read.encrypted') }}</UiBadge>
      <template v-if="signature">
        <UiTooltip v-if="signature.fingerprint" :text="formatFingerprint(signature.fingerprint)" position="bottom">
          <UiBadge :color="signatureColor" :icon="signatureIcon">{{ signatureLabel }}</UiBadge>
        </UiTooltip>
        <UiBadge v-else :color="signatureColor" :icon="signatureIcon">{{ signatureLabel }}</UiBadge>
        <span v-if="signatureNote" class="text-xs text-gray-500 dark:text-gray-400">{{ signatureNote }}</span>
        <UiButton
          v-if="signature.status === 'unknown' && canLookup"
          size="xs"
          variant="ghost"
          color="gray"
          :loading="lookingUp"
          @click="emit('lookup')"
        >
          {{ $t('pgp.read.lookUp') }}
        </UiButton>
      </template>
      <span v-else-if="security.encrypted" class="text-xs text-gray-500 dark:text-gray-400">{{ $t('pgp.read.notSigned') }}</span>
    </div>
  </div>
</template>

<script setup>
/**
 * MailSecurityStatus — what OpenPGP found in the open message: encrypted or
 * not, and whose signature it carries and whether it holds. Shown above the
 * message body; nothing for an ordinary message.
 *
 * @emits {void} unlock — Ask for the passphrase of the key it was encrypted to.
 * @emits {void} lookup — Look the sender's key up online.
 */
import { formatFingerprint, userIdLabel } from '~/utils/pgp.js'

const props = defineProps({
  /** useMessageView `security`. */
  security: { type: Object, default: null },
  canLookup: { type: Boolean, default: false },
  lookingUp: { type: Boolean, default: false },
})
const emit = defineEmits(['unlock', 'lookup'])
const { t } = useI18n()

const signature = computed(() => props.security?.signature ?? null)

const signatureColor = computed(() => {
  const s = signature.value
  if (!s) return 'gray'
  if (s.status === 'good') return s.matchesSender ? 'green' : 'amber'
  if (s.status === 'bad') return 'red'
  if (s.status === 'invalid') return 'amber'
  return 'gray'
})

const signatureIcon = computed(() =>
  signature.value?.status === 'good' && signature.value.matchesSender
    ? 'mdi:check-decagram-outline'
    : signature.value?.status === 'bad'
      ? 'mdi:alert-decagram-outline'
      : 'mdi:decagram-outline',
)

const signatureLabel = computed(() => {
  const s = signature.value
  if (!s) return ''
  if (s.status === 'good') return t('pgp.read.signedBy', { signer: userIdLabel(s.signer) ?? s.keyId })
  return t(`pgp.read.signature.${s.status}`)
})

const signatureNote = computed(() => {
  const s = signature.value
  if (!s) return ''
  if (s.status === 'good' && !s.matchesSender) return t('pgp.read.notSender')
  if (s.status === 'unknown' && s.keyId) return t('pgp.read.keyId', { id: s.keyId.toUpperCase() })
  return ''
})
</script>
