import type {
  OnboardingAddResult,
  OnboardingInvite,
  OnboardingPackageSource,
  OnboardingRepository,
  OnboardingState,
} from '@holtkeeper/api'
import { useLocation, useNavigate, useSearch } from '@tanstack/react-router'
import { Check, ExternalLink, X } from 'lucide-react'
import { type ReactNode, useState } from 'react'

import { messageOf } from '../../api/client.ts'
import {
  useOnboarding,
  useOnboardingAdd,
  useOnboardingCheck,
  useOnboardingInvite,
  useOnboardingPackages,
  useOnboardingRepositories,
} from '../../api/queries.ts'
import { plural } from '../../lib/format.ts'
import {
  type AddReposSearch,
  type OnboardingReview,
  MAX_ONBOARDING,
  blockedText,
  connectHref,
  inviteRequest,
  missingSources,
  notReadyText,
  reviewInputOf,
  webhookable,
} from '../../lib/onboarding.ts'
import { useDebounced } from '../../lib/use-debounced.ts'
import {
  Button,
  Checkbox,
  CopyButton,
  EmptyState,
  ErrorState,
  LinkButton,
  Notice,
  Page,
  Placeholder,
  RadioGroup,
  SearchInput,
  Tag,
  buttonClass,
  notify,
} from '../../ui/index.ts'
import { useSession } from '../shell/session.ts'
import { AddRepoDialog } from './AddRepoDialog.tsx'

type Ready = Extract<OnboardingState, { available: true }>

const connectFailures: Record<NonNullable<AddReposSearch['connect']>, string> = {
  denied: 'You did not allow access on GitLab. Nothing was changed.',
  expired: 'The attempt took too long or was started in another session. Try again.',
  'other-account':
    'GitLab is signed in with another account than the one you use here. Switch accounts on GitLab and try again.',
  failed: 'GitLab did not complete the connection. Try again.',
}

const unavailable: Record<Extract<OnboardingState, { available: false }>['reason'], string> = {
  'no-forge': 'No GitLab forge serves the accounts people sign in with. An admin can connect one.',
  'no-account': 'This account has no GitLab identity, so it cannot pick your GitLab projects.',
  'not-supported': 'This server does not let people connect their GitLab account.',
}

const botTags = {
  ok: { tone: 'success', label: 'Bot has access' },
  missing: { tone: 'warning', label: 'Bot not invited' },
  'low-role': { tone: 'warning', label: 'Bot role too low' },
  unknown: { tone: 'default', label: 'Bot access unknown' },
} as const

function Step({
  number,
  title,
  description,
  done,
  waiting,
  children,
}: {
  number: number
  title: string
  description: string
  done: boolean
  /** Why the step cannot start yet; replaces its content. */
  waiting?: string | undefined
  children: ReactNode
}) {
  const id = `add-step-${number}`
  return (
    <li className="flex gap-3 border-t border-line py-5 first:border-t-0">
      <span
        aria-hidden
        className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
          done
            ? 'bg-accent text-accent-foreground'
            : waiting
              ? 'border border-line text-dim'
              : 'border border-accent text-accent'
        }`}
      >
        {done ? <Check className="size-3.5" /> : number}
      </span>
      <section aria-labelledby={id} className="flex min-w-0 flex-1 flex-col gap-3">
        <header>
          <h2 id={id} className="text-[14px] font-semibold">
            {title}
            {done ? <span className="sr-only"> (done)</span> : null}
          </h2>
          <p className="text-xs text-muted">{description}</p>
        </header>
        {waiting ? <p className="text-xs text-dim">{waiting}</p> : children}
      </section>
    </li>
  )
}

function ConnectLink({
  state,
  access,
  children,
}: {
  state: Ready
  access: 'read' | 'write'
  children: ReactNode
}) {
  const href = useLocation({ select: (location) => location.href })
  return (
    <a
      href={connectHref(state.connectUrl, href, access)}
      className={buttonClass('primary', 'sm', 'self-start')}
    >
      {children}
    </a>
  )
}

function Picker({
  picked,
  onToggle,
}: {
  picked: readonly string[]
  onToggle: (path: string) => void
}) {
  const [text, setText] = useState('')
  const search = useDebounced(text.trim(), 300)
  const list = useOnboardingRepositories(search, true)
  const entries = list.data?.entries ?? []
  const full = picked.length >= MAX_ONBOARDING
  return (
    <div className="flex flex-col gap-2">
      <SearchInput
        aria-label="Search your GitLab projects"
        placeholder="Search your GitLab projects"
        value={text}
        onChange={setText}
      />
      {list.isError ? (
        <ErrorState error={list.error} />
      ) : list.isPending ? (
        <Placeholder className="h-40" />
      ) : entries.length === 0 ? (
        <p className="text-xs text-muted">
          {search ? 'No project matches.' : 'You manage no project on GitLab yet.'}
        </p>
      ) : (
        <ul
          aria-label="Your GitLab projects"
          className="flex max-h-72 flex-col overflow-y-auto rounded-xl border border-line py-1"
        >
          {entries.map((entry) => {
            const selected = picked.includes(entry.path)
            return (
              <li key={entry.path}>
                <button
                  type="button"
                  aria-pressed={selected}
                  disabled={entry.added || (full && !selected)}
                  onClick={() => onToggle(entry.path)}
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-raise disabled:cursor-default disabled:opacity-50 ${selected ? 'bg-raise' : ''}`}
                >
                  <span className="mono min-w-0 flex-1 truncate text-[12.5px]">{entry.path}</span>
                  {entry.added ? (
                    <span className="text-[11px] text-muted">already added</span>
                  ) : selected ? (
                    <Check aria-hidden className="size-3.5 shrink-0 text-accent" />
                  ) : null}
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {full ? (
        <p className="text-xs text-muted">
          {MAX_ONBOARDING} repositories at most in one round. Add the rest afterwards.
        </p>
      ) : null}
    </div>
  )
}

