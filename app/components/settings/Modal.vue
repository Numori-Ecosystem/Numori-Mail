<template>
  <UiModal
    :show="show"
    max-width="5xl"
    padding="md:p-4"
    panel-class="h-[100dvh] md:h-[85vh] rounded-none md:rounded-xl"
    labelledby="settings-title"
    @close="close"
  >
    <div class="flex h-full flex-col">
      <div class="flex shrink-0 items-center justify-between border-b border-gray-200 px-4 py-2.5 dark:border-gray-800">
        <div class="flex items-center gap-2">
          <UiButton
            v-if="isMobile && active"
            variant="ghost"
            color="gray"
            icon-only
            :aria-label="$t('settings.back')"
            @click="active = null"
          >
            <UiIcon name="mdi:arrow-left" class="size-5" />
          </UiButton>
          <h2 id="settings-title" class="text-sm font-semibold text-gray-900 dark:text-gray-100">
            {{ isMobile && active ? activeLabel : $t('settings.title') }}
          </h2>
        </div>
        <UiButton variant="ghost" color="gray" icon-only :aria-label="$t('settings.close')" @click="close">
          <UiIcon name="mdi:close" class="size-5" />
        </UiButton>
      </div>

      <div class="flex min-h-0 flex-1 overflow-hidden">
        <nav
          v-show="!isMobile || !active"
          class="flex h-full w-full shrink-0 flex-col border-gray-200 bg-gray-50 md:w-60 md:border-r dark:border-gray-800 dark:bg-gray-900"
          :aria-label="$t('settings.sectionsLabel')"
        >
          <div class="shrink-0 p-3 pb-2">
            <UiInput v-model="filter" :placeholder="$t('settings.search')" icon-left="mdi:magnify" clearable />
          </div>
          <ul class="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
            <li v-for="item in filtered" :key="item.id">
              <button
                type="button"
                class="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors"
                :class="
                  active === item.id
                    ? 'bg-primary-50 font-medium text-primary-700 dark:bg-gray-800 dark:text-primary-400'
                    : 'text-gray-700 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-850'
                "
                :aria-current="active === item.id ? 'page' : undefined"
                @click="open(item.id)"
              >
                <UiIcon :name="item.icon" class="size-5 shrink-0 opacity-70" aria-hidden="true" />
                <span class="min-w-0">
                  <span class="block truncate">{{ item.label }}</span>
                  <span class="mt-0.5 block truncate text-xs" :class="active === item.id ? 'text-gray-600 dark:text-gray-400' : 'text-gray-500 dark:text-gray-400'">{{ item.description }}</span>
                </span>
              </button>
            </li>
            <li v-if="!filtered.length" class="px-3 py-6 text-center text-sm text-gray-500 dark:text-gray-400">
              {{ $t('settings.noResults', { query: filter }) }}
            </li>
          </ul>
        </nav>

        <div v-show="!isMobile || active" ref="panelRef" class="min-w-0 flex-1 overflow-x-hidden overflow-y-auto bg-white dark:bg-gray-925">
          <SettingsNumoriAccount v-if="active === 'numori'" @sign-in="emit('sign-in', $event)" />
          <SettingsGeneral v-else-if="active === 'general'" @show-shortcuts="emit('show-shortcuts')" />
          <SettingsNotifications v-else-if="active === 'notifications'" :accounts="accounts" />
          <SettingsReading v-else-if="active === 'reading'" />
          <SettingsWriting v-else-if="active === 'writing'" />
          <SettingsEncryption v-else-if="active === 'encryption'" :accounts="accounts" />
          <SettingsExport v-else-if="active === 'export'" :accounts="accounts" />
          <SettingsAccounts
            v-else-if="active === 'accounts'"
            :accounts="accounts"
            :statuses="statuses"
            @add-account="emit('add-account')"
          />
          <SettingsAbout v-else-if="active === 'about'" />
        </div>
      </div>
    </div>
  </UiModal>
</template>

<script setup>
/**
 * SettingsModal — every setting, by section, as in Numori Notes: a list of
 * sections (searchable) beside the open one; on phones the list and the
 * section take turns, and Back returns to the list.
 *
 * @emits {void} add-account — Open the account setup dialog.
 * @emits {'login' | 'register'} sign-in — Open the Numori account sign-in dialog.
 * @emits {void} show-shortcuts
 * @emits {void} close
 */
const props = defineProps({
  show: { type: Boolean, default: false },
  /** Open at this section. */
  section: { type: String, default: null },
  accounts: { type: Array, required: true },
  statuses: { type: Object, default: () => ({}) },
})
const emit = defineEmits(['add-account', 'show-shortcuts', 'sign-in', 'close'])
const { t } = useI18n()

const isMobile = useMediaQuery('(max-width: 47.99rem)')
const active = ref(null)
const filter = ref('')
const panelRef = ref(null)

const sections = computed(() => [
  { id: 'numori', icon: 'mdi:account-circle-outline', keywords: 'numori account sign in register password sync plan google sessions devices delete' },
  { id: 'general', icon: 'mdi:tune-variant', keywords: 'theme dark light appearance default mail app mailto shortcuts keyboard' },
  { id: 'accounts', icon: 'mdi:account-multiple-outline', keywords: 'account identity alias signature password server remove colour name' },
  { id: 'notifications', icon: 'mdi:bell-outline', keywords: 'notifications alerts new mail lock screen preview sound badge' },
  { id: 'reading', icon: 'mdi:email-open-outline', keywords: 'read mark remote images content privacy tracking senders' },
  { id: 'writing', icon: 'mdi:pencil-outline', keywords: 'send undo delay attachment check compose' },
  { id: 'encryption', icon: 'mdi:lock-outline', keywords: 'encryption openpgp pgp gpg gnupg key keys sign signature encrypt autocrypt wkd passphrase public private import export s/mime smime certificate p12 pfx authority' },
  { id: 'export', icon: 'mdi:export-variant', keywords: 'export backup mbox eml save download folder archive thunderbird' },
  { id: 'about', icon: 'mdi:information-outline', keywords: 'version licence about privacy' },
].map((s) => ({ ...s, label: t(`settings.sections.${s.id}.label`), description: t(`settings.sections.${s.id}.description`) })))

const filtered = computed(() => {
  const q = filter.value.trim().toLowerCase()
  if (!q) return sections.value
  return sections.value.filter((s) => `${s.label} ${s.description} ${s.keywords}`.toLowerCase().includes(q))
})
watch(filtered, (list) => {
  if (filter.value && list.length === 1) active.value = list[0].id
})

const activeLabel = computed(() => sections.value.find((s) => s.id === active.value)?.label ?? '')

function open(id) {
  active.value = id
  filter.value = ''
  nextTick(() => panelRef.value?.scrollTo({ top: 0 }))
}

watch(
  () => props.show,
  (shown) => {
    if (!shown) return
    filter.value = ''
    active.value = props.section ?? (isMobile.value ? null : 'general')
  },
  { immediate: true },
)

// Android back: inside a section, return to the list first.
const { register, unregister } = useBackButton()
let backId = null
watch(
  () => props.show,
  (shown) => {
    if (shown && backId === null) {
      backId = register(() => {
        if (props.show && isMobile.value && active.value) {
          active.value = null
          return true
        }
        return false
      }, 10)
    } else if (!shown && backId !== null) {
      unregister(backId)
      backId = null
    }
  },
)

function close() {
  emit('close')
}
</script>
