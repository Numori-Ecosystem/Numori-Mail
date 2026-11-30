#!/usr/bin/env node
/**
 * Set a Numori account's plan, for development and support until billing
 * exists:
 *
 *   node scripts/set-plan.mjs someone@example.com paid
 *   node scripts/set-plan.mjs someone@example.com free
 *
 * Reads the same POSTGRES_* variables as the server (from .env if present).
 */
import { readFileSync, existsSync } from 'node:fs'
import pg from 'pg'

const [email, plan] = process.argv.slice(2)
if (!email || !['free', 'paid'].includes(plan)) {
  console.error('Usage: node scripts/set-plan.mjs <email> <free|paid>')
  process.exit(2)
}

if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/)
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]
  }
}

const client = new pg.Client({
  user: process.env.POSTGRES_USER,
  password: process.env.POSTGRES_PASSWORD,
  host: process.env.POSTGRES_HOST || 'localhost',
  port: Number(process.env.POSTGRES_PORT || 5432),
  database: process.env.POSTGRES_DB,
})
await client.connect()
try {
  const result = await client.query(
    'UPDATE users SET plan = $1, updated_at = NOW() WHERE email = $2 RETURNING id',
    [plan, email.toLowerCase().trim()],
  )
  if (!result.rowCount) {
    console.error(`No account for ${email}`)
    process.exitCode = 1
  } else {
    console.log(`${email} is now on the ${plan} plan`)
  }
} finally {
  await client.end()
}
