import type {
  AtlassianKnowledgeProjectView,
  AtlassianKnowledgeSpaceView,
  AtlassianRateLimitView,
} from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'
import {
  AlertTriangle,
  Database,
  FileText,
  Gauge,
  Hourglass,
  LoaderCircle,
  Lock,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useJiraKnowledge, useSyncJiraKnowledge } from '../../api/queries.ts'
import { formatDateTime, formatRelative, plural } from '../../lib/format.ts'
import {
  Button,
  Chip,
  Dot,
  EmptyState,
  ErrorState,
  Notice,
  Page,
  Panel,
  Placeholder,
  StatCard,
  Table,
  Tag,
  Td,
  Th,
  Tooltip,
  Tr,
  notify,
} from '../../ui/index.ts'
import { useSession } from '../shell/session.ts'

const pct = (done: number, total: number | undefined, complete: boolean): number | undefined => {
  if (complete) return 100
  if (total === undefined || total <= 0) return undefined
  return Math.min(100, Math.round((done / total) * 100))
}

const authModeLabel = (mode: 'global' | 'user-pool' | 'none') =>
  mode === 'global' ? 'Global token' : mode === 'user-pool' ? 'User token pool' : 'Not configured'

function ProgressBar({
  label,
  indexed,
  total,
  complete,
  running,
  highWater,
  lastError,
}: {
  label: string
  indexed: number
  total?: number | undefined
  complete: boolean
  running: boolean
  highWater?: string | undefined
  lastError?: string | undefined
}) {
  const percent = pct(indexed, total, complete)
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-sunk p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{label}</span>
          {running && !complete ? (
            <Chip tone="warning">
              <LoaderCircle className="size-3 animate-spin" />
              Backfilling
            </Chip>
          ) : complete ? (
            <Chip tone="success">Up to date</Chip>
          ) : (
            <Chip>Backfilling</Chip>
          )}
        </div>
        <span className="tabular text-xs text-muted">
          {indexed.toLocaleString()}
          {total !== undefined ? ` / ~${total.toLocaleString()}` : ''}
          {percent !== undefined ? ` (${percent}%)` : ''}
        </span>
      </div>
      <div
        className="h-2 w-full overflow-hidden rounded-full bg-default"
        role="progressbar"
        aria-label={`${label} backfill progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? (indexed > 0 ? 10 : 0)}
      >
        <div
          className="h-full rounded-full transition-all"
          style={{
            width: `${percent ?? (indexed > 0 ? 10 : 0)}%`,
            background: complete ? 'var(--success)' : 'var(--accent)',
          }}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
        <span>
          {highWater ? (
            <Tooltip content={formatDateTime(highWater)}>
              <span tabIndex={0}>High-water cursor {formatRelative(highWater)}</span>
            </Tooltip>
          ) : (
            'Waiting for first sync'
          )}
        </span>
        {lastError ? (
          <span className="flex items-center gap-1 text-danger">
            <AlertTriangle className="size-3 shrink-0" />
            {lastError}
          </span>
        ) : null}
      </div>
    </div>
  )
}

function StatusMixBar({ project }: { project: AtlassianKnowledgeProjectView }) {
  const sum = Math.max(1, project.total)
  const parts = [
    { key: 'todo', count: project.todoCount, color: 'var(--muted)', label: 'to do' },
    { key: 'doing', count: project.inProgressCount, color: 'var(--warning)', label: 'in progress' },
    { key: 'done', count: project.doneCount, color: 'var(--success)', label: 'done' },
  ]
  return (
    <div className="flex h-2 w-28 overflow-hidden rounded-full bg-default">
      {parts.map((part) =>
        part.count > 0 ? (
          <div
            key={part.key}
            title={`${part.count} ${part.label}`}
            style={{ width: `${(part.count / sum) * 100}%`, background: part.color }}
          />
        ) : null,
      )}
    </div>
  )
}

function RateLimitRow({ row }: { row: AtlassianRateLimitView }) {
  const rpm = row.policy.requestsPerMinute
  const hourMax = rpm ? rpm * 60 : undefined
  const share = hourMax ? Math.min(1, row.requestsLastHour / hourMax) : 0
  const cooling = Boolean(row.coolDownUntil && Date.parse(row.coolDownUntil) > Date.now())
  return (
    <Tr>
      <Td>
        <span className="font-mono text-xs">{row.name}</span> <Tag mono>{row.kind}</Tag>
      </Td>
      <Td>
        <div className="font-mono text-xs">
          {rpm ? `${rpm}/min` : 'Unlimited'}
          {row.policy.burst ? ` · burst ${row.policy.burst}` : ''}
        </div>
        <div className="text-xs text-muted">
          {row.source === 'configured' ? 'Custom override' : 'Default policy'}
        </div>
      </Td>
      <Td>
        <div className="flex items-center gap-2">
          {hourMax ? (
            <span className="inline-block h-1.5 w-16 overflow-hidden rounded-sm bg-line-strong">
              <span
                className="block h-full rounded-sm"
                style={{
                  width: `${share * 100}%`,
                  background: cooling ? 'var(--warning)' : 'var(--accent)',
                }}
              />
            </span>
          ) : null}
          <span className="tabular font-mono text-xs">{row.requestsLastHour.toLocaleString()}</span>
        </div>
      </Td>
      <Td align="right" className="tabular font-mono text-xs text-muted">
        {row.inFlight} / {row.policy.maxConcurrent ?? '∞'}
        {row.queued > 0 ? ` (+${row.queued} q)` : ''}
      </Td>
      <Td>
        <span className="flex items-center gap-1.5 text-xs">
          <Dot tone={cooling ? 'warning' : 'success'} />
          {cooling ? 'Cooling down' : 'Healthy'}
        </span>
        {cooling && row.coolDownUntil ? (
          <div className="text-xs text-warning">Until {formatRelative(row.coolDownUntil)}</div>
        ) : row.last429At ? (
          <div className="text-xs text-muted">Last 429 {formatRelative(row.last429At)}</div>
        ) : null}
      </Td>
    </Tr>
  )
}

export function JiraKnowledgePage() {
  const { canGlobal } = useSession()
  const [query, setQuery] = useState('')
  const knowledge = useJiraKnowledge()
  const sync = useSyncJiraKnowledge()

  const canSync = canGlobal('settings:write') || canGlobal('analyses:run')
  const canRebuild = canGlobal('settings:write')
  const data = knowledge.data

  const q = query.trim().toLowerCase()
  const projects = (data?.jira.projects ?? []).filter(
    (p) =>
      !q ||
      p.projectKey.toLowerCase().includes(q) ||
      (p.projectName?.toLowerCase().includes(q) ?? false),
  )
  const spaces: AtlassianKnowledgeSpaceView[] = (data?.confluence.spaces ?? []).filter(
    (s) =>
      !q ||
      s.spaceKey.toLowerCase().includes(q) ||
      (s.spaceName?.toLowerCase().includes(q) ?? false),
  )

  const totalIndexed = (data?.jira.indexedIssues ?? 0) + (data?.confluence.indexedPages ?? 0)
  const totalEmbedded = (data?.jira.embeddedIssues ?? 0) + (data?.confluence.embeddedPages ?? 0)
  const embedPct = totalIndexed > 0 ? Math.round((totalEmbedded / totalIndexed) * 100) : 0
  const jiraPct = data
    ? pct(data.jira.indexedIssues, data.jira.totalEstimated, data.jira.backfillComplete)
    : undefined
  const confPct = data
    ? pct(
        data.confluence.indexedPages,
        data.confluence.totalEstimated,
        data.confluence.backfillComplete,
      )
    : undefined
  const totalReqsHour = (data?.rateLimits ?? []).reduce((sum, r) => sum + r.requestsLastHour, 0)
  const anyCooling = Boolean(data?.throttledUntil && Date.parse(data.throttledUntil) > Date.now())

  return (
    <Page
      crumbs={[{ label: 'Jira', link: { to: '/jira' } }, { label: 'Knowledge' }]}
      search={{
        value: query,
        onChange: setQuery,
        'aria-label': 'Filter projects and spaces',
        placeholder: 'Find a project or Confluence space',
      }}
      actions={
        canSync ? (
          <div className="flex items-center gap-2">
            {canRebuild ? (
              <Button
                size="sm"
                variant="ghost"
                isPending={sync.isPending && sync.variables?.rebuild === true}
                onPress={() =>
                  sync.mutate(
                    { rebuild: true },
                    {
                      onSuccess: () =>
                        notify.success(
                          'Full backfill scheduled',
                          'Cursors were reset; history will refill within rate limits.',
                        ),
                      onError: (err) => notify.error('Rebuild failed', messageOf(err)),
                    },
                  )
                }
              >
                <RotateCcw className="size-3.5" />
                Rebuild index
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              isPending={sync.isPending && !sync.variables?.rebuild}
              onPress={() =>
                sync.mutate(
                  {},
                  {
                    onSuccess: () =>
                      notify.success('Knowledge sync started', 'Progress refreshes automatically.'),
                    onError: (err) => notify.error('Sync failed', messageOf(err)),
                  },
                )
              }
            >
              <RefreshCw className="size-3.5" />
              Sync now
            </Button>
          </div>
        ) : undefined
      }
    >
      {knowledge.isPending ? (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Placeholder key={i} className="h-24" />
            ))}
          </div>
          <Placeholder className="h-44" />
          <Placeholder className="h-64" />
        </div>
      ) : knowledge.isError ? (
        <ErrorState error={knowledge.error} />
      ) : data ? (
        <div className="flex flex-col gap-5">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Jira issues"
              value={data.jira.indexedIssues}
              icon={<Database />}
              hint={
                data.jira.totalEstimated !== undefined
                  ? `of ~${data.jira.totalEstimated.toLocaleString()}${jiraPct !== undefined ? ` (${jiraPct}%)` : ''}`
                  : `${plural(data.jira.projectCount, 'project')}${data.jira.backfillComplete ? ' · up to date' : ''}`
              }
            />
            <StatCard
              label="Confluence pages"
              value={data.confluence.indexedPages}
              icon={<FileText />}
              hint={
                data.confluence.totalEstimated !== undefined
                  ? `of ~${data.confluence.totalEstimated.toLocaleString()}${confPct !== undefined ? ` (${confPct}%)` : ''}`
                  : `${plural(data.confluence.spaceCount, 'space')} · ${authModeLabel(data.confluence.authMode)}`
              }
            />
            <StatCard
              label="Vector embeddings"
              value={totalEmbedded}
              icon={<Sparkles />}
              hint={
                data.embeddingsEnabled ? `${embedPct}% of indexed items` : 'Lexical FTS search only'
              }
            />
            <StatCard
              label="Rate limiter"
              value={totalReqsHour}
              icon={<Gauge />}
              hint={anyCooling ? 'Paused for 429 cool-down' : 'requests in last hour'}
              {...(anyCooling ? { accent: 'var(--warning)' } : {})}
            />
          </div>

          {anyCooling && data.throttledUntil ? (
            <Notice tone="warning" title="Background sync paused for rate limit">
              <span className="inline-flex items-center gap-1.5">
                <Hourglass className="size-3.5" />
                Atlassian returned 429; background indexing pauses until{' '}
                {formatRelative(data.throttledUntil)} so interactive calls recover first.
              </span>
            </Notice>
          ) : null}

          <Panel
            title="Sync & backfill progress"
            description={
              data.lastSyncedAt ? (
                <Tooltip content={formatDateTime(data.lastSyncedAt)}>
                  <span tabIndex={0}>Last sweep {formatRelative(data.lastSyncedAt)}</span>
                </Tooltip>
              ) : (
                'Background indexing runs every 90 seconds while leaving 25% burst headroom'
              )
            }
            actions={
              data.running ? (
                <Chip tone="warning">
                  <LoaderCircle className="size-3 animate-spin" />
                  Syncing now
                </Chip>
              ) : null
            }
          >
            <div className="grid gap-3 md:grid-cols-2">
              <ProgressBar
                label="Jira history"
                indexed={data.jira.indexedIssues}
                total={data.jira.totalEstimated}
                complete={data.jira.backfillComplete}
                running={data.running}
                highWater={data.jira.highWaterUpdated}
                lastError={data.jira.lastError}
              />
              <ProgressBar
                label={`Confluence history (${authModeLabel(data.confluence.authMode)})`}
                indexed={data.confluence.indexedPages}
                total={data.confluence.totalEstimated}
                complete={data.confluence.backfillComplete}
                running={data.running}
                highWater={data.confluence.highWaterUpdated}
                lastError={data.confluence.lastError}
              />
            </div>
            {data.confluence.authMode === 'none' ? (
              <p className="mt-3 text-xs text-muted">
                No Confluence-capable token detected yet. Grant Confluence read scope to the global
                token or connect a personal Atlassian token under Account settings.
              </p>
            ) : null}
          </Panel>

          {data.rateLimits.length > 0 ? (
            <Panel
              title="Atlassian rate limits"
              description="Shared token buckets protecting Jira and Confluence from 429 throttling"
              actions={
                <Link
                  to="/settings/$section"
                  params={{ section: 'integrations' }}
                  hash="limits"
                  className="text-xs text-muted hover:text-foreground"
                >
                  Configure in Settings
                </Link>
              }
            >
              <Table label="Atlassian rate limits">
                <thead>
                  <tr>
                    <Th>Credential</Th>
                    <Th>Policy</Th>
                    <Th>Used, last hour</Th>
                    <Th align="right">In flight</Th>
                    <Th>Status</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.rateLimits.map((row) => (
                    <RateLimitRow key={row.key} row={row} />
                  ))}
                </tbody>
              </Table>
            </Panel>
          ) : null}

          <Panel
            title="Jira projects"
            description={`${plural(projects.length, 'project')} indexed`}
          >
            {projects.length === 0 ? (
              <EmptyState
                icon={<Database />}
                title={q ? 'No matching projects' : 'No Jira issues indexed yet'}
                description={
                  q
                    ? 'Try another project key or name.'
                    : 'Trigger Sync now once a Jira credential is configured under Settings.'
                }
              />
            ) : (
              <Table label="Indexed Jira projects">
                <thead>
                  <tr>
                    <Th>Project</Th>
                    <Th>Status mix</Th>
                    <Th align="right">To do</Th>
                    <Th align="right">In progress</Th>
                    <Th align="right">Done</Th>
                    <Th align="right">Embeddings</Th>
                    <Th align="right">Total</Th>
                    <Th>Latest update</Th>
                    <Th>Last indexed</Th>
                  </tr>
                </thead>
                <tbody>
                  {projects.map((p) => (
                    <Tr key={p.projectKey}>
                      <Td>
                        <div className="flex items-center gap-2">
                          <Tag mono>{p.projectKey}</Tag>
                          {p.projectName ? (
                            <span className="truncate text-sm">{p.projectName}</span>
                          ) : null}
                        </div>
                      </Td>
                      <Td>
                        <StatusMixBar project={p} />
                      </Td>
                      <Td align="right" className="tabular text-xs text-muted">
                        {p.todoCount}
                      </Td>
                      <Td align="right" className="tabular text-xs text-warning">
                        {p.inProgressCount}
                      </Td>
                      <Td align="right" className="tabular text-xs text-success">
                        {p.doneCount}
                      </Td>
                      <Td align="right" className="tabular text-xs text-muted">
                        {p.embeddedCount}
                      </Td>
                      <Td align="right" className="tabular font-medium">
                        {p.total}
                      </Td>
                      <Td className="whitespace-nowrap text-xs text-muted">
                        {p.lastIssueUpdatedAt ? (
                          <Tooltip content={formatDateTime(p.lastIssueUpdatedAt)}>
                            <span tabIndex={0}>{formatRelative(p.lastIssueUpdatedAt)}</span>
                          </Tooltip>
                        ) : (
                          '—'
                        )}
                      </Td>
                      <Td className="whitespace-nowrap text-xs text-muted">
                        <Tooltip content={formatDateTime(p.lastIndexedAt)}>
                          <span tabIndex={0}>{formatRelative(p.lastIndexedAt)}</span>
                        </Tooltip>
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Panel>

          <Panel
            title="Confluence spaces"
            description={`${plural(spaces.length, 'space')} indexed`}
          >
            {spaces.length === 0 ? (
              <EmptyState
                icon={<FileText />}
                title={q ? 'No matching spaces' : 'No Confluence pages indexed yet'}
                description={
                  q
                    ? 'Try another space key or name.'
                    : 'Pages populate automatically once a Confluence-capable token is available.'
                }
              />
            ) : (
              <Table label="Indexed Confluence spaces">
                <thead>
                  <tr>
                    <Th>Space</Th>
                    <Th align="right">Public</Th>
                    <Th align="right">Restricted</Th>
                    <Th align="right">Embeddings</Th>
                    <Th align="right">Total</Th>
                    <Th>Latest update</Th>
                    <Th>Last indexed</Th>
                  </tr>
                </thead>
                <tbody>
                  {spaces.map((s) => (
                    <Tr key={s.spaceKey}>
                      <Td>
                        <div className="flex items-center gap-2">
                          <Tag mono>{s.spaceKey}</Tag>
                          {s.spaceName ? (
                            <span className="truncate text-sm">{s.spaceName}</span>
                          ) : null}
                        </div>
                      </Td>
                      <Td align="right" className="tabular text-xs text-muted">
                        {s.total - s.restrictedCount}
                      </Td>
                      <Td align="right" className="tabular text-xs text-muted">
                        {s.restrictedCount > 0 ? (
                          <span className="inline-flex items-center gap-1 text-warning">
                            <Lock className="size-3" />
                            {s.restrictedCount}
                          </span>
                        ) : (
                          0
                        )}
                      </Td>
                      <Td align="right" className="tabular text-xs text-muted">
                        {s.embeddedCount}
                      </Td>
                      <Td align="right" className="tabular font-medium">
                        {s.total}
                      </Td>
                      <Td className="whitespace-nowrap text-xs text-muted">
                        {s.lastPageUpdatedAt ? (
                          <Tooltip content={formatDateTime(s.lastPageUpdatedAt)}>
                            <span tabIndex={0}>{formatRelative(s.lastPageUpdatedAt)}</span>
                          </Tooltip>
                        ) : (
                          '—'
                        )}
                      </Td>
                      <Td className="whitespace-nowrap text-xs text-muted">
                        <Tooltip content={formatDateTime(s.lastIndexedAt)}>
                          <span tabIndex={0}>{formatRelative(s.lastIndexedAt)}</span>
                        </Tooltip>
                      </Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Panel>
        </div>
      ) : null}
    </Page>
  )
}
