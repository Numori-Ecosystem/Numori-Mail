import { describe, it, expect } from 'vitest'
import { buildFolderTree, compareFolders, detectRole, parentOf } from '../folders.js'

describe('detectRole', () => {
  it('prefers special-use flags over names', () => {
    expect(detectRole({ path: 'Bin', specialUse: ['\\Sent'] })).toBe('sent')
    expect(detectRole({ path: '[Gmail]/All Mail', specialUse: ['\\All'] })).toBe('archive')
  })

  it('recognises INBOX case-insensitively', () => {
    expect(detectRole({ path: 'INBOX' })).toBe('inbox')
    expect(detectRole({ path: 'Inbox' })).toBe('inbox')
  })

  it('guesses from the leaf name under any delimiter', () => {
    expect(detectRole({ path: 'INBOX.Sent Items', delimiter: '.' })).toBe('sent')
    expect(detectRole({ path: '[Gmail]/Spam', delimiter: '/' })).toBe('junk')
    expect(detectRole({ path: 'Deleted Messages' })).toBe('trash')
    expect(detectRole({ path: 'Papelera' })).toBe('trash')
  })

  it('returns null for ordinary folders', () => {
    expect(detectRole({ path: 'Receipts' })).toBeNull()
    expect(detectRole({ path: 'Projects/Sentinel' })).toBeNull()
  })
})

describe('parentOf', () => {
  it('splits on the delimiter', () => {
    expect(parentOf('a/b/c', '/')).toBe('a/b')
    expect(parentOf('a', '/')).toBeNull()
    expect(parentOf('INBOX.Work', '.')).toBe('INBOX')
    expect(parentOf('a/b', '')).toBeNull()
  })
})

describe('compareFolders', () => {
  it('orders roles first, then names naturally', () => {
    const names = [
      { name: 'Trash', role: 'trash' },
      { name: 'zeta', role: null },
      { name: 'Inbox', role: 'inbox' },
      { name: 'Alpha 10', role: null },
      { name: 'Alpha 2', role: null },
      { name: 'Sent', role: 'sent' },
    ]
      .sort(compareFolders)
      .map((f) => f.name)
    expect(names).toEqual(['Inbox', 'Sent', 'Trash', 'Alpha 2', 'Alpha 10', 'zeta'])
  })
})

describe('buildFolderTree', () => {
  const f = (path, extra = {}) => ({
    id: `acc:${path}`,
    path,
    name: path.split('/').pop(),
    delimiter: '/',
    parentPath: parentOf(path),
    role: null,
    unread: 0,
    ...extra,
  })

  it('nests children under their parents and sorts each level', () => {
    const tree = buildFolderTree([
      f('Projects/Harbour'),
      f('Trash', { role: 'trash' }),
      f('Projects'),
      f('INBOX', { role: 'inbox', unread: 4 }),
      f('Projects/Atlas'),
    ])
    expect(tree.map((n) => n.label)).toEqual(['INBOX', 'Trash', 'Projects'])
    expect(tree[2].children.map((n) => n.label)).toEqual(['Atlas', 'Harbour'])
    expect(tree[0].children).toBeUndefined()
  })

  it('attaches orphans to the nearest ancestor that exists', () => {
    const tree = buildFolderTree([f('A'), f('A/B/C')])
    expect(tree).toHaveLength(1)
    expect(tree[0].children.map((n) => n.label)).toEqual(['C'])
  })

  it('shows unread badges only where new mail arrives', () => {
    const tree = buildFolderTree([
      f('INBOX', { role: 'inbox', unread: 3 }),
      f('Trash', { role: 'trash', unread: 9 }),
      f('Lists', { unread: 2 }),
      f('Quiet', { unread: 0 }),
    ])
    const badges = Object.fromEntries(tree.map((n) => [n.label, n.badge]))
    expect(badges).toEqual({ INBOX: 3, Trash: undefined, Lists: 2, Quiet: undefined })
  })

  it('uses a custom label', () => {
    const [node] = buildFolderTree([f('INBOX', { role: 'inbox' })], { label: () => 'Inbox' })
    expect(node.label).toBe('Inbox')
    expect(node.icon).toBe('mdi:inbox-outline')
  })
})
