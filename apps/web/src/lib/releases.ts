import type { Issue, IssueCategory, ReleaseBump, ReleaseEntry } from '@holtkeeper/api'

import type { StatusTone } from '../ui/colors.ts'

/** Tone of a tracker issue by where it stands. */
export const issueTones: Record<IssueCategory, StatusTone> = {
  todo: 'default',
  doing: 'info',
  done: 'success',
}

export const bumpTones: Record<ReleaseBump, StatusTone> = {
  major: 'danger',
  minor: 'accent',
  patch: 'default',
  none: 'default',
}

const sectionOrder: readonly ReleaseEntry['section'][] = [
  'breaking',
  'features',
  'fixes',
  'performance',
  'refactoring',
  'reverts',
  'docs',
  'tests',
  'build',
  'chores',
  'other',
]

const sectionTitles: Record<ReleaseEntry['section'], string> = {
  breaking: 'Breaking changes',
  features: 'Features',
  fixes: 'Fixes',
  performance: 'Performance',
  refactoring: 'Refactoring',
  reverts: 'Reverts',
  docs: 'Docs',
  tests: 'Tests',
  build: 'Build & CI',
  chores: 'Chores',
  other: 'Other',
}

/** Changelog entries grouped by type. */
export interface EntryGroups {
  /** Included entries by section, breaking changes first, empty sections left out. */
  groups: { id: ReleaseEntry['section']; title: string; entries: ReleaseEntry[] }[]
  /** Entries a rule or a revert left out, in their original order. */
  leftOut: ReleaseEntry[]
}

/** Included entries grouped by section in changelog order, and the ones left out. */
export function entryGroups(entries: readonly ReleaseEntry[]): EntryGroups {
  const included = Map.groupBy(
    entries.filter((entry) => entry.included),
    (entry) => entry.section,
  )
  return {
    groups: sectionOrder.flatMap((id) => {
      const list = included.get(id)
      return list ? [{ id, title: sectionTitles[id], entries: list }] : []
    }),
    leftOut: entries.filter((entry) => !entry.included),
  }
}

/** A tracker key of the next version with the entries that name it. */
export interface PlanTask {
  key: string
  /** Entry texts naming the key, at most five. */
  titles: string[]
  commits: number
  /** The tracker's issue, when one is connected and knows the key. */
  issue?: Issue
  url?: string
}

/**
 * Tasks of a plan: ticket keys of its included entries, the most worked-on first, with the
 * tracker's issue (and its page as `url`) where `issues` has one.
 */
export function planTasks(
  entries: readonly ReleaseEntry[],
  issues: Readonly<Record<string, Issue>> = {},
): PlanTask[] {
  const tasks = new Map<string, PlanTask>()
  for (const entry of entries) {
    if (!entry.included) continue
    for (const key of entry.tickets) {
      const issue = issues[key]
      const task = tasks.get(key) ?? {
        key,
        titles: [],
        commits: 0,
        ...(issue ? { issue, ...(issue.url ? { url: issue.url } : {}) } : {}),
      }
      task.commits += entry.commits.length
      if (task.titles.length < 5 && !task.titles.includes(entry.text)) task.titles.push(entry.text)
      tasks.set(key, task)
    }
  }
  return [...tasks.values()].toSorted((a, b) => b.commits - a.commits)
}

/** "12 commits", "300+ commits". */
export const countLabel = (count: number, capped: boolean, word = 'commit') =>
  `${count}${capped ? '+' : ''} ${word}${count === 1 && !capped ? '' : 's'}`
