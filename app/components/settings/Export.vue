<template>
  <div class="p-5 md:p-8">
    <div class="mx-auto max-w-2xl">
      <SettingsSectionHeader icon="mdi:export-variant" :title="$t('settings.sections.export.label')" :description="$t('settings.export.description')" />

      <UiAlert v-if="!accounts.length" color="blue" icon="mdi:information-outline">{{ $t('settings.export.noAccounts') }}</UiAlert>
      <form v-else class="space-y-4" novalidate data-testid="export-form" @submit.prevent="start">
        <UiFormField :label="$t('settings.export.account')">
          <UiSelect v-model="accountId" :options="accountOptions" :disabled="running" :aria-label="$t('settings.export.account')" />
        </UiFormField>
        <UiFormField :label="$t('settings.export.folder')">
          <UiSelect v-model="folderId" :options="folderOptions" :disabled="running || !folderOptions.length" :aria-label="$t('settings.export.folder')" />
        </UiFormField>

        <div v-if="running" class="space-y-2" role="status" aria-live="polite">
          <UiProgressBar :current="progress.done" :total="progress.total || 1" :label="$t('settings.export.progressLabel')" />
          <p class="text-xs text-gray-500 dark:text-gray-400">
            {{ progress.total ? $t('settings.export.progress', { done: progress.done, total: progress.total }) : $t('settings.export.listing') }}
          </p>
        </div>
        <UiAlert v-if="problem" color="red" icon="mdi:alert-circle-outline" role="alert">{{ problem }}</UiAlert>

        <div class="flex gap-2">
          <UiButton v-if="!running" type="submit" :disabled="!folderId">
            <UiIcon name="mdi:export-variant" class="size-4" />
            {{ $t('settings.export.start') }}
          </UiButton>
          <UiButton v-else variant="outline" color="gray" @click="cancel">{{ $t('settings.export.cancel') }}</UiButton>
        </div>
      </form>

      <p class="mt-6 px-1 text-xs text-gray-500 dark:text-gray-400">{{ $t('settings.export.note') }}</p>
    </div>
  </div>
</template>

<script setup>
/**
 * SettingsExport — save a whole folder as an mbox file, which Thunderbird,
 * Apple Mail and most other mail programs import. Every message is
 * included, also ones not yet downloaded to this device; they are fetched
 * from the server for the file and not kept. See app/mail/export.js.
 */
import db from '~/db.js'
import { exportFilename, exportFolder } from '~/mail/export.js'
import { saveFile } from '~/utils/saveFile.js'

const props = defineProps({
  accounts: { type: Array, required: true },
})
const { t } = useI18n()
const toast = useToast()
const sync = inject('sync', null)

const accountId = ref(props.accounts[0]?.id ?? null)
const folderId = ref(null)
const running = ref(false)
const progress = reactive({ done: 0, total: 0 })
const problem = ref('')
let controller = null

const accountOptions = computed(() => props.accounts.map((a) => ({ value: a.id, label: `${a.name} (${a.email})` })))
const { value: folders } = useLiveQuery(
  () => (accountId.value ? db.folders.where('accountId').equals(accountId.value).toArray() : []),
  [],
  accountId,
)
const folderOptions = computed(() =>
  [...folders.value]
    .sort((a, b) => (a.role === 'inbox' ? -1 : b.role === 'inbox' ? 1 : a.path.localeCompare(b.path)))
    .map((f) => ({ value: f.id, label: f.path.replaceAll(f.delimiter || '/', ' / ') })),
)
watch(folderOptions, (list) => {
  if (!list.some((o) => o.value === folderId.value)) folderId.value = list[0]?.value ?? null
})

const errorText = (error) => {
  const key = `errors.${error?.code}`
  const text = error?.code ? t(key) : ''
  return text && text !== key ? text : t('errors.generic')
}

async function start() {
  const folder = await db.folders.get(folderId.value)
  const engine = sync?.engine()
  if (!folder || !engine) return
  const account = props.accounts.find((a) => a.id === folder.accountId)
  running.value = true
  problem.value = ''
  progress.done = 0
  progress.total = 0
  controller = new AbortController()
  try {
    const runner = engine.runner(folder.accountId)
    const { blob, count, failed } = await exportFolder({
      db,
      folder,
      loadOlder: () => runner.loadOlder(folder.path, 500),
      fetchRaw: (message) => runner.run((transport) => transport.fetchRaw(folder.path, message.uid)),
      onProgress: ({ done, total }) => Object.assign(progress, { done, total }),
      signal: controller.signal,
    })
    const name = exportFilename(`${account?.name ?? 'mail'} - ${folder.path}`, 'mbox')
    await saveFile({ name, bytes: new Uint8Array(await blob.arrayBuffer()), title: t('settings.export.start') })
    toast.show(
      failed ? t('settings.export.doneWithFailures', { count, failed }) : t('settings.export.done', { count }, count),
      { type: failed ? 'warning' : 'success', icon: 'mdi:export-variant' },
    )
  } catch (error) {
    if (error?.name !== 'AbortError') problem.value = errorText(error)
  } finally {
    running.value = false
    controller = null
  }
}

function cancel() {
  controller?.abort()
}

onBeforeUnmount(cancel)
</script>
