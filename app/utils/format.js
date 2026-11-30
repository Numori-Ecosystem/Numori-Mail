/**
 * Locale-aware formatting for dates and sizes, with no library.
 *
 * Intl formatters are expensive to construct and these run once per visible
 * row, so they are cached per locale and option set.
 */

const cache = new Map()

function formatter(locale, options) {
  const key = `${locale}|${JSON.stringify(options)}`
  if (!cache.has(key)) cache.set(key, new Intl.DateTimeFormat(locale, options))
  return cache.get(key)
}

const startOfDay = (ms) => {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/**
 * The compact date a message list shows:
 *   today → "14:05", this week → "Tue", this year → "3 Mar", older → "3 Mar 2024".
 *
 * @param {number} ms Epoch milliseconds.
 * @param {object} [options]
 * @param {number} [options.now] Reference time, for tests.
 * @param {string} [options.locale]
 * @returns {string}
 */
export function formatListDate(ms, { now = Date.now(), locale = 'en-GB' } = {}) {
  if (!ms) return ''
  const today = startOfDay(now)
  if (ms >= today) return formatter(locale, { hour: '2-digit', minute: '2-digit' }).format(ms)
  const sixDaysAgo = today - 6 * 86_400_000
  if (ms >= sixDaysAgo) return formatter(locale, { weekday: 'short' }).format(ms)
  const sameYear = new Date(ms).getFullYear() === new Date(now).getFullYear()
  return formatter(
    locale,
    sameYear
      ? { day: 'numeric', month: 'short' }
      : { day: 'numeric', month: 'short', year: 'numeric' },
  ).format(ms)
}

/**
 * The full date a message header shows: "Tuesday 3 March 2026, 14:05".
 *
 * @param {number} ms
 * @param {object} [options]
 * @param {string} [options.locale]
 * @returns {string}
 */
export function formatFullDate(ms, { locale = 'en-GB' } = {}) {
  if (!ms) return ''
  return formatter(locale, { dateStyle: 'full', timeStyle: 'short' }).format(ms)
}

/**
 * A byte count for people: "820 bytes", "12 KB", "3.4 MB". Decimal units,
 * which is what file managers on every platform now show.
 *
 * @param {number} bytes
 * @param {object} [options]
 * @param {string} [options.locale]
 * @returns {string}
 */
export function formatSize(bytes, { locale = 'en-GB' } = {}) {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1000) return `${bytes} bytes`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = -1
  do {
    value /= 1000
    unit++
  } while (value >= 1000 && unit < units.length - 1)
  const digits = value < 10 ? 1 : 0
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(value)} ${units[unit]}`
}
