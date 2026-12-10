import type { RepoSummary } from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import { formatRelative } from '../../lib/format.ts'
import { reviewStateTag } from '../../lib/home.ts'
import { repoSplat, splitRepoPath } from '../../lib/repo.ts'
import { needsSetup, rulesText, updatesText, vulnWidget } from '../../lib/repos.ts'
import { Dot, SegmentBar, Tag } from '../../ui/index.ts'
import { RepoAvatar } from './RepoAvatar.tsx'
import { ReviewSetupCard } from './ReviewSetupCard.tsx'

function Widget({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <small className="text-[11px] text-dim">{label}</small>
      <div className="flex min-w-0 items-center gap-2 text-[12.5px]">{children}</div>
    </div>
  )
}

/**
 * One repository as a wide card: avatar, `forge:path` and the review state; widgets for
 * vulnerabilities, reviews, REVIEW.md and updates where the viewer may read them; the summary
 * sentence underneath. The card opens the hub; a repository whose automatic review is not set up
 * can expand its setup checklist in place.
 */
export function RepoCard({ summary }: { summary: RepoSummary }) {
  const [expanded, setExpanded] = useState(false)
  const { repo, review } = summary
  const { namespace, name } = splitRepoPath(repo.path)
  const tag = reviewStateTag[review.state]
  const vulns = vulnWidget(summary.latestAudit)
  const rules = rulesText(summary.rules)
  const updates = summary.updates ? updatesText(summary.updates) : undefined
  const setup = needsSetup(summary) && review.missing.length > 0
  return (
    <li
      className={`flex flex-col rounded-[10px] border border-line bg-panel ${
        needsSetup(summary) ? 'border-l-[3px] border-l-warning' : ''
      }`}
    >
      <div className="grid min-h-[88px] grid-cols-1 items-center gap-x-6 gap-y-2 px-3.5 py-3 md:grid-cols-[minmax(14rem,1.4fr)_repeat(4,minmax(0,1fr))]">
        <div className="flex min-w-0 items-start gap-2.5">
          <RepoAvatar repo={repo} size="sm" />
          <div className="flex min-w-0 flex-col gap-1">
            <Link
              to="/repos/$"
              params={{ _splat: repoSplat(repo) }}
              className="mono truncate hover:underline"
              title={`${repo.forge}:${repo.path}`}
            >
              <span className="text-dim">{repo.forge}:</span>
              <span className="text-muted">{namespace}</span>
              <span className="font-medium">{name}</span>
            </Link>
            <span className="flex items-center gap-2">
              <Tag tone={tag.tone} dot>
                {tag.label}
              </Tag>
              {setup ? (
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded(!expanded)}
                  className="inline-flex items-center gap-1 text-[11.5px] text-muted hover:text-foreground"
                >
                  {expanded ? (
                    <ChevronDown aria-hidden className="size-3" />
                  ) : (
                    <ChevronRight aria-hidden className="size-3" />
                  )}
                  {summary.configurable ? 'Set up' : 'Why'}
                </button>
              ) : null}
            </span>
          </div>
        </div>
        {vulns ? (
          <Widget label="Vulnerabilities">
            <span className="mono whitespace-nowrap">
              <span className={vulns.critical ? 'text-danger' : ''}>{vulns.critical}</span> crit ·{' '}
              <span className={vulns.high ? 'text-danger' : ''}>{vulns.high}</span> high
            </span>
            <SegmentBar segments={vulns.segments} className="min-w-12 flex-1" />
          </Widget>
        ) : (
          <span className="hidden md:block" />
        )}
        {summary.reviews ? (
          <Widget label="Reviews, 30 days">
            <span className="mono">{summary.reviews.last30d}</span>
            {summary.reviews.lastAt ? (
              <span className="truncate text-muted">
                last {formatRelative(summary.reviews.lastAt)}
              </span>
            ) : null}
          </Widget>
        ) : (
          <span className="hidden md:block" />
        )}
        {rules ? (
          <Widget label="REVIEW.md">
            <span className="truncate">{rules}</span>
          </Widget>
        ) : (
          <span className="hidden md:block" />
        )}
        {updates ? (
          <Widget label="Updates">
            <Dot tone={updates.tone} />
            <span className="truncate">{updates.text}</span>
          </Widget>
        ) : (
          <span className="hidden md:block" />
        )}
      </div>
      {summary.summary ? (
        <p className="border-t border-line px-3.5 py-2 text-xs text-muted">{summary.summary}</p>
      ) : null}
      {setup && expanded ? (
        <div className="border-t border-line px-3.5 py-3">
          <ReviewSetupCard
            repo={repo}
            setup={review}
            configurable={summary.configurable === true}
          />
        </div>
      ) : null}
    </li>
  )
}
