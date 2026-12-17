import type {
  OnboardingAddInput,
  OnboardingInvite,
  OnboardingPackageSource,
  OnboardingRepository,
} from '@holtkeeper/api'

/** Repositories one round adds. */
export const MAX_ONBOARDING = 20

/** How the added repositories are reviewed, as the page offers it. */
export type OnboardingReview = 'automatic' | 'offer' | 'asked'

/** State of `/repos/add`; it lives in the URL, so it survives the trip to GitLab. */
export interface AddReposSearch {
  /** Picked repository paths. */
  repos?: string[]
  review?: OnboardingReview
  /** `false` when the viewer does not want webhooks created. */
  webhook?: false
  /** Why connecting GitLab failed. */
  connect?: 'denied' | 'expired' | 'other-account' | 'failed'
}

const reviews: readonly OnboardingReview[] = ['automatic', 'offer', 'asked']
const failures = ['denied', 'expired', 'other-account', 'failed'] as const

export function parseAddReposSearch(search: Record<string, unknown>): AddReposSearch {
  const repos = Array.isArray(search.repos)
    ? [...new Set(search.repos.filter((path) => typeof path === 'string' && path !== ''))]
    : []
  const review = reviews.find((each) => each === search.review)
  const connect = failures.find((each) => each === search.connect)
  return {
    ...(repos.length ? { repos: repos.slice(0, MAX_ONBOARDING) } : {}),
    ...(review && review !== 'automatic' ? { review } : {}),
    ...(search.webhook === false ? { webhook: false as const } : {}),
    ...(connect ? { connect } : {}),
  }
}

/** The address that connects GitLab and comes back to `returnTo`. */
export const connectHref = (connectUrl: string, returnTo: string, access: 'read' | 'write') =>
  `${connectUrl}?${new URLSearchParams({
    returnTo,
    ...(access === 'write' && { access }),
  }).toString()}`

export const reviewInputOf = (review: OnboardingReview): OnboardingAddInput['review'] =>
  review === 'automatic' ? { mode: 'automatic' } : { mode: 'requested', offer: review === 'offer' }

/** Why a picked repository cannot be added, in one sentence; `undefined` when it can. */
export function blockedText(
  repository: Pick<OnboardingRepository, 'blocked' | 'yourRole'>,
  manageRole: string,
): string | undefined {
  switch (repository.blocked) {
    case 'not-found':
      return 'GitLab does not show you this project.'
    case 'archived':
      return 'The project is archived.'
    case 'role':
      return `You need the ${manageRole} role or higher there${repository.yourRole ? `; you are ${repository.yourRole}` : ''}.`
    case 'excluded':
      return 'An admin excluded this path from Holtkeeper.'
    default:
      return undefined
  }
}

/** What keeps the picked repositories from being added, in the order the steps fix it. */
export function notReadyText(
  picked: readonly string[],
  checked: readonly OnboardingRepository[] | undefined,
): string | undefined {
  if (!picked.length) return 'Choose at least one repository.'
  if (!checked) return 'Checking access…'
  const blocked = checked.filter((each) => each.blocked).length
  if (blocked)
    return `Remove ${blocked === 1 ? 'the repository' : `${blocked} repositories`} that cannot be added.`
  const waiting = checked.filter((each) => each.bot !== 'ok').length
  if (waiting)
    return `Give the bot access to ${waiting === 1 ? 'one more repository' : `${waiting} more repositories`}.`
  return undefined
}

/** Picked repositories where Holtkeeper can create the webhook as the viewer. */
export const webhookable = (repositories: readonly OnboardingRepository[]) =>
  repositories.filter((each) => !each.blocked && !each.added && each.youCanInvite)

/** A message to send to people who may invite the bot where the viewer may not. */
export function inviteRequest(
  bot: string,
  invites: readonly Pick<OnboardingInvite, 'membersUrl' | 'needs'>[],
): string {
  return [
    `Please invite @${bot} to these GitLab projects so Holtkeeper can read them:`,
    ...invites.map((each) => `- ${each.membersUrl} (role: ${each.needs})`),
  ].join('\n')
}

/** Package repositories the bot cannot read yet, those the viewer can fix first. */
export const missingSources = (
  sources: readonly OnboardingPackageSource[],
): OnboardingPackageSource[] =>
  sources
    .filter((source) => source.bot !== 'ok')
    .toSorted((a, b) => Number(b.youCanInvite) - Number(a.youCanInvite))
