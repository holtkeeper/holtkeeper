import type { SignInProgress } from '@holtkeeper/api'

import { plural } from './format.ts'
import { signInProblem } from './signin-errors.ts'

/** How often the progress page asks for the status while the sign-in runs. */
export const SIGN_IN_POLL_MS = 700

/** A same-origin path to open after sign-in; anything else becomes `/`. */
export function safeNext(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/'
  if (value.includes('\\')) return '/'
  return value
}

/** The progress page's search: where to go once signed in. */
export const parseSigningInSearch = (search: Record<string, unknown>): { next: string } => ({
  next: safeNext(search.next),
})

type StepState = 'done' | 'active' | 'pending' | 'failed'

/** One line of the progress page. */
export interface SignInStep {
  key: 'identity' | 'reading' | 'matching' | 'access'
  label: string
  detail?: string
  state: StepState
}

const order = ['reading', 'matching', 'access'] as const

function readingDetail(progress: SignInProgress): string | undefined {
  if (!progress.read && progress.total === undefined) return undefined
  if (progress.total !== undefined && progress.total >= progress.read)
    return `${progress.read} of ${plural(progress.total, 'project')}`
  return `${plural(progress.read, 'project')} so far`
}

/**
 * The steps of a sign-in as the progress page lists them: signed in at the provider (always
 * done), reading the person's projects with a running count, matching them to tracked
 * repositories with how many are tracked, and setting up access. Steps before the current one
 * are done; a failed sign-in marks the current step failed.
 */
export function signInSteps(progress: SignInProgress): SignInStep[] {
  const current = progress.state === 'done' ? order.length : order.indexOf(progress.step)
  const stateOf = (index: number): StepState => {
    if (index < current) return 'done'
    if (index > current) return 'pending'
    return progress.state === 'failed' ? 'failed' : 'active'
  }
  const { tracked } = progress
  const reading = readingDetail(progress)
  return [
    {
      key: 'identity',
      label: `Signed in to ${progress.provider} as @${progress.username}`,
      state: 'done',
    },
    {
      key: 'reading',
      label: `Reading your ${progress.provider} projects`,
      ...(reading && { detail: reading }),
      state: stateOf(0),
    },
    {
      key: 'matching',
      label: 'Matching repositories tracked here',
      ...(tracked !== undefined && {
        detail: `${tracked} of them ${tracked === 1 ? 'is' : 'are'} tracked here`,
      }),
      state: stateOf(1),
    },
    { key: 'access', label: 'Setting up access', state: stateOf(2) },
  ]
}

/** What the progress page does with a status answer or a failed request. */
export type SignInOutcome =
  | { kind: 'wait' }
  | { kind: 'go'; to: string }
  | { kind: 'problem'; title: string; body: string }

const expired = signInProblem('expired')!

/**
 * Whether a failed status request means this browser has no sign-in to wait for any more (a 4xx:
 * none started here, forgotten, or already handed out); other failures are worth retrying.
 */
export const signInGone = (errorStatus: number | undefined): boolean =>
  errorStatus !== undefined && errorStatus >= 400 && errorStatus < 500

/**
 * Keep polling while the sign-in runs, open `next` once done, or show why it failed.
 * `errorStatus` is the HTTP status of a failed status request: a 4xx reads as expired, while a
 * server or network failure keeps waiting on the last known progress.
 */
export function signInOutcome(
  progress: SignInProgress | undefined,
  errorStatus?: number,
): SignInOutcome {
  if (signInGone(errorStatus)) return { kind: 'problem', ...expired }
  if (!progress || progress.state === 'running') return { kind: 'wait' }
  if (progress.state === 'done') return { kind: 'go', to: safeNext(progress.next) }
  const problem = signInProblem(progress.failure) ?? signInProblem('failed')!
  return { kind: 'problem', ...problem }
}
