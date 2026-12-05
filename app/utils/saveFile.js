/**
 * Hand a file to the user: an attachment to keep or open elsewhere.
 *
 * The desktop (and a browser) saves it as a download. The phones' WebViews
 * ignore downloads, so there the file is written to the app's cache and the
 * system share sheet opens, from which it can be saved to Files or opened in
 * another app. Either way the app never renders the file itself.
 */
import { Capacitor } from '@capacitor/core'

/** A file name safe on every platform: no separators, reserved or control characters. */
export const safeFilename = (name) =>
  [...String(name || 'attachment')]
    .map((c) => (c.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(c) ? '_' : c))
    .join('')
    .replace(/^\.+/, '_')
    .slice(0, 200) || 'attachment'

function toBase64(bytes) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

function download(name, bytes) {
  // An opaque type whatever the claimed one, so nothing renders it inline.
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** The phones' cache folder for shared files; emptied before each new one. */
const SHARED = 'shared'

async function share(name, bytes, title) {
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([
    import('@capacitor/filesystem'),
    import('@capacitor/share'),
  ])
  await Filesystem.rmdir({ path: SHARED, directory: Directory.Cache, recursive: true }).catch(
    () => {},
  )
  const { uri } = await Filesystem.writeFile({
    path: `${SHARED}/${crypto.randomUUID()}/${name}`,
    directory: Directory.Cache,
    data: toBase64(bytes),
    recursive: true,
  })
  try {
    await Share.share({ title, files: [uri] })
  } catch (error) {
    // Closing the share sheet is not a failure.
    if (!/cancel/i.test(String(error?.message ?? error))) throw error
  }
}

/**
 * @param {{ name: string, bytes: Uint8Array, title?: string }} file
 */
export async function saveFile({ name, bytes, title }) {
  const clean = safeFilename(name)
  if (Capacitor.isNativePlatform()) return share(clean, bytes, title ?? clean)
  download(clean, bytes)
}
