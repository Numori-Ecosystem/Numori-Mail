import { describe, it, expect } from 'vitest'
import { displayName, formatAddressList, initialsOf } from '../address.js'
import { formatListDate, formatSize } from '../format.js'

describe('displayName', () => {
  it('uses the name, stripping stray quotes', () => {
    expect(displayName({ name: '"Priya Raman"', address: 'p@example.com' })).toBe('Priya Raman')
  })
  it('falls back to the local part of the address', () => {
    expect(displayName({ name: '', address: 'tickets@rail.example.com' })).toBe('tickets')
  })
  it('handles nothing', () => {
    expect(displayName(null)).toBe('')
  })
})

describe('initialsOf', () => {
  it('takes the first and last word', () => {
    expect(initialsOf({ name: 'Ana María López' })).toBe('AL')
  })
  it('ignores punctuation and handles one word', () => {
    expect(initialsOf({ name: 'Calendar (bot)' })).toBe('CB')
    expect(initialsOf({ name: 'Ledger' })).toBe('L')
  })
  it('falls back to the address', () => {
    expect(initialsOf({ name: '', address: 'zoe@example.org' })).toBe('Z')
  })
  it('keeps non-Latin letters intact', () => {
    expect(initialsOf({ name: 'Ølga Ünal' })).toBe('ØÜ')
  })
})

describe('formatAddressList', () => {
  const people = ['Ana', 'Ben', 'Cai', 'Dee'].map((name) => ({
    name,
    address: `${name}@x.example`,
  }))
  it('joins short lists', () => {
    expect(formatAddressList(people.slice(0, 1))).toBe('Ana')
    expect(formatAddressList(people.slice(0, 2))).toBe('Ana and Ben')
  })
  it('collapses long lists with translated words', () => {
    expect(formatAddressList(people, { and: 'y', others: (n) => `${n} más` })).toBe(
      'Ana, Ben y 2 más',
    )
  })
})

describe('formatListDate', () => {
  // Monday 30 November 2026, 15:00 local time.
  const now = new Date(2026, 10, 30, 15, 0).getTime()
  it('shows the time for today', () => {
    expect(formatListDate(new Date(2026, 10, 30, 9, 5).getTime(), { now })).toBe('09:05')
  })
  it('shows the weekday within the last week', () => {
    expect(formatListDate(new Date(2026, 10, 26, 9).getTime(), { now })).toBe('Thu')
  })
  it('shows day and month this year, and the year before that', () => {
    expect(formatListDate(new Date(2026, 2, 3).getTime(), { now })).toBe('3 Mar')
    expect(formatListDate(new Date(2024, 2, 3).getTime(), { now })).toBe('3 Mar 2024')
  })
})

describe('formatSize', () => {
  it('uses decimal units with sensible precision', () => {
    expect(formatSize(820)).toBe('820 bytes')
    expect(formatSize(12_400)).toBe('12 KB')
    expect(formatSize(3_420_000)).toBe('3.4 MB')
    expect(formatSize(-1)).toBe('')
  })
})