function InviteRow({
  path,
  detail,
  invite,
  blocked,
  action,
}: {
  path: string
  detail?: ReactNode
  invite: OnboardingInvite
  blocked?: string | undefined
  action?: ReactNode
}) {
  const tag = botTags[invite.bot]
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="mono truncate text-[12.5px]">{path}</span>
        {blocked || detail ? (
          <span className="text-[11px] text-muted">{blocked ?? detail}</span>
        ) : null}
      </div>
      {blocked ? <Tag tone="danger">Cannot be added</Tag> : <Tag tone={tag.tone}>{tag.label}</Tag>}
      {!blocked && invite.bot !== 'ok' && invite.membersUrl ? (
        <a
          href={invite.membersUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs underline"
        >
          Members
          <ExternalLink aria-hidden className="size-3" />
          <span className="sr-only">of {path} on GitLab</span>
        </a>
      ) : null}
      {action}
    </li>
  )
}

/** Inviting the bot where it is missing: as the viewer in one click, else by hand or by asking. */
function InviteActions({
  state,
  invites,
  purpose,
  onRecheck,
  isChecking,
}: {
  state: Ready
  invites: readonly (OnboardingInvite & { path: string })[]
  purpose: 'review' | 'packages'
  onRecheck: () => void
  isChecking: boolean
}) {
  const invite = useOnboardingInvite()
  const mine = invites.filter((each) => each.youCanInvite)
  const others = invites.filter((each) => !each.youCanInvite)
  const role = purpose === 'review' ? 'Developer' : 'Reporter'
  const run = () =>
    invite.mutate(
      { paths: mine.map((each) => each.path), purpose },
      {
        onSuccess: (failed) => {
          const [first] = failed
          if (first)
            notify.error(
              `Not invited to ${plural(failed.length, 'project')}`,
              `${first.path}: ${messageOf(first.error)}`,
            )
          else notify.success('Bot invited')
        },
      },
    )
  return (
    <div className="flex flex-col gap-3">
      {mine.length && state.canInvite ? (
        state.connected === 'write' ? (
          <Button
            variant="primary"
            size="sm"
            className="self-start"
            isPending={invite.isPending}
            onPress={run}
          >
            Invite the bot to {plural(mine.length, 'project')}
          </Button>
        ) : (
          <div className="flex flex-col gap-1.5">
            <ConnectLink state={state} access="write">
              Allow Holtkeeper to invite the bot
            </ConnectLink>
            <p className="text-xs text-muted">
              GitLab asks for wider access once. Holtkeeper uses it only to invite the bot and
              create webhooks, and gives it back when you finish here or after an hour.
            </p>
          </div>
        )
      ) : null}
      {mine.length ? (
        <p className="text-xs text-muted">
          {state.canInvite ? 'Or by hand: open' : 'Open'} <b>Members</b>, choose{' '}
          <b>Invite members</b>, enter <span className="mono">@{state.bot.username}</span> with the
          role <b>{role}</b>, then check again.
        </p>
      ) : null}
      {others.length ? (
        <p className="text-xs text-muted">
          You cannot invite members to {plural(others.length, 'project')}. Send this to a maintainer
          there.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" isPending={isChecking} onPress={onRecheck}>
          Check again
        </Button>
        <CopyButton text={() => `@${state.bot.username}`}>Copy bot name</CopyButton>
        {others.length ? (
          <CopyButton text={() => inviteRequest(state.bot.username, others)}>
            Copy message for a maintainer
          </CopyButton>
        ) : null}
      </div>
    </div>
  )
}

function BotStep({
  state,
  check,
  webhook,
  onWebhook,
  onRemove,
}: {
  state: Ready
  webhook: boolean
  onWebhook: (wanted: boolean) => void
  check: ReturnType<typeof useOnboardingCheck>
  onRemove: (path: string) => void
}) {
  if (check.isError) return <ErrorState error={check.error} />
  if (!check.data)
    return (
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted">Asking GitLab who has access…</p>
        <Placeholder className="h-24" />
      </div>
    )
  const repositories = check.data.repositories
  const missing = repositories.filter((each) => !each.blocked && each.bot !== 'ok')
  const hookable = webhookable(repositories)
  return (
    <div className="flex flex-col gap-3">
      <ul
        aria-label="Bot access per repository"
        className="flex flex-col divide-y divide-line rounded-xl border border-line"
      >
        {repositories.map((each) => (
          <InviteRow
            key={each.path}
            path={each.path}
            invite={each}
            blocked={blockedText(each, state.manageRole)}
            detail={each.yourRole ? `You are ${each.yourRole}` : undefined}
            action={
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                aria-label={`Remove ${each.path}`}
                onPress={() => onRemove(each.path)}
              >
                <X className="size-3.5" />
              </Button>
            }
          />
        ))}
      </ul>
      {missing.length ? (
        <InviteActions
          state={state}
          invites={missing}
          purpose="review"
          onRecheck={() => void check.refetch()}
          isChecking={check.isFetching}
        />
      ) : null}
      {state.canWebhook && hookable.length ? (
        <div className="flex flex-col gap-1.5">
          {state.connected === 'write' ? (
            <Checkbox
              label={`Create a webhook in ${plural(hookable.length, 'project')}`}
              isSelected={webhook}
              onChange={onWebhook}
            />
          ) : missing.some((each) => each.youCanInvite) && state.canInvite ? null : (
            <ConnectLink state={state} access="write">
              Allow Holtkeeper to create webhooks
            </ConnectLink>
          )}
          <p className="text-xs text-muted">
            Optional. With a webhook Holtkeeper hears about merge requests at once; without it, it
            asks GitLab every few minutes. Holtkeeper creates it as you, where you are a Maintainer,
            when you add the repositories. The bot stays a Developer.
          </p>
        </div>
      ) : null}
    </div>
  )
}

function ReviewStep({
  bot,
  review,
  repositories,
  onChange,
}: {
  bot: string
  review: OnboardingReview
  repositories: readonly OnboardingRepository[]
  onChange: (review: OnboardingReview) => void
}) {
  const locked = repositories.filter((each) => each.reviewLocked)
  return (
    <div className="flex flex-col gap-3">
      <RadioGroup
        label="Review mode"
        value={review}
        onChange={onChange}
        options={[
          {
            id: 'automatic',
            label: 'Automatic',
            description: 'Every new merge request and every push gets a review.',
          },
          {
            id: 'offer',
            label: 'Offer a review',
            description:
              'Holtkeeper writes one comment with a Start review button on new merge requests.',
          },
          {
            id: 'asked',
            label: 'Only when someone asks',
            description: `Nothing is posted until someone writes @${bot} review or /holtkeeper review.`,
          },
        ]}
      />
      {locked.length ? (
        <Notice title={`${plural(locked.length, 'repository', 'repositories')} stay quiet`}>
          A broader rule allows reviews there only when asked:{' '}
          {locked
            .map((each) =>
              each.reviewLocked?.reason ? `${each.path} (${each.reviewLocked.reason})` : each.path,
            )
            .join(', ')}
          . Ask an admin to change it.
        </Notice>
      ) : null}
    </div>
  )
}

const packageList = (source: OnboardingPackageSource) =>
  source.packages.length > 3
    ? `${source.packages.slice(0, 3).join(', ')} and ${source.packages.length - 3} more`
    : source.packages.join(', ')

function PackagesStep({
  state,
  packages,
}: {
  state: Ready
  packages: ReturnType<typeof useOnboardingPackages>
}) {
  if (packages.isError) return <ErrorState error={packages.error} />
  if (!packages.data)
    return (
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted">Reading lockfiles and go.mod files…</p>
        <Placeholder className="h-20" />
      </div>
    )
  const { sources, unresolved, unread } = packages.data
  const missing = missingSources(sources)
  return (
    <div className="flex flex-col gap-3">
      {missing.length ? (
        <>
          <p className="text-xs">
            The bot cannot read {missing.length} of{' '}
            {plural(sources.length, 'package repository', 'package repositories')}. Their public
            API, docs and changes stay unknown to reviews and to agents over MCP.
          </p>
          <ul
            aria-label="Package repositories without access"
            className="flex max-h-80 flex-col divide-y divide-line overflow-y-auto rounded-xl border border-line"
          >
            {missing.map((source) => (
              <InviteRow
                key={source.path}
                path={source.path}
                invite={source}
                detail={packageList(source)}
              />
            ))}
          </ul>
          <InviteActions
            state={state}
            invites={missing}
            purpose="packages"
            onRecheck={() => void packages.refetch()}
            isChecking={packages.isFetching}
          />
        </>
      ) : (
        <p className="text-xs text-muted">
          {sources.length
            ? `The bot can read all ${plural(sources.length, 'package repository', 'package repositories')}.`
            : 'No private packages found in lockfiles or go.mod files.'}
        </p>
      )}
      {unresolved.length ? (
        <Notice title={`${plural(unresolved.length, 'package')} without a known repository`}>
          You cannot see where these come from, or the lockfile does not say:{' '}
          {unresolved.slice(0, 10).join(', ')}
          {unresolved.length > 10 ? ` and ${unresolved.length - 10} more` : ''}.
        </Notice>
      ) : null}
      {unread.length ? (
        <Notice tone="warning" title="Some repositories could not be read">
          {unread.join(', ')}
        </Notice>
      ) : null}
    </div>
  )
}

function Added({ result }: { result: OnboardingAddResult }) {
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Notice
        tone="success"
        title={`${plural(result.added.length, 'repository', 'repositories')} added`}
      >
        Holtkeeper picks them up within about half an hour and analyses them one after another.
        Reviews follow the mode you chose from the next merge request on.
      </Notice>
      {result.webhookFailed.length ? (
        <Notice tone="warning" title="Some webhooks were not created">
          Holtkeeper asks GitLab for changes there instead.{' '}
          {result.webhookFailed.map((each) => `${each.path}: ${each.error}`).join('; ')}
        </Notice>
      ) : null}
      <ul className="flex flex-col divide-y divide-line rounded-xl border border-line">
        {result.added.map((repo) => (
          <li key={repo.path} className="flex items-center gap-3 px-3 py-2">
            <span className="mono min-w-0 flex-1 truncate text-[12.5px]">{repo.path}</span>
            <LinkButton
              to="/repos/$"
              params={{ _splat: `${repo.forge}/${repo.path}` }}
              size="sm"
              variant="ghost"
            >
              Open
            </LinkButton>
          </li>
        ))}
      </ul>
      <LinkButton to="/repos" variant="primary" className="self-start">
        All repositories
      </LinkButton>
    </div>
  )
}

function Steps({ state }: { state: Ready }) {
  const search = useSearch({ from: '/app/repos/add' })
  const navigate = useNavigate()
  const add = useOnboardingAdd()
  const picked = search.repos ?? []
  const review = search.review ?? 'automatic'
  const connected = state.connected !== undefined
  const check = useOnboardingCheck(picked, connected)
  const repositories = check.data?.repositories
  const addable = (repositories ?? []).filter((each) => !each.blocked)
  const packages = useOnboardingPackages(picked, connected && addable.length > 0)
  const webhook =
    state.canWebhook &&
    state.connected === 'write' &&
    search.webhook !== false &&
    webhookable(addable).length > 0
  const notReady = connected ? notReadyText(picked, repositories) : 'Connect GitLab first.'
  const set = (patch: { [K in keyof AddReposSearch]: AddReposSearch[K] | undefined }) => {
    const { connect: _, ...rest } = search
    void navigate({ to: '/repos/add', search: { ...rest, ...patch }, replace: true })
  }
  const toggle = (path: string) =>
    set({
      repos: picked.includes(path) ? picked.filter((each) => each !== path) : [...picked, path],
    })
  if (add.data) return <Added result={add.data} />
  const choose = !connected
    ? 'Connect GitLab first.'
    : picked.length
      ? undefined
      : 'Choose repositories first.'
  return (
    <div className="flex max-w-3xl flex-col">
      {search.connect ? (
        <Notice tone="warning" title="GitLab is not connected">
          {connectFailures[search.connect]}
        </Notice>
      ) : null}
      <ol className="m-0 flex list-none flex-col p-0">
        <Step
          number={1}
          title="Choose repositories"
          description={`GitLab projects where you are ${state.manageRole} or higher.`}
          done={connected && picked.length > 0}
        >
          {connected ? (
            <Picker picked={picked} onToggle={toggle} />
          ) : (
            <div className="flex flex-col gap-1.5">
              <ConnectLink state={state} access="read">
                Connect GitLab
              </ConnectLink>
              <p className="text-xs text-muted">
                Holtkeeper reads your projects as you, for an hour at most. Nobody else sees the
                list.
              </p>
            </div>
          )}
        </Step>
        <Step
          number={2}
          title="Give the bot access"
          description={`@${state.bot.username} reads the code and comments on merge requests. It needs the Developer role.`}
          done={!notReady}
          waiting={choose}
        >
          <BotStep
            state={state}
            check={check}
            webhook={webhook}
            onWebhook={(wanted) => set({ webhook: wanted ? undefined : false })}
            onRemove={toggle}
          />
        </Step>
        <Step
          number={3}
          title="Decide when it reviews"
          description="You can change this later on each repository's Automatic review tab."
          done={!notReady}
          waiting={choose}
        >
          <ReviewStep
            bot={state.bot.username}
            review={review}
            repositories={addable}
            onChange={(next) => set({ review: next })}
          />
        </Step>
        <Step
          number={4}
          title="Open up private packages"
          description="Optional. Lets Holtkeeper read the public API and docs of the packages these repositories install."
          done={packages.data !== undefined && missingSources(packages.data.sources).length === 0}
          waiting={choose}
        >
          {addable.length || !repositories ? (
            <PackagesStep state={state} packages={packages} />
          ) : (
            <p className="text-xs text-dim">None of the chosen repositories can be added.</p>
          )}
        </Step>
      </ol>
      <footer className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-line bg-background py-3">
        <Button
          variant="primary"
          isDisabled={notReady !== undefined}
          isPending={add.isPending}
          onPress={() =>
            add.mutate(
              { paths: picked, review: reviewInputOf(review), webhook },
              { onError: (error) => notify.error('Not added', messageOf(error)) },
            )
          }
        >
          {picked.length
            ? `Add ${plural(picked.length, 'repository', 'repositories')}`
            : 'Add repositories'}
        </Button>
        <span className="text-xs text-muted" aria-live="polite">
          {notReady ?? 'Nothing starts until you press this.'}
        </span>
      </footer>
    </div>
  )
}

/**
 * `/repos/add`: adding repositories with one's own GitLab account on one page of four steps:
 * choose, give the bot access, decide when it reviews, open up private packages. The choices live
 * in the URL, so connecting GitLab comes back to the same state. People with global
 * `settings:write` can also add paths with the forge's token (`AddRepoDialog`).
 */
export function AddReposPage() {
  const { canGlobal } = useSession()
  const state = useOnboarding()
  const [byPath, setByPath] = useState(false)
  const admin = canGlobal('settings:write')
  return (
    <Page
      crumbs={[{ label: 'Repositories', link: { to: '/repos' } }, { label: 'Add' }]}
      title="Add repositories"
      {...(admin && {
        more: [{ label: 'Add by path with the bot token', onAction: () => setByPath(true) }],
      })}
    >
      {state.isError ? (
        <ErrorState error={state.error} />
      ) : !state.data ? (
        <Placeholder className="h-64" />
      ) : state.data.available ? (
        <Steps state={state.data} />
      ) : (
        <EmptyState
          title="Adding from your GitLab account is not available"
          description={unavailable[state.data.reason]}
          {...(admin && {
            action: (
              <Button variant="primary" onPress={() => setByPath(true)}>
                Add by path
              </Button>
            ),
          })}
        />
      )}
      {byPath ? <AddRepoDialog onClose={() => setByPath(false)} /> : null}
    </Page>
  )
}
