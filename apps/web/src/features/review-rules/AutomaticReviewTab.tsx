import type {
  MergeRequestReviewMode,
  RepoRef,
  RepoReviewInput,
  RepoReviewSettings,
} from '@holtkeeper/api'
import { Link } from '@tanstack/react-router'
import { Info } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useRepoReview, useSetRepoReview } from '../../api/queries.ts'
import {
  offerCommentOf,
  reviewModeColumn,
  reviewModeColumns,
  reviewModeLabel,
  reviewModeTable,
} from '../../lib/review-rules.ts'
import {
  Button,
  Checkbox,
  ErrorState,
  Markdown,
  Panel,
  Placeholder,
  RadioGroup,
  TextField,
  notify,
} from '../../ui/index.ts'

interface Draft {
  mode: MergeRequestReviewMode
  offer: boolean
  reason: string
}

const draftOf = (view: RepoReviewSettings): Draft => ({
  mode: view.mode,
  offer: view.offer !== false,
  reason: view.reason ?? '',
})

const inputOf = (draft: Draft): RepoReviewInput => {
  const reason = draft.reason.trim()
  return draft.mode === 'automatic'
    ? { mode: 'automatic', ...(reason && { reason }) }
    : { mode: 'requested', offer: draft.offer, ...(reason && { reason }) }
}

const sameDraft = (a: Draft, b: Draft) =>
  a.mode === b.mode &&
  (a.mode === 'automatic' || a.offer === b.offer) &&
  a.reason.trim() === b.reason.trim()

function SourceLine({
  view,
  onInherit,
  onOwn,
  isPending,
}: {
  view: RepoReviewSettings
  onInherit: () => void
  onOwn: () => void
  isPending: boolean
}) {
  const parent = view.inherited
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
      {view.source === 'repository' ? (
        <>
          Set here for this repository.
          {parent ? (
            <span>
              {parent.pattern ? (
                <>
                  The group <b className="font-medium text-foreground">{parent.pattern}</b> says
                </>
              ) : (
                'The default is'
              )}{' '}
              {reviewModeLabel(parent)}.
            </span>
          ) : null}
          {view.canEdit ? (
            <Button size="sm" variant="ghost" isDisabled={isPending} onPress={onInherit}>
              {parent?.pattern ? "Use the group's setting" : 'Use the default'}
            </Button>
          ) : null}
        </>
      ) : view.source === 'inherited' ? (
        <>
          Inherited from <b className="font-medium text-foreground">{view.pattern}</b>.
          {view.canEdit ? (
            <Button size="sm" variant="ghost" isDisabled={isPending} onPress={onOwn}>
              Set for this repository
            </Button>
          ) : null}
        </>
      ) : (
        "Holtkeeper's default; saving sets it for this repository."
      )}
    </p>
  )
}

function CommentPreview({ draft, bot }: { draft: Draft; bot: string | undefined }) {
  if (draft.mode === 'automatic')
    return (
      <p className="text-xs text-muted">
        Reviews are posted on their own; there is no offer comment.
      </p>
    )
  if (!draft.offer)
    return (
      <p className="text-xs text-muted">
        Nothing is posted on new merge requests. Mentions and commands are still answered.
      </p>
    )
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-raise p-3">
      <div className="flex items-center gap-2 text-xs">
        <span
          aria-hidden
          className="flex size-5 items-center justify-center rounded-full bg-accent text-[10px] font-semibold text-accent-foreground"
        >
          H
        </span>
        <span className="font-medium">Holtkeeper</span>
        <span className="text-dim">just now</span>
      </div>
      <Markdown
        text={offerCommentOf({ reason: draft.reason, ...(bot && { bot }) })}
        className="text-[12.5px]"
      />
      <span className="self-start rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-foreground">
        Start review
      </span>
    </div>
  )
}

