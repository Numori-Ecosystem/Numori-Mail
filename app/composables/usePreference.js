/**
 * A ref backed by the `preferences` table.
 *
 * Starts at `fallback`, loads the stored value on the client, and writes back
 * whenever the ref changes (debounced, so dragging a splitter does not write
 * on every pixel). Values must be structured-cloneable.
 *
 * Instances with the same key share one ref, so two components reading the
 * list width see the same number.
 *
 * @example
 * const listWidth = usePreference('layout.listWidth', 380)
 */
import db from '~/db.js'

const shared = new Map()

/**
 * @template T
 * @param {string} key
 * @param {T} fallback
 * @param {object} [options]
 * @param {number} [options.debounce] Milliseconds to wait before writing.
 * @returns {import('vue').Ref<T>}
 */
export const usePreference = (key, fallback, { debounce = 300 } = {}) => {
  if (shared.has(key)) return shared.get(key)

  const value = ref(fallback)
  shared.set(key, value)

  if (import.meta.client) {
    let loaded = false
    let timer = null
    db.preferences
      .get(key)
      .then((row) => {
        if (row && row.value !== undefined) value.value = row.value
      })
      .catch((err) => console.warn('[usePreference] could not load', key, err))
      .finally(() => {
        loaded = true
      })

    watch(
      value,
      (next) => {
        // Never overwrite a stored value with the fallback before it has loaded.
        if (!loaded) return
        clearTimeout(timer)
        timer = setTimeout(() => {
          db.preferences
            .put({ key, value: toRaw(next) })
            .catch((err) => console.warn('[usePreference] could not save', key, err))
        }, debounce)
      },
      { deep: true },
    )
  }

  return value
}
