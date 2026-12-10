/** Why a sign-in ended without a session, as the server names it in `/?signin=<reason>`. */
type SignInProblem =
  | 'denied'
  | 'expired'
  | 'no-access'
  | 'disabled'
  | 'blocked'
  | 'failed'
  | 'timeout'
  | 'interrupted'
  | 'link-used'
  | 'link-expired'

const messages: Record<SignInProblem, { title: string; body: string }> = {
  denied: {
    title: 'Sign-in cancelled',
    body: 'GitLab did not authorize Holtkeeper. Nothing was changed; try again when you are ready.',
  },
  expired: {
    title: 'Sign-in took too long',
    body: 'The sign-in started more than 10 minutes ago or in another browser. Try again.',
  },
  'no-access': {
    title: 'No repositories yet',
    body: 'Your GitLab account is not a member of any repository Holtkeeper tracks. Ask a maintainer to add you in GitLab, then try again.',
  },
  disabled: {
    title: 'Account disabled',
    body: 'An administrator disabled your Holtkeeper account. Ask them to enable it again.',
  },
  blocked: {
    title: 'GitLab account not allowed',
    body: 'Blocked, deactivated and bot GitLab accounts cannot sign in.',
  },
  failed: {
    title: 'Sign-in failed',
    body: 'GitLab did not answer as expected. Try again in a moment; if it keeps failing, tell your administrator.',
  },
  timeout: {
    title: 'GitLab took too long',
    body: 'Reading your GitLab projects did not finish in time. Sign in again; if it keeps happening, tell your administrator.',
  },
  interrupted: {
    title: 'Sign-in interrupted',
    body: 'The server reading your GitLab projects stopped, for example during an update. Sign in again.',
  },
  'link-used': {
    title: 'Login link already used',
    body: 'Each login link works once. Ask an administrator for a new one.',
  },
  'link-expired': {
    title: 'Login link expired',
    body: 'Ask an administrator for a new login link.',
  },
}

/** The message for a `?signin=` value; `undefined` for none or an unknown value. */
export function signInProblem(value: string | null | undefined) {
  if (!value || !Object.hasOwn(messages, value)) return undefined
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return messages[value as SignInProblem]
}

/**
 * Reads `?signin=` from `href` and returns its message with the URL to show instead (the same
 * URL without the parameter), so a reload does not repeat it.
 */
export function takeSignInProblem(href: string) {
  const url = new URL(href)
  const problem = signInProblem(url.searchParams.get('signin'))
  url.searchParams.delete('signin')
  return { problem, cleanUrl: `${url.pathname}${url.search}${url.hash}` }
}

/**
 * The sign-in URL of `methodUrl` that comes back to `returnTo` (a same-origin path) afterwards.
 * `sync` reads the person's repositories again on the progress page even when they are fresh.
 */
export function signInUrl(methodUrl: string, returnTo: string, options: { sync?: boolean } = {}) {
  const params = new URLSearchParams()
  if (returnTo.startsWith('/') && !returnTo.startsWith('//') && returnTo !== '/')
    params.set('returnTo', returnTo)
  if (options.sync) params.set('sync', '1')
  const query = params.toString()
  if (!query) return methodUrl
  return `${methodUrl}${methodUrl.includes('?') ? '&' : '?'}${query}`
}