function ModeTable({ draft }: { draft: Draft }) {
  const current = reviewModeColumn(draft)
  return (
    <table className="w-full text-left text-xs">
      <thead>
        <tr>
          <th scope="col" className="py-1.5 pr-2 font-normal text-dim">
            <span className="sr-only">Event</span>
          </th>
          {reviewModeColumns.map((column) => (
            <th
              key={column.id}
              scope="col"
              className={`px-2 py-1.5 font-medium ${column.id === current ? 'rounded-t-md bg-accent-soft text-accent-soft-foreground' : 'text-muted'}`}
            >
              {column.label}
              {column.id === current ? <span className="sr-only"> (this repository)</span> : null}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {reviewModeTable.map((row) => (
          <tr key={row.event} className="border-t border-line">
            <th scope="row" className="py-1.5 pr-2 font-normal text-muted">
              {row.event}
            </th>
            {reviewModeColumns.map((column) => (
              <td
                key={column.id}
                className={`px-2 py-1.5 ${column.id === current ? 'bg-accent-soft' : ''} ${row.outcome[column.id] === 'Nothing' ? 'text-dim' : ''}`}
              >
                {row.outcome[column.id]}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Form({
  repo,
  view,
  bot,
}: {
  repo: RepoRef
  view: RepoReviewSettings
  bot: string | undefined
}) {
  const save = useSetRepoReview(repo)
  const saved = draftOf(view)
  const [draft, setDraft] = useState<Draft>(saved)
  const dirty = !sameDraft(draft, saved)
  const done = {
    onSuccess: () => notify.success('Saved'),
    onError: (error: unknown) => notify.error('Not saved', messageOf(error)),
  }
  const locked = !view.canEdit
  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <form
        aria-label="Automatic review"
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault()
          save.mutate(inputOf(draft), done)
        }}
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-[15px] font-semibold">When Holtkeeper reviews merge requests</h2>
          <SourceLine
            view={view}
            isPending={save.isPending}
            onInherit={() => save.mutate({ inherit: true }, done)}
            onOwn={() => save.mutate(inputOf(draft), done)}
          />
        </div>
        <RadioGroup
          label="Review mode"
          isDisabled={locked}
          value={draft.mode}
          onChange={(mode) => setDraft({ ...draft, mode })}
          options={[
            {
              id: 'automatic',
              label: 'Automatic',
              description:
                'Every new merge request and every push gets a review. Authors can turn it off for their own merge requests or for one merge request.',
            },
            {
              id: 'requested',
              label: 'Only when someone asks',
              description: `A review starts from the Start review button, a mention ${bot ? `@${bot} review` : 'of the bot'} or /holtkeeper review.`,
            },
          ]}
        />
        {draft.mode === 'requested' ? (
          <div className="ml-7 flex flex-col gap-3 border-l border-line pl-4">
            <div className="flex flex-col gap-1">
              <Checkbox
                label="Offer a review on new merge requests"
                isSelected={draft.offer}
                isDisabled={locked}
                onChange={(offer) => setDraft({ ...draft, offer })}
              />
              <p className="pl-7 text-xs text-muted">
                Holtkeeper writes one comment with a Start review button. Unticked, it writes
                nothing on merge requests until someone asks; mentions and commands are still
                answered.
              </p>
            </div>
            <TextField
              label="Reason, shown in the comment and here (optional)"
              value={draft.reason}
              onChange={(reason) => setDraft({ ...draft, reason })}
              placeholder="Generated code only"
              isDisabled={locked}
              className="max-w-md"
            />
          </div>
        ) : null}
        {draft.mode === 'requested' && !draft.offer ? (
          <p className="flex items-start gap-2 rounded-lg border border-line bg-raise px-3 py-2 text-xs text-muted">
            <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            This replaces the former read-only and silent settings: nothing is posted on its own,
            nothing is auto-approved, and a review still runs when someone asks for it.
          </p>
        ) : null}
        {view.canEdit ? (
          <div className="flex gap-2">
            <Button type="submit" variant="primary" isDisabled={!dirty} isPending={save.isPending}>
              Save
            </Button>
            <Button variant="ghost" isDisabled={!dirty} onPress={() => setDraft(saved)}>
              Cancel
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted">
            Changing this needs Settings write on the repository.
          </p>
        )}
      </form>
      <aside className="flex flex-col gap-5">
        <Panel variant="flush" title="The comment on a new merge request">
          <CommentPreview draft={draft} bot={bot} />
        </Panel>
        <Panel variant="flush" title="What happens on a merge request">
          <div className="flex flex-col gap-2">
            <ModeTable draft={draft} />
            <p className="text-xs text-muted">
              Authors can still turn reviews off for their own merge requests in{' '}
              <Link to="/account/$section" params={{ section: 'reviews' }} className="underline">
                Account › Reviews
              </Link>
              , or for one merge request with its No auto-review button.
            </p>
          </div>
        </Panel>
      </aside>
    </div>
  )
}

/**
 * The hub's Automatic review tab: whether Holtkeeper reviews every merge request on its own or
 * only when someone asks, and in that case whether it offers a review on new merge requests (one
 * comment with a Start review button) or posts nothing unasked. Shows where the setting comes
 * from with a way back to the group's setting, a preview of the offer comment and what each mode
 * does on a merge request. Changing it needs `canEdit`.
 */
export function AutomaticReviewTab({ repo, bot }: { repo: RepoRef; bot?: string | undefined }) {
  const view = useRepoReview(repo)
  if (view.isError) return <ErrorState error={view.error} />
  if (!view.data) return <Placeholder className="h-64" />
  return <Form key={JSON.stringify(view.data)} repo={repo} view={view.data} bot={bot} />
}
