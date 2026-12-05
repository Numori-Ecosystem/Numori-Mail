#!/usr/bin/env node
// Keeps the Android and iOS app versions in step with package.json.
//
//   version name  (Android versionName, iOS MARKETING_VERSION)       = "0.26.0"
//   build number  (Android versionCode, iOS CURRENT_PROJECT_VERSION) = 2600
//
// The build number is major × 10000 + minor × 100 + patch, so it always grows
// with the version, as both stores require. A store resubmission of the same
// version therefore needs a patch bump.
//
// Usage:
//   node scripts/native-version.mjs          update the native projects
//   node scripts/native-version.mjs --check  exit 1 if they are out of step
//
// Runs automatically on `npm version` and before `npm run build:phones`.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ANDROID = resolve(ROOT, 'android/app/build.gradle')
const IOS = resolve(ROOT, 'ios/App/App.xcodeproj/project.pbxproj')

/** Build number for a semantic version: "0.26.0" → 2600. */
export const buildNumber = (version) => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
  if (!match) throw new Error(`Not a semantic version: ${version}`)
  const [major, minor, patch] = match.slice(1).map(Number)
  if (minor > 99 || patch > 99) throw new Error(`Minor and patch must be below 100: ${version}`)
  return major * 10000 + minor * 100 + patch
}

const replaceAll = (text, pattern, replacement, what) => {
  if (!pattern.test(text)) throw new Error(`Could not find ${what}`)
  return text.replace(new RegExp(pattern.source, 'g'), replacement)
}

/** build.gradle with versionName and versionCode set. */
export const setAndroidVersion = (gradle, version) => {
  let text = replaceAll(gradle, /versionName\s+"[^"]*"/, `versionName "${version}"`, 'versionName')
  text = replaceAll(text, /versionCode\s+\d+/, `versionCode ${buildNumber(version)}`, 'versionCode')
  return text
}

/** project.pbxproj with MARKETING_VERSION and CURRENT_PROJECT_VERSION set. */
export const setIosVersion = (pbxproj, version) => {
  let text = replaceAll(
    pbxproj,
    /MARKETING_VERSION = [^;]*;/,
    `MARKETING_VERSION = ${version};`,
    'MARKETING_VERSION',
  )
  text = replaceAll(
    text,
    /CURRENT_PROJECT_VERSION = [^;]*;/,
    `CURRENT_PROJECT_VERSION = ${buildNumber(version)};`,
    'CURRENT_PROJECT_VERSION',
  )
  return text
}

const main = () => {
  const { version } = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'))
  const check = process.argv.includes('--check')
  const targets = [
    [ANDROID, setAndroidVersion],
    [IOS, setIosVersion],
  ].filter(([file]) => existsSync(file))

  let stale = false
  for (const [file, update] of targets) {
    const current = readFileSync(file, 'utf8')
    const next = update(current, version)
    if (next === current) continue
    stale = true
    if (!check) writeFileSync(file, next)
    console.warn(`${check ? 'Out of date' : 'Updated'}: ${file.slice(ROOT.length + 1)}`)
  }
  if (check && stale) {
    console.error(
      `Native versions differ from package.json ${version}. Run: node scripts/native-version.mjs`,
    )
    process.exit(1)
  }
  if (!stale)
    console.warn(`Native versions match package.json ${version} (build ${buildNumber(version)})`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
