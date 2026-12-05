/**
 * The desktop package (electron-builder.config.js `files`) must contain every
 * module the main process imports, or the packaged app fails at start-up
 * while development (which runs from the repository) works.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import config from '../../electron-builder.config.js'

const root = fileURLToPath(new URL('../../', import.meta.url))

/** Every local module reachable from a file, by its static and dynamic imports. */
function imports(entry) {
  const seen = new Set()
  const walk = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    const source = readFileSync(file, 'utf8')
    const pattern =
      /(?:import|export)\s[^'"]*?from\s+['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g
    for (const match of source.matchAll(pattern)) {
      const target = resolve(dirname(file), match[1] ?? match[2])
      if (existsSync(target)) walk(target)
    }
  }
  walk(resolve(root, entry))
  return [...seen].map((file) => relative(root, file))
}

/** A `files` pattern as a regular expression (`*` within a folder, `**` across folders). */
const toRegExp = (pattern) =>
  new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\/?/g, '<<any>>')
      .replace(/\*/g, '[^/]*')
      .replace(/<<any>>/g, '.*')}$`,
  )

describe('the desktop package', () => {
  it('contains every module the main process imports', () => {
    const include = config.files.filter((f) => !f.startsWith('!')).map(toRegExp)
    const missing = imports('electron/main.js').filter(
      (file) => !include.some((pattern) => pattern.test(file)),
    )
    expect(missing).toEqual([])
  })
})
