import type { FindingGroup } from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'
import { ExternalLink, ShieldOff } from 'lucide-react'
import { useState } from 'react'

import { formatDate, formatRelative } from '../../lib/format.ts'
import { parseRepoKey, repoSplat } from '../../lib/repo.ts'
import {
  findingStatusLabel,
  findingStatusTone,
  installedVersions,
  repoStatusCounts,
  urgencyCategoryLabel,
} from '../../lib/security.ts'
import { severityLabel, severityTone } from '../../lib/severity.ts'
import { httpUrl } from '../../lib/url.ts'
import { KeyValue, SideSheet, Table, Tag, Td, Th, quietActionsOf } from '../../ui/index.ts'
import { useSession } from '../shell/session.ts'
import { AllowlistDialog } from './AllowlistDialog.tsx'

const tabs = [
  { id: 'repos', label: 'Repositories' },
  { id: 'details', label: 'Details' },
] as const

/**
 * The urgency verdict of a group: urgent or not, what it lets an attacker do, why, who judged it
 * and the Slack alert once posted. Nothing renders while nothing judged the advisory.
 */
function UrgencyNote({ group }: { group: FindingGroup }) {
  const urgency = group.urgency
  if (!urgency) return null
  const slack = urgency.slackUrl ? httpUrl(urgency.slackUrl) : undefined
  return (
    <section
      aria-label="Urgency"
      className={
        urgency.urgent
          ? 'rounded-md border border-danger bg-danger-soft p-3 text-sm'
          : 'rounded-md border border-border p-3 text-sm'
      }
    >
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <Tag tone={urgency.urgent ? 'danger' : 'default'} dot>
          {urgency.urgent ? 'Urgent' : 'Not urgent'}
        </Tag>
        <span className="text-xs text-muted">
          {urgencyCategoryLabel[urgency.category]} ·{' '}
          {urgency.by === 'rule' ? 'by rule' : 'judged by AI'} {formatRelative(urgency.at)}
        </span>
        {slack ? (
          <a
            href={slack}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex items-center gap-1 text-xs hover:underline"
          >
            Slack alert <ExternalLink aria-hidden className="size-3" />
          </a>
        ) : null}
      </div>
      <p className="whitespace-pre-line">{urgency.reason}</p>
    </section>
  )
}

function Repositories({ group }: { group: FindingGroup }) {
  return (
    <Table label="Repositories with this finding">
      <thead>
        <tr>
          <Th>Repository</Th>
          <Th>In use</Th>
          <Th>Status</Th>
        </tr>
      </thead>
      <tbody>
        {group.repos.map((entry) => {
          const ref = parseRepoKey(entry.repo)
          return (
            <tr key={entry.repo}>
              <Td>
                <span className="flex flex-col leading-tight">
                  {ref ? (
                    <Link
                      to="/repos/$"
                      params={{ _splat: repoSplat(ref) }}
                      search={{ tab: 'security', section: 'vulnerabilities' }}
                      className="mono text-[12.5px] hover:underline"
                    >
                      {ref.path}
                    </Link>
                  ) : (
                    <span className="mono text-[12.5px]">{entry.repo}</span>
                  )}
                  {entry.sources.length ? (
                    <span className="mono text-[11px] text-dim">{entry.sources.join(', ')}</span>
                  ) : null}
                </span>
              </Td>
              <Td className="mono text-[12.5px]">{entry.versions.join(', ') || '—'}</Td>
              <Td>
                <Tag tone={findingStatusTone(entry.status)} dot>
                  {findingStatusLabel[entry.status]}
                </Tag>
              </Td>
            </tr>
          )
        })}
      </tbody>
    </Table>
  )
}

function Details({ group }: { group: FindingGroup }) {
  const url = httpUrl(group.url)
  return (
    <KeyValue
      rows={[
        {
          label: 'Advisory',
          value: url ? (
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="mono inline-flex items-center gap-1 hover:underline"
            >
              {group.advisory}
              <ExternalLink className="size-3" />
            </a>
          ) : (
            <span className="mono">{group.advisory}</span>
          ),
        },
        {
          label: 'Aliases',
          value: group.aliases.length ? (
            <span className="mono">{group.aliases.join(', ')}</span>
          ) : null,
        },
        { label: 'Ecosystem', value: group.ecosystem },
        {
          label: 'Installed',
          value: <span className="mono">{installedVersions(group).join(', ') || '—'}</span>,
        },
        {
          label: 'Fixed in',
          value: group.fixedIn.length ? (
            <span className="mono">{group.fixedIn.join(', ')}</span>
          ) : (
            <span className="text-muted">No fixed version yet</span>
          ),
        },
        {
          label: 'First seen',
          value: `${formatDate(group.firstSeenAt)} · ${formatRelative(group.firstSeenAt)}`,
        },
        { label: 'Summary', value: group.summary },
      ]}
    />
  )
}

