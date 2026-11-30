/**
 * Account colours.
 *
 * In the unified views each message carries a small mark in its account's
 * colour, so you can tell work from personal mail at a glance without reading
 * the address. Tailwind only generates classes it can see written out, so
 * every class is a literal here rather than built from the colour name.
 */

/** Colour keys offered when adding an account, in suggestion order. */
export const ACCOUNT_COLORS = [
  'sky',
  'violet',
  'amber',
  'teal',
  'rose',
  'success',
  'orange',
  'gray',
]

const CLASSES = {
  sky: {
    dot: 'bg-sky-500',
    text: 'text-sky-700 dark:text-sky-300',
    soft: 'bg-sky-100 dark:bg-sky-500/20',
  },
  violet: {
    dot: 'bg-violet-500',
    text: 'text-violet-700 dark:text-violet-300',
    soft: 'bg-violet-100 dark:bg-violet-500/20',
  },
  amber: {
    dot: 'bg-amber-500',
    text: 'text-amber-700 dark:text-amber-300',
    soft: 'bg-amber-100 dark:bg-amber-500/20',
  },
  teal: {
    dot: 'bg-teal-500',
    text: 'text-teal-700 dark:text-teal-300',
    soft: 'bg-teal-100 dark:bg-teal-500/20',
  },
  rose: {
    dot: 'bg-rose-500',
    text: 'text-rose-700 dark:text-rose-300',
    soft: 'bg-rose-100 dark:bg-rose-500/20',
  },
  success: {
    dot: 'bg-success-500',
    text: 'text-success-700 dark:text-success-300',
    soft: 'bg-success-100 dark:bg-success-500/20',
  },
  orange: {
    dot: 'bg-orange-500',
    text: 'text-orange-700 dark:text-orange-300',
    soft: 'bg-orange-100 dark:bg-orange-500/20',
  },
  gray: {
    dot: 'bg-gray-500',
    text: 'text-gray-700 dark:text-gray-300',
    soft: 'bg-gray-100 dark:bg-gray-500/20',
  },
}

/**
 * Class set for an account colour; unknown keys fall back to gray.
 * @param {string} color
 * @returns {{ dot: string, text: string, soft: string }}
 */
export const accountColorClasses = (color) => CLASSES[color] ?? CLASSES.gray

/**
 * The first colour not already used, so a new account gets a distinct one.
 * @param {string[]} used
 */
export const nextAccountColor = (used) =>
  ACCOUNT_COLORS.find((c) => !used.includes(c)) ??
  ACCOUNT_COLORS[used.length % ACCOUNT_COLORS.length]
