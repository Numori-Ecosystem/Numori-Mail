#!/usr/bin/env node
/**
 * Builds the Rust mail core (mail-core/) and generates its UniFFI bindings.
 *
 *   node scripts/mail-core.mjs             this machine: the test harness and
 *                                          mail-core/bindings/{swift,kotlin}
 *   node scripts/mail-core.mjs --release   the same, optimised
 *   node scripts/mail-core.mjs --android   the phone plugin's Android libraries
 *                                          (native/android/src/main/jniLibs) and
 *                                          Kotlin bindings
 *   node scripts/mail-core.mjs --ios       the phone plugin's XCFramework
 *                                          (native/ios/numori_mail_coreFFI.xcframework)
 *                                          and Swift bindings
 *
 * Bindings are generated from the compiled library, so they always match it;
 * none of the output is committed. The phone builds need rustup with the
 * Android or iOS targets (see mail-core/README.md); Android also needs
 * cargo-ndk and the NDK.
 */
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('../mail-core/', import.meta.url))
const plugin = fileURLToPath(new URL('../native/', import.meta.url))
const args = process.argv.slice(2)
const mode = args.includes('--android') ? 'android' : args.includes('--ios') ? 'ios' : 'host'
const release = mode !== 'host' || args.includes('--release')

/** Android ABIs the app ships, as cargo-ndk names them. */
const ANDROID_ABIS = ['arm64-v8a', 'armeabi-v7a', 'x86_64']
const ANDROID_MIN_SDK = '24'
/** iOS device and Apple-silicon simulator. */
const IOS_TARGETS = ['aarch64-apple-ios', 'aarch64-apple-ios-sim']

// rustup's tools first, when installed: Homebrew's rustup is keg-only, and a
// Homebrew `rust` on the PATH has no phone targets.
const extraPath = [
  path.join(process.env.CARGO_HOME ?? path.join(homedir(), '.cargo'), 'bin'),
  '/opt/homebrew/opt/rustup/bin',
  '/usr/local/opt/rustup/bin',
].filter((dir) => existsSync(dir))
const env = { ...process.env, PATH: [...extraPath, process.env.PATH].join(path.delimiter) }

function run(command, commandArgs, options = {}) {
  console.log(`$ ${command} ${commandArgs.join(' ')}`)
  const result = spawnSync(command, commandArgs, { cwd: root, stdio: 'inherit', env, ...options })
  if (result.error?.code === 'ENOENT') {
    console.error(`${command} was not found. See mail-core/README.md for the tools to install.`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

/** The host library, built with the binding generator. */
function buildHost() {
  run('cargo', ['build', '--features', 'bindgen', ...(release ? ['--release'] : [])])
  const profile = release ? 'release' : 'debug'
  const extension = { darwin: 'dylib', win32: 'dll' }[process.platform] ?? 'so'
  const prefix = process.platform === 'win32' ? '' : 'lib'
  const library = path.join(root, 'target', profile, `${prefix}numori_mail_core.${extension}`)
  if (!existsSync(library)) fail(`Expected ${library} after the build.`)
  const bindgen = path.join(root, 'target', profile, 'uniffi-bindgen')
  return {
    bindings(language, out) {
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
    },
  }
}

function androidNdk() {
  if (process.env.ANDROID_NDK_HOME) return process.env.ANDROID_NDK_HOME
  const sdk =
    process.env.ANDROID_HOME ??
    process.env.ANDROID_SDK_ROOT ??
    path.join(homedir(), process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk')
  const ndks = existsSync(path.join(sdk, 'ndk')) ? readdirSync(path.join(sdk, 'ndk')).sort() : []
  if (!ndks.length)
    fail('No Android NDK found. Install one in Android Studio, or set ANDROID_NDK_HOME.')
  return path.join(sdk, 'ndk', ndks.at(-1))
}

const host = buildHost()

if (mode === 'host') {
  for (const language of ['swift', 'kotlin'])
    host.bindings(language, path.join(root, 'bindings', language))
  console.log(`Bindings written to ${path.join(root, 'bindings')}`)
}

if (mode === 'android') {
  const jniLibs = path.join(plugin, 'android/src/main/jniLibs')
  rmSync(jniLibs, { recursive: true, force: true })
  run(
    'cargo',
    [
      'ndk',
      ...ANDROID_ABIS.flatMap((abi) => ['-t', abi]),
      '--platform',
      ANDROID_MIN_SDK,
      '-o',
      jniLibs,
      'build',
      '--release',
      '--lib',
    ],
    { env: { ...env, ANDROID_NDK_HOME: androidNdk() } },
  )
  host.bindings('kotlin', path.join(plugin, 'android/src/generated/kotlin'))
  console.log(`Android libraries written to ${jniLibs}`)
}

if (mode === 'ios') {
  if (process.platform !== 'darwin') fail('The iOS core can only be built on macOS.')
  for (const target of IOS_TARGETS)
    run('cargo', ['build', '--release', '--lib', '--target', target])
  // The Swift bindings, and the C header and module map the XCFramework carries.
  const generated = path.join(root, 'target', 'ios-bindings')
  host.bindings('swift', generated)
  const headers = path.join(root, 'target', 'ios-headers')
  rmSync(headers, { recursive: true, force: true })
  mkdirSync(headers, { recursive: true })
  cpSync(path.join(generated, 'numori_mail_coreFFI.h'), path.join(headers, 'numori_mail_coreFFI.h'))
  writeFileSync(
    path.join(headers, 'module.modulemap'),
    readFileSync(path.join(generated, 'numori_mail_coreFFI.modulemap')),
  )
  const xcframework = path.join(plugin, 'ios/numori_mail_coreFFI.xcframework')
  rmSync(xcframework, { recursive: true, force: true })
  run('xcodebuild', [
    '-create-xcframework',
    ...IOS_TARGETS.flatMap((target) => [
      '-library',
      path.join(root, 'target', target, 'release', 'libnumori_mail_core.a'),
      '-headers',
      headers,
    ]),
    '-output',
    xcframework,
  ])
  const sources = path.join(plugin, 'ios/Sources/NumoriMailCore')
  mkdirSync(sources, { recursive: true })
  cpSync(
    path.join(generated, 'numori_mail_core.swift'),
    path.join(sources, 'numori_mail_core.swift'),
  )
  console.log(`iOS framework written to ${xcframework}`)
}