/**
 * One finding group in the side sheet: severity, versions and status per repository, the audit
 * runs of those repositories and the fix attempts their newest audits made for the advisory, with
 * the quiet action "Allowlist…" with `settings:write`. Nothing renders without a group.
 */
export function FindingSheet({
  group,
  tab,
  onTab,
  onClose,
  index,
  total,
  onPrevious,
  onNext,
}: {
  group: FindingGroup | undefined
  tab: string | undefined
  onTab: (tab: string) => void
  onClose: () => void
  index?: number
  total?: number
  onPrevious?: () => void
  onNext?: () => void
}) {
  const { can } = useSession()
  const [allowlisting, setAllowlisting] = useState(false)
  if (!group) return null
  return (
    <GroupSheet
      group={group}
      tab={tab}
      onTab={onTab}
      onClose={onClose}
      canAllowlist={can('settings:write')}
      allowlisting={allowlisting}
      onAllowlist={setAllowlisting}
      {...(index !== undefined && total !== undefined ? { index, total } : {})}
      {...(onPrevious ? { onPrevious } : {})}
      {...(onNext ? { onNext } : {})}
    />
  )
}

function GroupSheet({
  group,
  tab,
  onTab,
  onClose,
  canAllowlist,
  allowlisting,
  onAllowlist: setAllowlisting,
  index,
  total,
  onPrevious,
  onNext,
}: {
  group: FindingGroup
  tab: string | undefined
  onTab: (tab: string) => void
  onClose: () => void
  canAllowlist: boolean
  allowlisting: boolean
  onAllowlist: (open: boolean) => void
  index?: number
  total?: number
  onPrevious?: () => void
  onNext?: () => void
}) {
  const quiet = quietActionsOf(
    canAllowlist
      ? [{ label: 'Allowlist…', icon: ShieldOff, onPress: () => setAllowlisting(true) }]
      : [],
  )
  const counts = repoStatusCounts(group)
  const current = tabs.find((entry) => entry.id === tab)?.id ?? 'repos'
  return (
    <SideSheet
      open
      onClose={onClose}
      id={group.advisory}
      copyId={group.advisory}
      title={group.summary ?? `${group.advisory} in ${group.package}`}
      {...(index !== undefined && total !== undefined ? { index, total } : {})}
      {...(onPrevious ? { onPrevious } : {})}
      {...(onNext ? { onNext } : {})}
      {...(quiet && { quietActions: quiet })}
      progress={{
        segments: [
          { value: counts.open, tone: 'danger', label: 'open' },
          { value: counts.allowlisted, tone: 'default', label: 'allowlisted' },
        ],
        label: `${counts.open} open · ${counts.allowlisted} allowlisted`,
      }}
      tabs={{
        items: tabs.map((entry) => ({
          id: entry.id,
          label: entry.id === 'repos' ? `Repositories ${group.repos.length}` : entry.label,
        })),
        selected: current,
        onSelect: onTab,
        'aria-label': 'Finding sections',
      }}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          {group.urgency?.urgent ? (
            <Tag tone="danger">{group.urgency.category === 'malware' ? 'Malware' : 'Urgent'}</Tag>
          ) : null}
          <Tag tone={severityTone(group.severity)} dot>
            {severityLabel[group.severity]}
          </Tag>
          <span className="mono">{group.package}</span>
          <span>{group.ecosystem}</span>
          <span className="mono">
            {installedVersions(group)[0] ?? '—'} → {group.fixedIn[0] ?? 'no fix'}
          </span>
        </div>
        <UrgencyNote group={group} />
        {current === 'repos' ? <Repositories group={group} /> : <Details group={group} />}
      </div>
      {allowlisting ? (
        <AllowlistDialog group={group} onClose={() => setAllowlisting(false)} />
      ) : null}
    </SideSheet>
  )
}
