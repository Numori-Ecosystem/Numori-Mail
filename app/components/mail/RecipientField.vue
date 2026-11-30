<template>
  <div class="flex items-start gap-2 px-4 py-1">
    <label :for="inputId" class="w-14 shrink-0 pt-2.5 text-sm text-gray-500 dark:text-gray-400">{{ label }}</label>
    <UiChipsInput
      :id="inputId"
      class="min-w-0 flex-1"
      :model-value="modelValue"
      :label="label"
      :parse="parseAddressInput"
      :validate="(chip) => isValidAddress(chip.address)"
      :suggest="suggest"
      :chip-label="(chip) => chip.name || chip.address"
      :chip-detail="(chip) => chip.address"
      :chip-key="(chip) => chip.address"
      :remove-label="$t('compose.removeRecipient')"
      :invalid-label="$t('compose.invalidAddress')"
      inputmode="email"
      @update:model-value="emit('update:modelValue', $event)"
    >
      <template #suggestion="{ item }">
        <span class="flex min-w-0 items-center gap-2">
          <UiAvatar size="xs" color="gray" :initials="initialsOf(item)" :alt="''" />
          <span class="min-w-0">
            <span class="block truncate text-sm text-gray-900 dark:text-gray-100">{{ item.name || item.address }}</span>
            <span v-if="item.name" class="block truncate text-xs text-gray-500 dark:text-gray-400">{{ item.address }}</span>
          </span>
        </span>
      </template>
    </UiChipsInput>
    <slot />
  </div>
</template>

<script setup>
/**
 * MailRecipientField — one recipient line of the composer (To, Cc or Bcc):
 * a label and a chips field with address suggestions.
 *
 * @emits {object[]} update:modelValue — The recipients changed.
 * @slot default — Buttons at the end of the line (Cc / Bcc toggles).
 */
import { isValidAddress, parseAddressInput } from '~/mail/compose.js'
import { initialsOf } from '~/utils/address.js'

defineProps({
  modelValue: { type: Array, required: true },
  label: { type: String, required: true },
  /** `(text) => Promise<Array<{ name, address }>>` */
  suggest: { type: Function, default: null },
})
const emit = defineEmits(['update:modelValue'])
const inputId = useId()

defineExpose({ focus: () => document.getElementById(inputId)?.focus() })
</script>
