import { useQuery } from '@tanstack/react-query'
import { getRouteApi } from '@tanstack/react-router'
import { Check, CircleX, LoaderCircle } from 'lucide-react'
import { useEffect } from 'react'

import { ApiError } from '../../api/client.ts'
import { api } from '../../api/endpoints.ts'
import { useMe } from '../../api/queries.ts'
import { signInUrl } from '../../lib/signin-errors.ts'
import {
  SIGN_IN_POLL_MS,
  type SignInStep,
  signInGone,
  signInOutcome,
  signInSteps,
} from '../../lib/signing-in.ts'
import { Loading, Notice, buttonClass } from '../../ui/index.ts'
import { AuthCard } from './AuthCard.tsx'
import { GitLabMark } from './GitLabMark.tsx'

const route = getRouteApi('/signing-in')

const statusOf = (error: unknown) => (error instanceof ApiError ? error.status : undefined)

function StepIcon({ state }: { state: SignInStep['state'] }) {
  if (state === 'done') return <Check className="size-4 text-success" aria-hidden />
  if (state === 'failed') return <CircleX className="size-4 text-danger" aria-hidden />
  if (state === 'active')
    return <LoaderCircle className="size-4 animate-spin text-accent" aria-hidden />
  return <span className="mx-auto block size-1.5 rounded-full bg-line" aria-hidden />
}

function Steps({ steps }: { steps: SignInStep[] }) {
  return (
    <ol className="flex flex-col gap-3" aria-label="Sign-in steps">
      {steps.map((step) => (
        <li key={step.key} className="flex items-start gap-3 text-sm">
          <span className="grid size-5 shrink-0 place-items-center">
            <StepIcon state={step.state} />
          </span>
          <span className="min-w-0">
            <span className={step.state === 'pending' ? 'text-dim' : 'font-medium'}>
              {step.label}
            </span>
            {step.detail ? (
              <span className="tabular block text-xs text-muted">{step.detail}</span>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  )
}

/**
 * Where GitLab sends a first sign-in: the steps of the background sign-in as they happen, then
 * the page the person came for; a failure says why and offers to sign in again.
 */
export function SigningInPage() {
  const { next } = route.useSearch()
  const status = useQuery({
    queryKey: ['signin', 'status'],
    queryFn: ({ signal }) => api.signInStatus(signal),
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (query) => {
      if (signInGone(statusOf(query.state.error))) return false
      const state = query.state.data?.state
      return state === undefined || state === 'running' ? SIGN_IN_POLL_MS : false
    },
  })
  const me = useMe()
  const gone = signInGone(statusOf(status.error))
  const refetchMe = me.refetch
  useEffect(() => {
    if (gone) void refetchMe()
  }, [gone, refetchMe])
  const signedIn = gone && Boolean(me.data?.principal)
  const outcome = signedIn
    ? ({ kind: 'go', to: next } as const)
    : gone && me.isFetching
      ? ({ kind: 'wait' } as const)
      : signInOutcome(status.data, statusOf(status.error))
  const goTo = outcome.kind === 'go' ? outcome.to : undefined

  useEffect(() => {
    if (goTo) window.location.replace(goTo)
  }, [goTo])

  const method = me.data?.auth.methods[0]
  const again = method ? signInUrl(method.url, next) : next

  return (
    <AuthCard title="Signing you in" subtitle="Setting up your Holtkeeper account">
      <div className="flex flex-col gap-5" aria-live="polite">
        {status.data ? <Steps steps={signInSteps(status.data)} /> : null}
        {!status.data && outcome.kind === 'wait' ? <Loading label="Checking your sign-in" /> : null}
        {outcome.kind === 'problem' ? (
          <>
            <Notice tone="danger" title={outcome.title}>
              {outcome.body}
            </Notice>
            <a href={again} className={buttonClass('primary', 'lg', 'w-full')}>
              <GitLabMark className="size-4" />
              Sign in again
            </a>
          </>
        ) : null}
        {outcome.kind !== 'problem' ? (
          <p className="text-center text-xs text-muted">
            The first sign-in reads every GitLab project you belong to, which can take a minute.
          </p>
        ) : null}
      </div>
    </AuthCard>
  )
}
