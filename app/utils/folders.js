/**
 * Folder roles and the folder tree shown in the sidebar.
 *
 * Mail servers name their special folders inconsistently ("Sent", "Sent
 * Items", "[Gmail]/Sent Mail", "INBOX.Sent"), so the app never reasons about
 * names. Each folder carries a `role`, taken from the server's special-use
 * attributes (RFC 6154) where it has them and guessed from common names
 * otherwise. Everything else — icons, ordering, the unified views — keys off
 * the role.
 */

/** Roles in sidebar order. Folders without a role follow, alphabetically. */
export const FOLDER_ROLES = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash']

/** Icon for each role, and for ordinary folders. */
export const ROLE_ICONS = {
  inbox: 'mdi:inbox-outline',
  drafts: 'mdi:file-document-outline',
  sent: 'mdi:send-outline',
  archive: 'mdi:archive-outline',
  junk: 'mdi:alert-octagon-outline',
  trash: 'mdi:delete-outline',
  folder: 'mdi:folder-outline',
}

/** RFC 6154 special-use attributes, and IMAP's \Inbox-equivalent. */
const SPECIAL_USE = {
  '\\inbox': 'inbox',
  '\\drafts': 'drafts',
  '\\sent': 'sent',
  '\\archive': 'archive',
  '\\all': 'archive',
  '\\junk': 'junk',
  '\\trash': 'trash',
}

/** Names commonly used for special folders by servers without special-use. */
const NAME_GUESSES = [
  ['inbox', /^inbox$/i],
  ['drafts', /^(drafts?|borradores|brouillons|entwürfe)$/i],
  ['sent', /^(sent( items| mail| messages)?|enviados|éléments envoyés|gesendet)$/i],
  ['archive', /^(archives?|all mail|archivo)$/i],
  ['junk', /^(junk( e-?mail)?|spam|bulk mail|correo no deseado)$/i],
  ['trash', /^(trash|deleted( items| messages)?|bin|papelera|corbeille|papierkorb)$/i],
]

/**
 * Work out a folder's role.
 *
 * @param {object} folder
 * @param {string} folder.path Full path, e.g. `INBOX.Sent` or `[Gmail]/Sent Mail`.
 * @param {string} [folder.name] Display name (the last path segment, decoded).
 * @param {string} [folder.delimiter] Hierarchy delimiter.
 * @param {string[]} [folder.specialUse] Special-use flags, e.g. `['\\Sent']`.
 * @returns {string | null}
 */
export function detectRole({ path, name, delimiter = '/', specialUse = [] }) {
  for (const flag of specialUse) {
    const role = SPECIAL_USE[String(flag).toLowerCase()]
    if (role) return role
  }
  if (/^inbox$/i.test(path)) return 'inbox'
  // The display name where there is one: a JMAP folder's path is an opaque id.
  const leaf = name ?? (delimiter ? path.split(delimiter).pop() : path)
  for (const [role, pattern] of NAME_GUESSES) {
    if (pattern.test(leaf)) return role
  }
  return null
}

/**
 * Sort key: role folders first in FOLDER_ROLES order, then the rest by name.
 * @param {object} a
 * @param {object} b
 */
export function compareFolders(a, b) {
  const ra = a.role ? FOLDER_ROLES.indexOf(a.role) : FOLDER_ROLES.length
  const rb = b.role ? FOLDER_ROLES.indexOf(b.role) : FOLDER_ROLES.length
  if (ra !== rb) return ra - rb
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
}

/**
 * Turn a flat list of one account's folders into `UiTree` nodes.
 *
 * A folder whose parent path is not in the list (an unsubscribed or
 * non-selectable parent) is attached to the nearest ancestor that is, or to
 * the root.
 *
 * @param {Array<{ id: string, path: string, name: string, role: string | null, parentPath: string | null, unread?: number }>} folders
 * @param {object} [options]
 * @param {(folder: object) => string} [options.label] Label for a folder; defaults to its name.
 * @returns {Array<object>} Tree nodes `{ id, label, icon, badge, folder, children }`.
 */
export function buildFolderTree(folders, { label = (f) => f.name } = {}) {
  const byPath = new Map(folders.map((f) => [f.path, f]))
  const nodes = new Map()
  for (const folder of folders) {
    nodes.set(folder.path, {
      id: folder.id,
      label: label(folder),
      icon: ROLE_ICONS[folder.role] ?? ROLE_ICONS.folder,
      // Unread counts only mean something where new mail arrives; a count on
      // Trash or Sent is noise.
      badge:
        folder.unread > 0 && !['sent', 'trash', 'junk', 'drafts'].includes(folder.role)
          ? folder.unread
          : undefined,
      folder,
      children: [],
    })
  }

  const roots = []
  for (const folder of folders) {
    let parent = folder.parentPath
    while (parent && !byPath.has(parent)) parent = parentOf(parent, folder.delimiter)
    const node = nodes.get(folder.path)
    if (parent && nodes.has(parent)) nodes.get(parent).children.push(node)
    else roots.push(node)
  }

  const sortTree = (list) => {
    list.sort((a, b) => compareFolders(a.folder, b.folder))
    for (const node of list) {
      if (node.children.length) sortTree(node.children)
      else delete node.children
    }
    return list
  }
  return sortTree(roots)
}

/**
 * Parent path of a folder path, or null at the top level.
 * @param {string} path
 * @param {string} [delimiter]
 */
export function parentOf(path, delimiter = '/') {
  if (!delimiter) return null
  const index = path.lastIndexOf(delimiter)
  return index > 0 ? path.slice(0, index) : null
}
