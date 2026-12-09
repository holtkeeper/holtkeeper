import type { DeployState, EnvironmentState, ReleaseRepoView } from '@holtkeeper/api'

import { useReleaseDeploy } from '../../api/queries.ts'
import { formatDateTime, formatRelative } from '../../lib/format.ts'
import { environmentTag } from '../../lib/release-overview.ts'
import { attemptLine } from '../../lib/release-timeline.ts'
import { Tag } from '../../ui/index.ts'

/**
 * Where the latest version runs: one card per configured environment with its deploy status, the
 * version it runs now, its job and the newest attempt. Read only; polls while a job runs.
 */
export function EnvironmentsPanel({ view }: { view: ReleaseRepoView }) {
  const tag = view.deploy?.tag
  const deploy = useReleaseDeploy(view.repo, tag, view.deploy)
  const configured = view.settings.deploy.environments
  if (!configured.length) return null
  const states = deploy.data?.environments ?? view.deploy?.environments ?? []
  return (
    <section aria-label="Environments" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-2">
        <h2 className="text-[13px] font-semibold">Environments</h2>
        <span className="text-xs text-muted">
          {tag ? (
            <>
              latest version <span className="mono">{tag}</span> · deploy jobs run from the tag
              pipeline
            </>
          ) : (
            'no version yet'
          )}
        </span>
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        {configured.map((settings) => {
          const summary = view.row.environments.find((env) => env.name === settings.name)
          const state = states.find((env) => env.name === settings.name)
          const status = state?.status ?? summary?.status ?? 'no-pipeline'
          const latest = state?.attempts[0]
          const duration = latest ? attemptLine(latest).duration : undefined
          return (
            <div
              key={settings.name}
              className="flex flex-col gap-1.5 rounded-xl border border-line bg-panel px-3 py-2.5"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="mono text-[13px] font-medium">{settings.name}</span>
                <Tag tone={environmentTag(status).tone} dot>
                  {environmentTag(status).label}
                </Tag>
                {summary?.tag ? (
                  <span className="mono text-xs text-muted">{summary.tag}</span>
                ) : null}
              </div>
              <div className="text-xs text-muted">
                Job <span className="mono">{settings.job ?? settings.name}</span>
                {latest ? (
                  <>
                    {' '}
                    · attempt{' '}
                    <a
                      href={latest.webUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mono hover:underline"
                    >
                      #{state.attempts.length}
                    </a>
                    {latest.startedAt ? ` ${formatRelative(latest.startedAt)}` : ''}
                    {duration ? ` · ${duration}` : ''}
                  </>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function Attempts({ environment }: { environment: EnvironmentState }) {
  if (!environment.attempts.length)
    return <p className="text-xs text-muted">Not run for this version yet.</p>
  return (
    <ol className="flex flex-col gap-1 text-xs">
      {environment.attempts.map((attempt, index) => {
        const line = attemptLine(attempt)
        return (
          <li key={attempt.jobId} className="flex flex-wrap items-center gap-2">
            <a
              href={attempt.webUrl}
              target="_blank"
              rel="noreferrer"
              className="mono w-7 text-muted hover:underline"
            >
              #{environment.attempts.length - index}
            </a>
            <Tag tone={line.tone} dot>
              {line.status}
            </Tag>
            {attempt.startedAt ? (
              <span className="min-w-0 text-muted">{formatDateTime(attempt.startedAt)}</span>
            ) : null}
            <span className="flex-1" />
            {line.duration ? <span className="mono text-dim">{line.duration}</span> : null}
          </li>
        )
      })}
    </ol>
  )
}

/** Deploys of one version, per environment: its status and every attempt of its job, read only. */
export function VersionDeploys({
  view,
  tag,
  initial,
}: {
  view: ReleaseRepoView
  tag: string
  initial?: DeployState | undefined
}) {
  const deploy = useReleaseDeploy(view.repo, tag, initial)
  const environments = deploy.data?.environments ?? initial?.environments ?? []
  if (!view.settings.deploy.environments.length || !environments.length)
    return <p className="text-sm text-muted">This repository deploys nowhere.</p>
  return (
    <div className="flex flex-col gap-3">
      {environments.map((environment) => (
        <div
          key={environment.name}
          className="flex flex-col gap-2 rounded-xl border border-line px-3 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="mono text-[13px] font-medium">{environment.name}</span>
            <Tag tone={environmentTag(environment.status).tone} dot>
              {environmentTag(environment.status).label}
            </Tag>
          </div>
          <Attempts environment={environment} />
        </div>
      ))}
    </div>
  )
}
