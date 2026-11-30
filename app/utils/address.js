/**
 * Mail address helpers for display: names, initials and short lists.
 *
 * Addresses are `{ name, address }` objects throughout the app, matching what
 * postal-mime produces, so there is one shape from the parser to the screen.
 */

/**
 * The name to show for an address: its display name, or the part of the
 * address before the @ when there is none.
 *
 * @param {{ name?: string, address?: string } | null | undefined} entry
 * @returns {string}
 */
export function displayName(entry) {
  if (!entry) return ''
  const name = (entry.name || '').trim().replace(/^["']|["']$/g, '')
  if (name) return name
  const address = entry.address || ''
  return address.split('@')[0] || address
}

/**
 * Up to two initials for an avatar: first and last word of the name, or the
 * first letter of the address.
 *
 * @param {{ name?: string, address?: string } | null | undefined} entry
 * @returns {string}
 */
export function initialsOf(entry) {
  if (!entry) return ''
  const words = (entry.name || '')
    .replace(/[^\p{L}\p{N}\s'-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (words.length >= 2) return (first(words[0]) + first(words[words.length - 1])).toUpperCase()
  if (words.length === 1) return first(words[0]).toUpperCase()
  return first(entry.address || '').toUpperCase()
}

/** First grapheme-ish character, safe for letters outside the BMP. */
const first = (word) => [...word][0] ?? ''

/**
 * A short, readable list of recipients: "Ana, Ben and 3 others".
 *
 * @param {Array<{ name?: string, address?: string }>} list
 * @param {object} [labels] Translated connectives.
 * @param {string} [labels.and] Joins the last name, default 'and'.
 * @param {(count: number) => string} [labels.others] "{count} others".
 * @param {number} [max] Names shown before collapsing.
 * @returns {string}
 */
export function formatAddressList(
  list,
  { and = 'and', others = (count) => `${count} others` } = {},
  max = 2,
) {
  const names = (list || []).map(displayName).filter(Boolean)
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]
  if (names.length <= max) return `${names.slice(0, -1).join(', ')} ${and} ${names.at(-1)}`
  return `${names.slice(0, max).join(', ')} ${and} ${others(names.length - max)}`
}
