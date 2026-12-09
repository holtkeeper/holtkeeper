import { describe, expect, test } from 'bun:test'

import type { ReleaseEntry } from '@holtkeeper/api'

import { countLabel, entryGroups, planTasks } from './releases.ts'

const entry = (id: string, extra: Partial<ReleaseEntry> = {}): ReleaseEntry => ({
  id,
  section: 'features',
  breaking: false,
  bump: 'minor',
  title: `title ${id}`,
  text: `title ${id}`,
  tickets: [],
  mergeRequests: [],
  commits: [],
  authors: [],
  included: true,
  ...extra,
})

const commit = (sha: string) => ({ sha, subject: sha, author: 'Jane', date: '2026-01-01' })

describe('helpers', () => {
  test('groups included entries by type, breaking first, and keeps the left-out ones apart', () => {
    const { groups, leftOut } = entryGroups([
      entry('a', { section: 'fixes' }),
      entry('b'),
      entry('c', { section: 'breaking' }),
      entry('d', { section: 'fixes', included: false, excludedBy: 'rule' }),
      entry('e', { section: 'fixes' }),
    ])
    expect(groups.map((g) => [g.title, g.entries.map((e) => e.id)])).toEqual([
      ['Breaking changes', ['c']],
      ['Features', ['b']],
      ['Fixes', ['a', 'e']],
    ])
    expect(leftOut.map((e) => e.id)).toEqual(['d'])
    expect(entryGroups([]).groups).toEqual([])
  })

  test('collects tasks of included entries, the most worked-on first', () => {
    const tasks = planTasks([
      entry('a', { tickets: ['ABC-1'], text: 'Add widget', commits: [commit('1')] }),
      entry('b', {
        tickets: ['ABC-2', 'ABC-1'],
        text: 'Fix gadget',
        commits: [commit('2'), commit('3')],
      }),
      entry('c', { tickets: ['ABC-9'], included: false, commits: [commit('4')] }),
    ])
    expect(tasks).toEqual([
      { key: 'ABC-1', titles: ['Add widget', 'Fix gadget'], commits: 3 },
      { key: 'ABC-2', titles: ['Fix gadget'], commits: 2 },
    ])
  })

  test('labels counts', () => {
    expect(countLabel(1, false)).toBe('1 commit')
    expect(countLabel(300, true)).toBe('300+ commits')
    expect(countLabel(2, false, 'task')).toBe('2 tasks')
  })
})
