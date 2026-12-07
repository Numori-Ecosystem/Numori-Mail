#!/usr/bin/env node
/**
 * Accessibility audit: runs axe-core (WCAG 2.2 A and AA rules) on the app's
 * main screens, in light and dark themes and at phone size, with the sample
 * mailboxes. Needs the development server:
 *
 *   npm run dev            # in another terminal
 *   npm run a11y           # or: node scripts/a11y.mjs http://localhost:3000
 *
 * Exits with 1 when anything is found. Messages' own HTML is not audited:
 * it is the sender's, shown in a sandboxed frame.
 */
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const AXE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')
const BASE = process.argv[2] ?? process.env.A11Y_URL ?? 'http://localhost:3000'
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

const found = new Map()

async function audit(page, screen) {
  await page.addScriptTag({ content: AXE })
  const result = await page.evaluate(async (tags) => {
    // eslint-disable-next-line no-undef
    const r = await axe.run(document, { runOnly: { type: 'tag', values: tags }, iframes: false })
    return r.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((n) => ({ target: n.target.join(' '), summary: n.failureSummary })),
    }))
  }, TAGS)
  for (const v of result) {
    const entry = found.get(v.id) ?? { ...v, screens: new Set(), nodes: [] }
    entry.screens.add(screen)
    for (const node of v.nodes)
      if (!entry.nodes.some((x) => x.target === node.target)) entry.nodes.push(node)
    found.set(v.id, entry)
  }
  console.log(
    `${result.length ? '✗' : '✓'} ${screen}${result.length ? ` — ${result.map((v) => v.id).join(', ')}` : ''}`,
  )
}

const settle = (page, ms = 700) => page.waitForTimeout(ms)

async function run({ dark, phone }) {
  const browser = await chromium.launch()
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1400, height: 900 },
    colorScheme: dark ? 'dark' : 'light',
    reducedMotion: 'reduce',
    hasTouch: phone,
  })
  const page = await context.newPage()
  const label = `${phone ? 'phone' : 'desktop'}, ${dark ? 'dark' : 'light'}`
  await page.goto(BASE, { waitUntil: 'networkidle' })
  await page.evaluate((d) => localStorage.setItem('nuxt-color-mode', d ? 'dark' : 'light'), dark)
  await page.reload({ waitUntil: 'networkidle' })
  await settle(page, 1500)
  await audit(page, `no accounts (${label})`)

  await page.getByRole('button', { name: 'Load sample mailboxes' }).click()
  await settle(page, 2500)
  await audit(page, `message list (${label})`)

  await page.getByRole('option').first().click()
  await settle(page, 1500)
  await audit(page, `reader (${label})`)
  if (phone)
    await page
      .getByRole('button', { name: /^Back/ })
      .first()
      .click()
      .catch(() => {})
  await settle(page)

  await page.getByRole('button', { name: 'New message' }).last().click()
  await settle(page, 1200)
  await audit(page, `composer (${label})`)
  await page
    .getByRole('button', { name: 'Close and keep draft' })
    .click()
    .catch(() => {})
  await settle(page)

  await page.getByRole('button', { name: 'Settings' }).first().click()
  await settle(page)
  const settings = page.getByRole('dialog').last()
  if (phone) await audit(page, `settings list (${label})`)
  const sections = phone
    ? ['General', 'Encryption']
    : [
        'Numori account',
        'General',
        'Accounts',
        'Notifications',
        'Reading',
        'Writing',
        'Encryption',
        'Export',
        'About',
      ]
  for (const name of sections) {
    await settings
      .getByRole('button', { name: new RegExp(`^${name}`) })
      .first()
      .click()
    await settle(page)
    await audit(page, `settings: ${name} (${label})`)
    if (name === 'Encryption' && !phone) {
      await page.getByRole('button', { name: 'Make a key' }).click()
      await settle(page)
      await audit(page, `make a key (${label})`)
      await page.keyboard.press('Escape')
      await settle(page)
      await page.getByRole('button', { name: 'Import your certificate' }).click()
      await settle(page)
      await audit(page, `import a certificate (${label})`)
      await page.keyboard.press('Escape')
      await settle(page)
    }
    if (phone) await page.getByRole('button', { name: 'All settings' }).click()
    await settle(page, 300)
  }
  await page.keyboard.press('Escape')
  await settle(page)

  if (!phone) {
    await page.getByRole('button', { name: 'Add account' }).first().click()
    await settle(page)
    await audit(page, `account setup (${label})`)
    await page.keyboard.press('Escape')
    await settle(page)
    await page.keyboard.press('?')
    await settle(page)
    await audit(page, `keyboard shortcuts (${label})`)
    await page.keyboard.press('Escape')
  }
  await browser.close()
}

let crashed = false
for (const phone of [false, true])
  for (const dark of [false, true]) {
    try {
      await run({ dark, phone })
    } catch (error) {
      crashed = true
      console.log(
        `✗ the ${phone ? 'phone' : 'desktop'} ${dark ? 'dark' : 'light'} pass stopped: ${error.message.split('\n')[0]}`,
      )
    }
  }

if (found.size) {
  console.log('\nFound:')
  for (const v of found.values()) {
    console.log(`\n• ${v.id} (${v.impact}): ${v.help}\n  on: ${[...v.screens].join('; ')}`)
    for (const node of v.nodes.slice(0, 6))
      console.log(
        `  - ${node.target}\n    ${node.summary.split('\n').slice(1).join(' ').slice(0, 300)}`,
      )
    if (v.nodes.length > 6) console.log(`  … and ${v.nodes.length - 6} more`)
  }
  process.exit(1)
}
if (crashed) process.exit(1)
console.log('\nNo accessibility problems found.')
