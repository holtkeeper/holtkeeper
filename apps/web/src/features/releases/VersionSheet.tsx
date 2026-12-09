import type {
  ReleaseRepoView,
  ReleaseVersion,
  ReleaseVersionDetailView,
  RepoRef,
} from '@holtkeeper/api'
import { useNavigate } from '@tanstack/react-router'
import { ExternalLink, GitCompare } from 'lucide-react'
import { useState } from 'react'

import { useReleaseVersion } from '../../api/queries.ts'
import { formatDate, shortSha } from '../../lib/format.ts'
import { liveOn, versionTicks } from '../../lib/release-timeline.ts'
import { countLabel } from '../../lib/releases.ts'
import { repoKey } from '../../lib/repo.ts'
import {
  ErrorState,
  KeyValue,
  Markdown,
  Placeholder,
  SideSheet,
  quietActionsOf,
} from '../../ui/index.ts'
import { VersionDeploys } from './DeployStrip.tsx'
import { BumpTag, TaskList } from './parts.tsx'
import { deployProgress } from './version-progress.ts'

type Section = 'deploys' | 'changelog' | 'tasks'

const sections: readonly Section[] = ['deploys', 'changelog', 'tasks']

function DeploysSection({ view, data }: { view: ReleaseRepoView; data: ReleaseVersionDetailView }) {
  return (
    <div className="flex flex-col gap-5">
      <VersionDeploys view={view} tag={data.tag} initial={data.deploy} />
      <section className="flex flex-col gap-2">
        <h3 className="text-xs text-dim">Version</h3>
        <KeyValue
          rows={[
            {
              label: 'Tag',
              value: (
                <>
                  <span className="mono">{data.tag}</span>
                  {view.row.target ? (
                    <span className="text-xs text-muted">on {view.row.target}</span>
                  ) : null}
                </>
              ),
            },
            { label: 'Bump', value: <BumpTag bump={data.bump} /> },
            {
              label: 'Since',
              value: (
                <>
                  {data.previous ? <span className="mono">{data.previous}</span> : 'first version'}
                  <span className="text-xs text-muted">
                    {countLabel(data.commitCount, data.capped)}
                  </span>
                </>
              ),
            },
            { label: 'Commit', value: <span className="mono">{shortSha(data.sha)}</span> },
            { label: 'Released', value: data.date ? formatDate(data.date) : undefined },
          ]}
        />
      </section>
    </div>
  )
}

/**
 * One version in the side sheet, read only: where it runs now as the progress bar, tabs for
 * deploys (each attempt of each environment's job and the version facts), changelog and tasks.
 * J and K step through the versions of the table behind it.
 */
export function VersionSheet({
  repo,
  view,
  version,
  onClose,
  ...position
}: {
  repo: RepoRef
  view: ReleaseRepoView
  version: ReleaseVersion
  onClose: () => void
  index?: number
  total?: number
  onPrevious?: () => void
  onNext?: () => void
}) {
  const detail = useReleaseVersion(repo, version.tag)
  const [section, setSection] = useState<Section>('deploys')
  const progress = deployProgress(versionTicks(version, view.row.environments))
  const live = liveOn(view.row.environments, version.tag)
  const compareUrl = detail.data?.compareUrl
  const data = detail.data
  const navigate = useNavigate()
  const quiet = quietActionsOf([
    {
      label: 'Compare versions',
      icon: GitCompare,
      onPress: () =>
        void navigate({
          to: '/releases/compare',
          search: {
            repo: repoKey(repo),
            ...(version.previous ? { from: version.previous } : {}),
            to: version.tag,
          },
        }),
    },
    ...(compareUrl
      ? [
          {
            label: 'Forge diff',
            icon: ExternalLink,
            onPress: () => window.open(compareUrl, '_blank', 'noreferrer'),
          },
        ]
      : []),
  ])
  return (
    <SideSheet
      open
      onClose={onClose}
      id={version.tag}
      copyId={version.tag}
      title={repo.path}
      {...position}
      {...(progress
        ? {
            progress: {
              segments: progress.segments,
              label: live.length ? `Live on ${live.join(', ')}` : progress.label,
            },
          }
        : {})}
      {...(quiet ? { quietActions: quiet } : {})}
      tabs={{
        items: [
          { id: 'deploys', label: 'Deploys' },
          {
            id: 'changelog',
            label: 'Changelog',
            ...(data ? { badge: data.entries.filter((entry) => entry.included).length } : {}),
          },
          { id: 'tasks', label: 'Tasks', badge: version.tickets.length },
        ],
        selected: section,
        onSelect: (id) => setSection(sections.find((candidate) => candidate === id) ?? 'deploys'),
        'aria-label': 'Version details',
      }}
    >
      {detail.isPending ? (
        <Placeholder className="h-24" />
      ) : detail.isError ? (
        <ErrorState error={detail.error} />
      ) : section === 'tasks' ? (
        <TaskList tasks={detail.data.tasks} />
      ) : section === 'changelog' ? (
        detail.data.changelog.trim() ? (
          <Markdown text={detail.data.changelog} />
        ) : (
          <p className="text-sm text-muted">No entries.</p>
        )
      ) : (
        <DeploysSection view={view} data={detail.data} />
      )}
    </SideSheet>
  )
}
