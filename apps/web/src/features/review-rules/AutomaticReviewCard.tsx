import type { RepoRef, RepoReviewInput, RepoReviewSettings } from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useRepoReview, useSetRepoReview } from '../../api/queries.ts'
import { reviewModeLabel, reviewSourceText } from '../../lib/review-rules.ts'
import {
  Button,
  ErrorState,
  Panel,
  Placeholder,
  Segmented,
  Tag,
  TextField,
  notify,
} from '../../ui/index.ts'

const editable = [
  { id: 'automatic', label: 'Automatic' },
  { id: 'requested', label: 'Offer on new MRs' },
  { id: 'quiet', label: 'Only when asked' },
] as const

type Choice = (typeof editable)[number]['id']

const choiceOf = (view: Pick<RepoReviewSettings, 'mode' | 'offer'>): Choice =>
  view.mode === 'automatic' ? 'automatic' : view.offer === false ? 'quiet' : 'requested'

const inputOf = (choice: Choice, reason: string): RepoReviewInput =>
  choice === 'automatic'
    ? { mode: 'automatic', ...(reason && { reason }) }
    : { mode: 'requested', offer: choice === 'requested', ...(reason && { reason }) }

/**
 * The Rules tab's Automatic review area: the repository's `mergeRequests.review` mode and where it
 * comes from. People who manage the repository pick Automatic, Offer on new MRs (requested with
 * the offer) or Only when asked (requested, nothing posted unasked), or go back to the inherited
 * mode.
 */
export function AutomaticReviewCard({ repo }: { repo: RepoRef }) {
  const view = useRepoReview(repo)
  const save = useSetRepoReview(repo)
  const [reason, setReason] = useState<string | undefined>(undefined)
  if (view.isError) return <ErrorState error={view.error} />
  if (!view.data) return <Placeholder className="h-32" />
  const data = view.data
  const text = reason ?? data.reason ?? ''
  const own = choiceOf(data)
  const done = {
    onSuccess: () => notify.success('Saved'),
    onError: (error: unknown) => notify.error('Not saved', messageOf(error)),
  }
  return (
    <Panel
      variant="flush"
      title="Automatic review"
      description="Whether new merge requests and pushes are reviewed on their own. Anyone can still ask for a review by mentioning the bot or pressing Start review."
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <Tag tone={data.mode === 'automatic' ? 'success' : 'warning'}>
            {reviewModeLabel(data.mode, data.offer)}
          </Tag>
          <span className="text-xs text-muted">{reviewSourceText(data)}</span>
        </div>
        <div
          className={`flex flex-col gap-3 ${data.canEdit ? '' : 'opacity-70'}`}
          inert={!data.canEdit}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              aria-label="Automatic review"
              options={editable}
              value={own}
              onChange={(choice) => save.mutate(inputOf(choice, text), done)}
            />
            {data.source === 'inherited' ? (
              <Button
                variant="ghost"
                size="sm"
                isDisabled={save.isPending}
                onPress={() => save.mutate(inputOf(own, ''), done)}
              >
                Use for this repository
              </Button>
            ) : null}
            {data.source === 'repository' ? (
              <Button
                variant="ghost"
                size="sm"
                isDisabled={save.isPending}
                onPress={() => save.mutate({ inherit: true }, done)}
              >
                Use the inherited mode
              </Button>
            ) : null}
          </div>
          {data.mode === 'requested' ? (
            <div className="flex flex-wrap items-end gap-2">
              <TextField
                label="Reason"
                value={text}
                onChange={setReason}
                placeholder="Large generated diffs"
                className="max-w-md flex-1"
              />
              <Button
                variant="secondary"
                size="sm"
                isDisabled={save.isPending || text === (data.reason ?? '')}
                onPress={() =>
                  save.mutate(inputOf(own, text.trim()), {
                    ...done,
                    onSettled: () => setReason(undefined),
                  })
                }
              >
                Save reason
              </Button>
            </div>
          ) : null}
        </div>
        <p className="text-xs text-muted">
          Authors can turn automatic review off for their own merge requests in{' '}
          <Link to="/account/$section" params={{ section: 'reviews' }} className="underline">
            Account › Reviews
          </Link>
          .
        </p>
      </div>
    </Panel>
  )
}
