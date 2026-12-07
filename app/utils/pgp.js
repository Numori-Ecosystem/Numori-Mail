/**
 * Showing OpenPGP keys to people.
 */

/**
 * A fingerprint in groups of four, as other OpenPGP programs show it, so
 * two people can compare them aloud.
 *
 * @param {string} fingerprint Hex.
 */
export const formatFingerprint = (fingerprint) =>
  String(fingerprint ?? '')
    .toUpperCase()
    .replace(/(.{4})/g, '$1 ')
    .trim()

/** A file name for an exported key: the address, then what it is. */
export const keyFilename = (row, secret = false) =>
  `${(row.emails[0] ?? row.keyId).replace(/[^a-z0-9@._-]/gi, '_')}-${row.keyId.slice(-8)}${secret ? '-secret' : ''}.asc`

/** A user ID as shown: `Alex <alex@example.org>`, or the bare address when it has no name. */
export const userIdLabel = (userId) => (userId ? userId.replace(/^\s*<([^<>]+)>\s*$/, '$1') : null)
