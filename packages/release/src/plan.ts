import type { ChangelogLinks } from './links.ts'
import { buildEntries, digestSummary, renderChangelog, suggestBump } from './notes.ts'
import type { ReleaseSettings } from './settings.ts'
import type { ReleaseFacts, ReleasePlan } from './types.ts'
import { nextVersion, tagName } from './version.ts'

export interface PlanOptions {
  step: 'propose' | 'version'
  facts: ReleaseFacts
  settings: ReleaseSettings
  links?: ChangelogLinks
  now: Date
}

/**
 * What waits for the next release, read only: the changes of a range as changelog entries, the
 * suggested next version and the notes. `propose` covers the source branch's commits not on the
 * target; `version` the target's commits since the latest version.
 */
export function planRelease({ step, facts, settings, links, now }: PlanOptions): ReleasePlan {
  const propose = step === 'propose'
  const commits = propose ? facts.ahead : facts.unreleased
  const range = propose
    ? {
        from: facts.target.sha,
        to: facts.source?.sha ?? facts.target.sha,
        fromLabel: facts.target.name,
        toLabel: facts.source?.name ?? settings.flow.source,
      }
    : {
        ...(facts.latest ? { from: facts.latest.sha, fromLabel: facts.latest.tag } : {}),
        to: facts.target.sha,
        toLabel: facts.target.name,
      }
  const entries = buildEntries(commits, settings.changelog)
  const suggestedBump = suggestBump(entries, facts.latest ? { current: facts.latest.version } : {})
  const version = nextVersion(
    settings,
    facts.latest?.version,
    suggestedBump.bump,
    facts.versions,
    now,
  )
  const tag = version ? tagName(settings.version.tagFormat, version) : undefined
  const compareUrl = range.from && links ? links.compare(range.from, range.to) : undefined
  return {
    step,
    range,
    ...(compareUrl ? { compareUrl } : {}),
    entries,
    commitCount: commits.length,
    capped: propose ? facts.aheadCapped : facts.unreleasedCapped,
    ...(facts.latest ? { current: facts.latest } : {}),
    suggested: {
      bump: suggestedBump.bump,
      ...(version ? { version } : {}),
      reasons: suggestedBump.reasons,
    },
    ...(version ? { version } : {}),
    ...(tag ? { tag } : {}),
    summary: digestSummary(entries),
    changelog: renderChangelog(entries, links),
  }
}
