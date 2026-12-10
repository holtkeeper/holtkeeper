import type { RepoRef } from '@holtkeeper/api'

import { useReviewHistory } from '../../api/queries.ts'
import { formatDateTime, formatRelative } from '../../lib/format.ts'
import { Button, EmptyState, ErrorState, Placeholder, SideSheet, Tag } from '../../ui/index.ts'

/**
 * Saved versions of the rules page (and of the virtual REVIEW.md it replaced), newest first.
 * Restore puts a version's text in the editor without saving it.
 */
export function HistorySheet({
  repo,
  canManage,
  onRestore,
  onClose,
}: {
  repo: RepoRef
  canManage: boolean
  onRestore: (text: string) => void
  onClose: () => void
}) {
  const history = useReviewHistory(repo, true)
  const revisions = history.data?.revisions
  return (
    <SideSheet open onClose={onClose} title="History">
      {history.isError ? <ErrorState error={history.error} /> : null}
      {history.isPending ? <Placeholder className="h-40" /> : null}
      {revisions && !revisions.length ? (
        <EmptyState title="Not saved yet" description="The page is computed from the repository." />
      ) : null}
      {revisions?.length ? (
        <ol className="flex flex-col divide-y divide-line">
          {revisions.map((revision) => (
            <li
              key={`${revision.kind}:${revision.version}`}
              className="flex items-start gap-3 py-2.5"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-1.5 text-[13px]">
                  Version {revision.version}
                  <Tag>{revision.kind === 'page' ? 'Rules page' : 'Virtual REVIEW.md'}</Tag>
                </span>
                <span className="text-xs text-muted" title={formatDateTime(revision.at)}>
                  {revision.author} · {formatRelative(revision.at)}
                  {revision.note ? ` · ${revision.note}` : ''}
                </span>
              </span>
              {canManage ? (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => {
                    onRestore(revision.text)
                    onClose()
                  }}
                >
                  Restore
                </Button>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </SideSheet>
  )
}
