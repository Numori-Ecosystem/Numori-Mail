/**
 * Reactive Dexie queries.
 *
 * Wraps Dexie's `liveQuery`, which re-runs a query whenever a transaction
 * touches the data it read, and exposes the result as a ref. This is what lets
 * the sync engine write to IndexedDB and have the sidebar counts and the
 * message list follow on their own, with no event bus between them.
 *
 * Pass `deps` (anything `watch` accepts) when the query depends on reactive
 * state; the subscription is replaced whenever they change. The previous result
 * stays in `value` until the new one arrives, so the UI does not flash empty.
 *
 * @example
 * const { value: folders } = useLiveQuery(() => db.folders.toArray(), [])
 * const { value: messages } = useLiveQuery(
 *   () => queryView(db, view.value, { limit: limit.value }),
 *   [],
 *   () => [viewKey(view.value), limit.value],
 * )
 */
import { liveQuery } from 'dexie'

/**
 * @template T
 * @param {() => Promise<T> | T} querier
 * @param {T} initial Value before the first result.
 * @param {import('vue').WatchSource | import('vue').WatchSource[]} [deps]
 * @returns {{ value: import('vue').ShallowRef<T>, error: import('vue').Ref<Error | null>, loading: import('vue').Ref<boolean> }}
 */
export const useLiveQuery = (querier, initial, deps) => {
  const value = shallowRef(initial)
  const error = ref(null)
  const loading = ref(true)
  let subscription = null
  let generation = 0

  const subscribe = () => {
    subscription?.unsubscribe()
    const mine = ++generation
    loading.value = true
    subscription = liveQuery(querier).subscribe({
      next: (result) => {
        // A slow query from an older subscription must not overwrite a newer one.
        if (mine !== generation) return
        value.value = result
        error.value = null
        loading.value = false
      },
      error: (err) => {
        if (mine !== generation) return
        error.value = err
        loading.value = false
        console.error('[useLiveQuery]', err)
      },
    })
  }

  if (deps) watch(deps, subscribe, { immediate: true })
  else subscribe()

  if (getCurrentScope()) {
    onScopeDispose(() => {
      generation++
      subscription?.unsubscribe()
    })
  }

  return { value, error, loading }
}
