import { describe, expect, it } from 'vitest'
import { safeFilename } from '../saveFile.js'

describe('names of saved attachments', () => {
  it('keeps ordinary names', () => {
    expect(safeFilename('Quarterly report.pdf')).toBe('Quarterly report.pdf')
    expect(safeFilename('Résumé – 日本.docx')).toBe('Résumé – 日本.docx')
  })

  it('cannot leave the folder it is saved in, or hide itself', () => {
    expect(safeFilename('../../etc/passwd')).toBe('__.._etc_passwd')
    expect(safeFilename('a\\b:c*d?e"f<g>h|i')).toBe('a_b_c_d_e_f_g_h_i')
    expect(safeFilename('.bashrc')).toBe('_bashrc')
    expect(safeFilename('line\nbreak\u0000.txt')).toBe('line_break_.txt')
  })

  it('always has a name, of a sensible length', () => {
    expect(safeFilename('')).toBe('attachment')
    expect(safeFilename(undefined)).toBe('attachment')
    expect(safeFilename('x'.repeat(500))).toHaveLength(200)
  })
})
