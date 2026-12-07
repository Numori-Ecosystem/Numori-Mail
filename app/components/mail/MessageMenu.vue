<template>
  <UiPopup :show="show" :x="x" :y="y" width="w-60" panel-z="z-[60]" backdrop-z="z-[55]" @close="close">
    <div ref="menuRef" role="menu" :aria-label="$t('actions.menuLabel')" class="py-0.5" @keydown="onKeydown">
      <template v-if="!choosingFolder">
        <template v-for="item in items" :key="item.type">
          <UiDropdownItem
            role="menuitem"
            :icon="item.icon"
            :label="item.label"
            :shortcut="item.shortcut"
            :color="item.danger ? 'red' : undefined"
            @click="pick(item.type)"
          />
          <div v-if="item.divider" class="my-1 border-t border-gray-100 dark:border-gray-700" role="separator" />
        </template>
        <UiDropdownItem
          v-if="folders.length"
          role="menuitem"
          icon="mdi:folder-move-outline"
          :label="$t('actions.moveTo')"
          shortcut="V"
          @click="choosingFolder = true"
        />
      </template>
      <template v-else>
        <UiDropdownItem role="menuitem" icon="mdi:arrow-left" :label="$t('actions.back')" @click="choosingFolder = false" />
        <div class="my-1 border-t border-gray-100 dark:border-gray-700" />
        <div class="max-h-72 overflow-y-auto">
          <UiDropdownItem
            v-for="folder in folders"
            :key="folder.id"
            role="menuitem"
            :icon="folder.icon"
            :label="folder.label"
            @click="emit('move', folder)"
          />
        </div>
      </template>
    </div>
  </UiPopup>
</template>

<script setup>
/**
 * MailMessageMenu — the right-click menu for one or more messages, and the
 * folder picker behind "Move to…" (which the V shortcut opens directly).
 *
 * Offers what makes sense where the messages are: no "Archive" in Archive, "Not
 * junk" instead of "Junk" in Junk, "Delete permanently" in Bin.
 *
 * @emits {string} action — An action was chosen (its type, see app/mail/actions.js).
 * @emits {object} move — A destination folder was chosen (`{ id, label }`).
 * @emits {void} close
 */
const props = defineProps({
  show: { type: Boolean, default: false },
  x: { type: Number, default: 0 },
  y: { type: Number, default: 0 },
  /** The messages the menu acts on. */
  messages: { type: Array, default: () => [] },
  /** Roles of the folders those messages are in. */
  roles: { type: Array, default: () => [] },
  /** Destination folders (one account only), `{ id, label, icon }`. */
  folders: { type: Array, default: () => [] },
  /** Open straight at the folder picker. */
  startWithFolders: { type: Boolean, default: false },
  /** What the messages' accounts can do: `{ archive, junk, move }`. */
  can: { type: Object, default: () => ({ archive: true, junk: true, move: true }) },
})

const emit = defineEmits(['action', 'move', 'close'])
const { t } = useI18n()

const choosingFolder = ref(false)
const menuRef = ref(null)

watch(
  () => props.show,
  (open) => {
    if (!open) return
    choosingFolder.value = props.startWithFolders
    nextTick(() => menuRef.value?.querySelector('button')?.focus())
  },
)
watch(choosingFolder, () => nextTick(() => menuRef.value?.querySelector('button')?.focus()))

const items = computed(() => {
  const anyUnread = props.messages.some((m) => m.unread)
  const allFlagged = props.messages.length > 0 && props.messages.every((m) => m.flagged)
  const inRole = (role) => props.roles.length > 0 && props.roles.every((r) => r === role)
  const respond =
    props.messages.length !== 1
      ? []
      : inRole('drafts')
        ? [{ type: 'edit', icon: 'mdi:pencil-outline', shortcut: '↵' }]
        : [
            { type: 'reply', icon: 'mdi:reply', shortcut: 'R' },
            { type: 'replyAll', icon: 'mdi:reply-all', shortcut: 'A' },
            { type: 'forward', icon: 'mdi:share', shortcut: 'F', divider: true },
          ]
  const list = [
    ...respond,
    anyUnread
      ? { type: 'read', icon: 'mdi:email-open-outline', shortcut: 'U' }
      : { type: 'unread', icon: 'mdi:email-mark-as-unread', shortcut: 'U' },
    allFlagged ? { type: 'unflag', icon: 'mdi:flag-outline', shortcut: 'S' } : { type: 'flag', icon: 'mdi:flag', shortcut: 'S' },
  ]
  if (!inRole('archive') && props.can.archive) list.push({ type: 'archive', icon: 'mdi:archive-outline', shortcut: 'E' })
  if (inRole('junk')) list.push({ type: 'notJunk', icon: 'mdi:inbox-arrow-down-outline', shortcut: '!' })
  else if (props.can.junk) list.push({ type: 'junk', icon: 'mdi:alert-octagon-outline', shortcut: '!' })
  if (props.messages.length === 1) list.push({ type: 'save', icon: 'mdi:content-save-outline' })
  if (inRole('trash')) list.push({ type: 'destroy', icon: 'mdi:delete-forever-outline', shortcut: '⌫', danger: true })
  else list.push({ type: 'trash', icon: 'mdi:delete-outline', shortcut: '⌫', danger: true })
  return list.map((item) => ({ ...item, label: t(`actions.verb.${item.type}`) }))
})

function pick(type) {
  emit('action', type)
}

function close() {
  emit('close')
}

/** Up and Down move between items, Escape closes. */
function onKeydown(event) {
  const buttons = [...(menuRef.value?.querySelectorAll('button') ?? [])]
  const index = buttons.indexOf(document.activeElement)
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const step = event.key === 'ArrowDown' ? 1 : -1
    buttons[(index + step + buttons.length) % buttons.length]?.focus()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    if (choosingFolder.value && !props.startWithFolders) choosingFolder.value = false
    else close()
  }
}
</script>
