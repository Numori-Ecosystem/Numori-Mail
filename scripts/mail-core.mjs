#!/usr/bin/env node
/**
 * Builds the Rust mail core (mail-core/) for this machine and generates its
 * UniFFI bindings for the phone apps:
 *
 *   mail-core/bindings/swift/    numori_mail_core.swift + the FFI header
 *   mail-core/bindings/kotlin/   uniffi/numori_mail_core/numori_mail_core.kt
 *
 * The bindings are generated from the compiled library, so they always match
 * it; they are not committed. The host build also produces the test harness
 * (target/debug/mail-core-harness) that `npm test` runs the contract suite
 * through.
 *
 *   node scripts/mail-core.mjs            build + bindings
 *   node scripts/mail-core.mjs --release  the same, optimised
 */
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('../mail-core/', import.meta.url))
const release = process.argv.includes('--release')
const profile = release ? 'release' : 'debug'

function run(command, args) {
  console.log(`$ ${command} ${args.join(' ')}`)
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.error?.code === 'ENOENT') {
    console.error(`${command} was not found. Install Rust: https://rustup.rs`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

run('cargo', ['build', '--features', 'bindgen', ...(release ? ['--release'] : [])])

const extension = { darwin: 'dylib', win32: 'dll' }[process.platform] ?? 'so'
const prefix = process.platform === 'win32' ? '' : 'lib'
const library = path.join(root, 'target', profile, `${prefix}numori_mail_core.${extension}`)
if (!existsSync(library)) {
  console.error(`Expected ${library} after the build.`)
  process.exit(1)
}

const bindgen = path.join(root, 'target', profile, 'uniffi-bindgen')
for (const language of ['swift', 'kotlin']) {
  const out = path.join(root, 'bindings', language)
  rmSync(out, { recursive: true, force: true })
  run(bindgen, [
    'generate',
    '--library',
    library,
    '--language',
    language,
    '--no-format',
    '--out-dir',
    out,
  ])
}
console.log(`Bindings written to ${path.join(root, 'bindings')}`)
