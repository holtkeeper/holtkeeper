import { Link } from '@tanstack/react-router'
import { Database, FileText, Gauge, RefreshCw, Sparkles } from 'lucide-react'

import { messageOf } from '../../api/client.ts'
import { useJiraKnowledge, useSyncJiraKnowledge } from '../../api/queries.ts'
import { formatRelative, plural } from '../../lib/format.ts'
import { Button, ErrorState, Placeholder, StatCard, notify } from '../../ui/index.ts'
import { useSession } from '../shell/session.ts'
import { SystemPanel } from '../storage/SystemPanel.tsx'

const pct = (done: number, total: number | undefined, complete: boolean): string => {
  if (complete) return 'up to date'
  if (total !== undefined && total > 0) {
    return `of ~${total.toLocaleString()} (${Math.min(100, Math.round((done / total) * 100))}%)`
  }
  return 'backfilling'
}

export function AtlassianIndex() {
  const { canGlobal } = useSession()
  const knowledge = useJiraKnowledge()
  const sync = useSyncJiraKnowledge()
  const canSync = canGlobal('settings:write') || canGlobal('analyses:run')
  const data = knowledge.data

  const aside = (
    <div className="flex items-center gap-2">
      <Link to="/jira/knowledge" className="text-xs text-muted hover:text-foreground">
        Open full breakdown
      </Link>
      {canSync ? (
        <Button
          size="sm"
          variant="secondary"
          isPending={sync.isPending}
          onPress={() =>
            sync.mutate(
              {},
              {
                onSuccess: () => notify.success('Atlassian knowledge sync started'),
                onError: (err) => notify.error('Sync failed', messageOf(err)),
              },
            )
          }
        >
          <RefreshCw className="size-3.5" />
          Sync now
        </Button>
      ) : null}
    </div>
  )

  return (
    <SystemPanel
      id="atlassian-index"
      title="Atlassian knowledge index"
      description="Jira issues and Confluence pages indexed for @Holtkeeper and MCP tools"
      aside={aside}
    >
      <div className="p-3.5">
        {knowledge.isPending ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Placeholder key={i} className="h-24" />
            ))}
          </div>
        ) : knowledge.isError ? (
          <ErrorState error={knowledge.error} />
        ) : data ? (
          <div className="flex flex-col gap-3">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label="Jira issues"
                value={data.jira.indexedIssues}
                icon={<Database />}
                hint={`${plural(data.jira.projectCount, 'project')} · ${pct(
                  data.jira.indexedIssues,
                  data.jira.totalEstimated,
                  data.jira.backfillComplete,
                )}`}
              />
              <StatCard
                label="Confluence pages"
                value={data.confluence.indexedPages}
                icon={<FileText />}
                hint={`${plural(data.confluence.spaceCount, 'space')} · ${pct(
                  data.confluence.indexedPages,
                  data.confluence.totalEstimated,
                  data.confluence.backfillComplete,
                )}`}
              />
              <StatCard
                label="Embeddings"
                value={data.jira.embeddedIssues + data.confluence.embeddedPages}
                icon={<Sparkles />}
                hint={data.embeddingsEnabled ? 'hybrid vector + FTS' : 'lexical FTS only'}
              />
              <StatCard
                label="Requests (1h)"
                value={data.rateLimits.reduce((sum, r) => sum + r.requestsLastHour, 0)}
                icon={<Gauge />}
                hint={
                  data.throttledUntil && Date.parse(data.throttledUntil) > Date.now()
                    ? `cooling down until ${formatRelative(data.throttledUntil)}`
                    : data.lastSyncedAt
                      ? `last sweep ${formatRelative(data.lastSyncedAt)}`
                      : 'no sweep yet'
                }
              />
            </div>
          </div>
        ) : null}
      </div>
    </SystemPanel>
  )
}
