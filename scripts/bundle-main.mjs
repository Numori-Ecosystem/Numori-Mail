#!/usr/bin/env node
/**
 * Bundle the desktop app's main process into `electron-dist/` for packaging.
 *
 * The main process imports four packages (imapflow, nodemailer, postal-mime,
 * fast-xml-parser) and the shared modules under app/mail. Bundling them into
 * one file lets the package leave node_modules out entirely: without it,
 * electron-builder copies every production dependency, the Nuxt toolchain
 * and the phones' native plugin included (hundreds of megabytes the desktop
 * never runs).
 *
 *   electron-dist/main.mjs            the main process, bundled
 *   electron-dist/preload.cjs         the preload, as it is (it needs nothing)
 *   electron-dist/oauth-clients.json  the OAuth client IDs, when configured
 *
 * Development still runs electron/main.js unbundled.
 *
 *   node scripts/bundle-main.mjs
 */
import { build } from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
export const OUT_DIR = join(root, 'electron-dist')

/**
 * @param {object} [options]
 * @param {boolean} [options.write] Write the files (false: only report).
 * @returns {Promise<import('esbuild').Metafile>}
 */
export async function bundleMain({ write = true } = {}) {
  if (write) {
    rmSync(OUT_DIR, { recursive: true, force: true })
    mkdirSync(OUT_DIR, { recursive: true })
  }
  const result = await build({
    entryPoints: [join(root, 'electron', 'main.js')],
    outfile: join(OUT_DIR, 'main.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['electron'],
    // CommonJS dependencies (imapflow, nodemailer) require() Node's modules,
    // which an ES module has no `require` for.
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
    legalComments: 'external',
    sourcemap: false,
    minify: false,
    metafile: true,
    write,
    logLevel: 'warning',
  })
  if (write) {
    copyFileSync(join(root, 'electron', 'preload.cjs'), join(OUT_DIR, 'preload.cjs'))
    const clients = join(root, 'electron', 'oauth-clients.json')
    if (existsSync(clients)) copyFileSync(clients, join(OUT_DIR, 'oauth-clients.json'))
  }
  return result.metafile
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const meta = await bundleMain()
  const bytes = Object.values(meta.outputs).reduce((sum, o) => sum + o.bytes, 0)
  console.log(`Main process bundled into electron-dist/ (${Math.round(bytes / 1024)} KB)`)
}
