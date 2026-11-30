/**
 * Every message in every locale compiles under vue-i18n's syntax.
 *
 * Characters such as `@`, `{`, `}` and `|` mean something in vue-i18n
 * messages; a stray one fails the whole locale file at build time and the
 * app shows raw keys instead of text. Escape them as `{'@'}`.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { baseCompile } from '@intlify/message-compiler'

const dir = join(import.meta.dirname, '../../i18n/locales')

function* messages(node, path = []) {
  if (typeof node === 'string') yield [path.join('.'), node]
  else for (const [key, value] of Object.entries(node)) yield* messages(value, [...path, key])
}

describe.each(readdirSync(dir).filter((f) => f.endsWith('.json')))('%s', (file) => {
  const data = JSON.parse(readFileSync(join(dir, file), 'utf8'))

  it('every message compiles', () => {
    const broken = []
    for (const [key, message] of messages(data)) {
      const errors = []
      baseCompile(message, { onError: (e) => errors.push(e.message) })
      if (errors.length) broken.push(`${key}: ${errors.join('; ')}`)
    }
    expect(broken).toEqual([])
  })
})
