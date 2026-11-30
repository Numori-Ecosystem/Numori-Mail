/**
 * Keyboard shortcuts, in the spirit of numori-notes/composables/useKeyboardShortcuts.js.
 *
 * Single keys, as most mail clients use them, so triage is one hand on the
 * keyboard. They never fire while typing (inputs, editors, contenteditable)
 * or while a dialog is open, and modifier combinations are left to the
 * system except Cmd/Ctrl+Z, which undoes the last action.
 *
 * The list of shortcuts is exported so the help screen shows exactly what
 * is bound.
 */

/** Shortcut → command. Keys as `KeyboardEvent.key`. */
export const SHORTCUTS = [
  { keys: ['j', '↓'], command: 'next', group: 'navigate' },
  { keys: ['k', '↑'], command: 'previous', group: 'navigate' },
  { keys: ['Enter'], command: 'open', group: 'navigate' },
  { keys: ['g', 'i'], command: 'goInbox', group: 'navigate', sequence: true },
  { keys: ['/'], command: 'search', group: 'navigate' },
  { keys: ['x'], command: 'toggleCheck', group: 'select' },
  { keys: ['Shift', '↓'], command: 'extend', group: 'select', chord: true },
  { keys: ['⌘', 'A'], command: 'selectAll', group: 'select', chord: true },
  { keys: ['Esc'], command: 'clearSelection', group: 'select' },
  { keys: ['e'], command: 'archive', group: 'act' },
  { keys: ['#'], command: 'trash', group: 'act' },
  { keys: ['⌫'], command: 'trash', group: 'act' },
  { keys: ['Shift', 'Delete'], command: 'destroy', group: 'act', chord: true },
  { keys: ['!'], command: 'junk', group: 'act' },
  { keys: ['s'], command: 'toggleFlag', group: 'act' },
  { keys: ['u'], command: 'toggleRead', group: 'act' },
  { keys: ['v'], command: 'move', group: 'act' },
  { keys: ['z'], command: 'undo', group: 'act' },
  { keys: ['c'], command: 'compose', group: 'write' },
  { keys: ['r'], command: 'reply', group: 'write' },
  { keys: ['a'], command: 'replyAll', group: 'write' },
  { keys: ['f'], command: 'forward', group: 'write' },
  { keys: ['⌘', '↵'], command: 'send', group: 'write', chord: true },
  { keys: ['?'], command: 'help', group: 'app' },
]

/**
 * Keys handled here. j, k, x and Escape are also handled by the message list
 * itself while it has focus (it stops them reaching this handler); these
 * entries make them work from anywhere else, such as after clicking a button.
 */
const KEYMAP = {
  '/': 'search',
  j: 'next',
  k: 'previous',
  x: 'toggleCheck',
  Escape: 'clearSelection',
  e: 'archive',
  y: 'archive',
  '#': 'trash',
  Delete: 'trash',
  Backspace: 'trash',
  '!': 'junk',
  s: 'toggleFlag',
  u: 'toggleRead',
  v: 'move',
  z: 'undo',
  c: 'compose',
  r: 'reply',
  a: 'replyAll',
  f: 'forward',
  '?': 'help',
}

/** Whether an event comes from somewhere the user is typing. */
function isTyping(event) {
  const el = event.target
  if (!el || el === document.body) return false
  // Inside the composer (or anything else that opts out), keys are its own.
  if (el.closest?.('[data-shortcuts="off"]')) return true
  if (el.isContentEditable) return true
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
}

/**
 * @param {(command: string, event: KeyboardEvent) => void} run
 * @param {object} [options]
 * @param {() => boolean} [options.enabled]
 */
export const useKeyboardShortcuts = (run, { enabled = () => true } = {}) => {
  const isMac = import.meta.client && /Mac|iPhone|iPad/.test(navigator.platform)
  let pendingG = null

  useEventListener(
    () => (import.meta.client ? window : null),
    'keydown',
    (event) => {
      if (!enabled() || event.defaultPrevented || isTyping(event)) return
      // A modal or drawer is open: its own keys only.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return

      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        run('undo', event)
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return

      if (pendingG) {
        clearTimeout(pendingG)
        pendingG = null
        if (event.key === 'i') {
          event.preventDefault()
          run('goInbox', event)
        }
        return
      }
      if (event.key === 'g') {
        pendingG = setTimeout(() => (pendingG = null), 1000)
        return
      }

      const command = event.shiftKey && event.key === 'Delete' ? 'destroy' : KEYMAP[event.key]
      if (!command) return
      event.preventDefault()
      run(command, event)
    },
  )

  return { isMac, modLabel: isMac ? '⌘' : 'Ctrl' }
}
