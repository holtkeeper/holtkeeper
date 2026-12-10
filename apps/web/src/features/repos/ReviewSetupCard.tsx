import type { RepoRef, RepoReviewSetup } from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'
import { CircleCheck, CircleDashed, RefreshCw } from 'lucide-react'
import type { ReactNode } from 'react'

import { messageOf } from '../../api/client.ts'
import { useCheckReviewSetup, useRepoUpdates } from '../../api/queries.ts'
import { formatRelative } from '../../lib/format.ts'
import { hubSearch } from '../../lib/repo-page.ts'
import { repoSplat } from '../../lib/repo.ts'
import { Button, CopyField, ErrorState, Placeholder, notify } from '../../ui/index.ts'
import { WebhookPanel } from './RepoUpdates.tsx'

function Step({ done, title, children }: { done: boolean; title: string; children?: ReactNode }) {
  const Icon = done ? CircleCheck : CircleDashed
  return (
    <li className="flex gap-2.5">
      <Icon
        aria-hidden
        className={`mt-0.5 size-4 shrink-0 ${done ? 'text-success' : 'text-warning'}`}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className="font-medium">
          {title}
          <span className="sr-only">{done ? ' (done)' : ' (to do)'}</span>
        </span>
        {done ? null : children}
      </div>
    </li>
  )
}

function WebhookStep({ repo }: { repo: RepoRef }) {
  const updates = useRepoUpdates(repo)
  if (updates.isPending) return <Placeholder className="h-24" />
  if (updates.isError) return <ErrorState error={updates.error} />
  return <WebhookPanel repo={repo} view={updates.data} />
}

const botText: Record<RepoReviewSetup['bot'], string> = {
  member: 'The bot is a member',
  missing: 'Invite the bot',
  'low-role': 'Give the bot the Developer role',
  unknown: 'Invite the bot',
}

/**
 * The automatic review setup of a repository as a checklist from `setup.missing`: invite the bot
 * (with Check again), set up the webhook, turn automatic review on. With `configurable` each step
 * carries its action; otherwise the reasons are shown read-only.
 */
export function ReviewSetupCard({
  repo,
  setup,
  configurable,
}: {
  repo: RepoRef
  setup: RepoReviewSetup
  configurable: boolean
}) {
  const check = useCheckReviewSetup()
  const missing = new Set(setup.missing)
  const recheck = () =>
    check.mutate(repo, {
      onSuccess: (next) =>
        next.bot === 'member'
          ? notify.success('The bot is a member')
          : notify.info(
              'Not a member yet',
              'Invite the bot with the Developer role, then check again.',
            ),
      onError: (error) => notify.error('Not checked', messageOf(error)),
    })
  return (
    <ol aria-label="Automatic review setup" className="flex flex-col gap-3 text-[12.5px]">
      <Step done={!missing.has('bot')} title={botText[setup.bot]}>
        <span className="text-muted">
          Add the bot to the project with at least the Developer role so it can read merge requests
          and post its review.
          {setup.checkedAt ? ` Last checked ${formatRelative(setup.checkedAt)}.` : ''}
        </span>
        {setup.botUsername ? <CopyField value={setup.botUsername} label="bot username" /> : null}
        {configurable ? (
          <Button
            size="sm"
            variant="secondary"
            className="self-start"
            isPending={check.isPending}
            onPress={recheck}
          >
            <RefreshCw className="size-3.5" />
            Check again
          </Button>
        ) : null}
      </Step>
      <Step done={!missing.has('webhook')} title="Set up the webhook">
        {configurable ? (
          <WebhookStep repo={repo} />
        ) : (
          <span className="text-muted">
            {setup.webhook === 'failing'
              ? 'The forge stopped delivering to the webhook.'
              : 'No webhook delivers merge request events yet.'}
          </span>
        )}
      </Step>
      <Step done={!missing.has('automatic')} title="Turn automatic review on">
        <span className="text-muted">
          {setup.offReason ?? 'Automatic review is turned off for this repository.'}
        </span>
        {configurable ? (
          <Link
            to="/repos/$"
            params={{ _splat: repoSplat(repo) }}
            search={hubSearch('rules', 'review')}
            className="self-start text-accent hover:underline"
          >
            Open Rules › Automatic review
          </Link>
        ) : null}
      </Step>
    </ol>
  )
}
