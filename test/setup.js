/**
 * Global Vitest setup.
 *
 * Composables lean on Nuxt's auto-imports (`ref`, `computed`, `watch`, ...).
 * Outside Nuxt those globals do not exist, so the Vue reactivity primitives are
 * stubbed onto globalThis here — the same approach numori-notes takes. Tests
 * that need IndexedDB import `fake-indexeddb/auto` themselves.
 */
import { vi } from 'vitest'
import * as vue from 'vue'

for (const name of [
  'ref',
  'shallowRef',
  'computed',
  'reactive',
  'readonly',
  'watch',
  'watchEffect',
  'nextTick',
  'toRaw',
  'unref',
  'isRef',
]) {
  vi.stubGlobal(name, vue[name])
}

// Lifecycle hooks have no component instance in unit tests: run mount hooks
// immediately and ignore unmount hooks.
vi.stubGlobal('onMounted', (fn) => fn())
vi.stubGlobal('onBeforeUnmount', () => {})
vi.stubGlobal('onUnmounted', () => {})
