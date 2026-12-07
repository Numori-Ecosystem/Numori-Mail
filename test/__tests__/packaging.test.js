/**
 * The desktop package: the built page and the main process bundled into one
 * file (scripts/bundle-main.mjs), and nothing from node_modules. If the
 * bundle needed anything it does not contain, the packaged app would fail at
 * start-up while development (which runs from the repository) works.
 */
import { describe, expect, it } from 'vitest'
import { builtinModules } from 'node:module'
import config from '../../electron-builder.config.js'
import { bundleMain } from '../../scripts/bundle-main.mjs'

describe('the desktop package', () => {
  it('bundles the main process with everything it imports, except Electron and Node', async () => {
    const meta = await bundleMain({ write: false })
    const output = Object.values(meta.outputs).find((o) => o.entryPoint === 'electron/main.js')
    expect(output).toBeTruthy()
    const external = output.imports.filter((i) => i.external).map((i) => i.path)
    const node = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)])
    expect(external.filter((p) => p !== 'electron' && !node.has(p))).toEqual([])
    // The shared modules and the mail libraries are inside.
    const inputs = Object.keys(meta.inputs)
    for (const wanted of [
      'app/mail/errors.js',
      'app/mail/transports/jmap.js',
      'node_modules/imapflow/',
      'node_modules/nodemailer/',
    ])
      expect(inputs.some((i) => i.startsWith(wanted))).toBe(true)
  }, 60_000)

  it('ships the bundle and the page, and no node_modules', () => {
    expect(config.extraMetadata.main).toBe('electron-dist/main.mjs')
    expect(config.files).toEqual(
      expect.arrayContaining(['.output/public/**/*', 'electron-dist/**/*', '!node_modules/**/*']),
    )
  })
})
