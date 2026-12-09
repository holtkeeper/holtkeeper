import type { ReleasePlan, ReleaseRepoView } from '@holtkeeper/api'
import { useState } from 'react'

import { formatRelative } from '../../lib/format.ts'
import { countLabel, entryGroups, planTasks } from '../../lib/releases.ts'
import { Markdown, SegmentedTabs } from '../../ui/index.ts'
import { BumpTag, EntryGroupsView, TaskList } from './parts.tsx'

type Step = ReleasePlan['step']

function Notes({ plan }: { plan: ReleasePlan }) {
  return (
    <details className="group rounded-lg border border-line">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs text-muted">
        <span className="font-medium text-foreground">What changed</span>
        <span>digest of the changelog</span>
      </summary>
      <div className="border-t border-line px-3 py-2">
        {plan.summary ? (
          <Markdown text={plan.summary} />
        ) : (
          <p className="text-sm text-muted">No notes.</p>
        )}
      </div>
    </details>
  )
}

/**
 * The unreleased version on top of the timeline, read only: the bump row (current → suggested
 * version, the bump and why), the pending changes grouped by type, their tasks and a digest of
 * them. With both changes on the target and a release candidate pending, a switch picks which one
 * it shows.
 */
export function NextCard({ view }: { view: ReleaseRepoView }) {
  const plans = [
    ...(view.version ? [{ step: 'version' as const, plan: view.version }] : []),
    ...(view.proposal ? [{ step: 'propose' as const, plan: view.proposal }] : []),
  ]
  const [chosen, setChosen] = useState<Step>()
  const current = plans.find((candidate) => candidate.step === chosen) ?? plans[0]

  if (!current)
    return (
      <section className="rounded-xl border border-dashed border-line-strong p-4">
        <h2 className="text-xs text-dim">Next</h2>
        <p className="mt-1 text-sm text-muted">
          Nothing to release: {view.row.latest?.tag ?? 'the target branch'} holds every change
          {view.settings.flow.mode === 'merge-request'
            ? ` and ${view.settings.flow.source} has nothing new`
            : ''}
          .
        </p>
      </section>
    )

  const { step, plan } = current
  const tasks = planTasks(plan.entries, view.issues)
  const leftOut = entryGroups(plan.entries).leftOut.length

  return (
    <section className="flex flex-col gap-4 rounded-xl border border-line-strong bg-panel p-4">
      <header className="flex flex-wrap items-center gap-3">
        <span className="text-xs text-dim">Next release</span>
        <div className="flex items-baseline gap-2">
          <span className="mono text-sm text-muted">{plan.current?.tag ?? 'no version'}</span>
          <span className="text-muted">→</span>
          <span className="mono text-xl font-semibold">{plan.tag ?? '—'}</span>
        </div>
        <BumpTag bump={plan.suggested.bump} />
        <span className="text-xs text-muted">
          {countLabel(plan.commitCount, plan.capped)} on{' '}
          <span className="mono">{plan.range.toLabel}</span>
          {step === 'version' && view.row.waitingSince
            ? ` · waiting since ${formatRelative(view.row.waitingSince)}`
            : ''}
        </span>
        {plans.length > 1 ? (
          <SegmentedTabs
            aria-label="Pending changes"
            className="ms-auto"
            items={plans.map((candidate) => ({
              id: candidate.step,
              label:
                candidate.step === 'version'
                  ? `Version · ${countLabel(view.row.unreleased, view.row.unreleasedCapped)}`
                  : `Release MR · ${countLabel(view.row.ahead, view.row.aheadCapped)}`,
            }))}
            selected={step}
            onSelect={(id) => setChosen(id === 'propose' ? 'propose' : 'version')}
          />
        ) : null}
      </header>
      {plan.suggested.reasons.length ? (
        <p className="-mt-2 text-xs text-dim">
          Bump from commit conventions:{' '}
          {plan.suggested.reasons.map((reason) => reason.because).join(' · ')}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(260px,340px)]">
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-xs text-dim">
              Changes · {countLabel(plan.commitCount, plan.capped)}
              {leftOut ? ` · ${leftOut} left out` : ''}
            </h3>
            {plan.compareUrl ? (
              <a
                href={plan.compareUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs text-muted hover:text-foreground hover:underline"
              >
                Compare
              </a>
            ) : null}
          </div>
          <EntryGroupsView entries={plan.entries} />
        </div>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2">
            <h3 className="text-xs text-dim">Tasks · {tasks.length}</h3>
            <TaskList tasks={tasks} />
          </div>
          <Notes plan={plan} />
        </div>
      </div>
    </section>
  )
}
