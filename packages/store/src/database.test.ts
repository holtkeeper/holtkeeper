import { describe, expect, test } from 'bun:test'

import { tableDomain } from './database.ts'

describe('tableDomain', () => {
  test('maps known tables, search side tables and unknown ones', () => {
    expect(tableDomain('forge_activity')).toBe('accounts')
    expect(tableDomain('repo_access')).toBe('accounts')
    expect(tableDomain('repo_ref_pointers')).toBe('libraries')
    expect(tableDomain('repo_code_blobs_fts_data')).toBe('libraries')
    expect(tableDomain('library_chunks_fts_data')).toBe('libraries')
    expect(tableDomain('something_else')).toBe('other')
  })
})
