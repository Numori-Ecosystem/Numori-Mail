/**
 * App-wide toast messages, rendered by one UiToast in pages/index.vue.
 *
 * As in Numori Notes: a module-level list, so any composable can announce
 * something. Added here: an optional action ("Undo") with a callback, and a
 * longer default for toasts that carry one, so there is time to reach it.
 */
const toasts = ref([])
const handlers = new Map()
let _id = 0

const remove = (id) => {
  toasts.value = toasts.value.filter((t) => t.id !== id)
  handlers.delete(id)
}

export const useToast = () => {
  /**
   * @param {string} message
   * @param {object} [options]
   * @param {'info' | 'success' | 'warning' | 'error'} [options.type]
   * @param {number} [options.duration] Milliseconds; 0 keeps it until dismissed.
   * @param {string | null} [options.icon]
   * @param {string} [options.action] Button label.
   * @param {() => void} [options.onAction]
   * @returns {number} The toast id.
   */
  const show = (message, { type = 'info', duration, icon = null, action, onAction } = {}) => {
    const id = ++_id
    toasts.value = [...toasts.value, { id, message, type, icon, action, dismissible: !!action }]
    if (action && onAction) handlers.set(id, onAction)
    const ms = duration ?? (action ? 6000 : 2500)
    if (ms > 0) setTimeout(() => remove(id), ms)
    return id
  }

  /** Called by UiToast's `action` event. */
  const runAction = (toast) => {
    const handler = handlers.get(toast.id)
    remove(toast.id)
    handler?.()
  }

  return { toasts, show, dismiss: (toast) => remove(toast.id ?? toast), runAction }
}
