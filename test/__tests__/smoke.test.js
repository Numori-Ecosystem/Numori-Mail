import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '../..')
const read = (path) => readFileSync(resolve(root, path), 'utf8')

describe('project scaffold', () => {
  it('imports Tailwind before the Numori tokens, and scans numori-ui sources', () => {
    const css = read('app/assets/css/main.css')
    const tailwind = css.indexOf("@import 'tailwindcss'")
    const tokens = css.indexOf("@import 'numori-ui/css'")
    expect(tailwind).toBeGreaterThanOrEqual(0)
    expect(tokens).toBeGreaterThan(tailwind)
    expect(css).toContain('node_modules/numori-ui/src/components/**/*.vue')
  })

  it('every locale string referenced by the shell exists in en-GB', () => {
    const messages = JSON.parse(read('i18n/locales/en-GB.json'))
    const page = read('app/pages/index.vue')
    const keys = [...page.matchAll(/\$t\('([^']+)'\)/g)].map((m) => m[1])
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) {
      const value = key.split('.').reduce((node, part) => node?.[part], messages)
      expect(value, key).toBeTypeOf('string')
    }
  })
})
