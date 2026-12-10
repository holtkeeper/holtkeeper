import type { MembershipListing, SignInIdentity, SignInMembership } from '@holtkeeper/auth'
import { z } from 'zod'

import { GitLabSignInError } from './errors.ts'
import { gitlabLevels } from './levels.ts'

const userSchema = z.object({
  id: z.number(),
  username: z.string(),
  name: z.string().nullish(),
  email: z.string().nullish(),
  confirmed_at: z.string().nullish(),
  state: z.string().nullish(),
  bot: z.boolean().nullish(),
  avatar_url: z.string().nullish(),
  web_url: z.string().nullish(),
})

const projectsSchema = z.array(z.object({ path_with_namespace: z.string() }))

/** How the API helpers reach GitLab. */
export interface GitLabApi {
  url: string
  fetch: typeof fetch
  maxPages: number
  warn: (message: string) => void
}

async function get(
  api: GitLabApi,
  token: string,
  path: string,
  signal?: AbortSignal,
): Promise<Response> {
  const response = await api.fetch(new URL(`/api/v4/${path}`, api.url), {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    ...(signal && { signal }),
  })
  if (!response.ok) throw new GitLabSignInError(`GET ${path.split('?')[0]}`, response.status)
  return response
}

/** The person behind `token`. The email is set only when GitLab says it is confirmed. */
export async function currentUser(api: GitLabApi, token: string): Promise<SignInIdentity> {
  const user = userSchema.parse(await (await get(api, token, 'user')).json())
  const confirmed = user.confirmed_at === undefined || user.confirmed_at !== null
  return {
    provider: 'gitlab',
    id: String(user.id),
    username: user.username,
    name: user.name || user.username,
    ...(user.email && confirmed && { email: user.email }),
    ...(user.avatar_url && { avatarUrl: user.avatar_url }),
    ...(user.web_url && { webUrl: user.web_url }),
    active: (user.state ?? 'active') === 'active',
    bot: user.bot === true,
  }
}

const PAGE_CONCURRENCY = 8

/** What one level's listing reports per page: the page's paths and the listing's total, when sent. */
type PageListener = (page: { paths: string[]; total?: number }) => void

interface ListingOptions {
  signal?: AbortSignal
  onPage?: PageListener
}

const headerNumber = (response: Response, name: string) => {
  const value = Number(response.headers.get(name) ?? '')
  return Number.isInteger(value) && value > 0 ? value : undefined
}

async function projectPage(
  api: GitLabApi,
  token: string,
  minLevel: number,
  page: number,
  options: ListingOptions,
) {
  const query = `projects?membership=true&min_access_level=${minLevel}&simple=true&per_page=100&page=${page}`
  const response = await get(api, token, query, options.signal)
  const paths = projectsSchema.parse(await response.json()).map((p) => p.path_with_namespace)
  const total = headerNumber(response, 'x-total')
  options.onPage?.({ paths, ...(total !== undefined && { total }) })
  return { paths, response }
}

/** Every project path at `minLevel` or above, reporting each page to `options.onPage`. */
async function projectPaths(
  api: GitLabApi,
  token: string,
  minLevel: number,
  options: ListingOptions = {},
): Promise<string[]> {
  const first = await projectPage(api, token, minLevel, 1, options)
  const paths = [...first.paths]
  const total = headerNumber(first.response, 'x-total-pages')
  const stopped = () =>
    api.warn(
      `GitLab sign-in: stopped listing memberships at access level ${minLevel} after ${api.maxPages} pages`,
    )
  if (total !== undefined) {
    // GitLab sends the page count below 10k results, so the remaining pages load side by side.
    const last = Math.min(total, api.maxPages)
    if (total > api.maxPages) stopped()
    const pages = Array.from({ length: Math.max(0, last - 1) }, (_, i) => i + 2)
    const results: string[][] = []
    let next = 0
    const worker = async () => {
      for (let i = next++; i < pages.length; i = next++) {
        // oxlint-disable-next-line no-await-in-loop -- a fixed number of workers share the pages
        results[i] = (await projectPage(api, token, minLevel, pages[i]!, options)).paths
      }
    }
    await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, pages.length) }, worker))
    return paths.concat(...results)
  }
  let page = Number(first.response.headers.get('x-next-page') ?? '') || 0
  for (let count = 1; page; count++) {
    if (count === api.maxPages) {
      stopped()
      break
    }
    // oxlint-disable-next-line no-await-in-loop -- without a page count, pages follow each other
    const { paths: more, response } = await projectPage(api, token, minLevel, page, options)
    paths.push(...more)
    page = Number(response.headers.get('x-next-page') ?? '') || 0
  }
  return paths
}

/**
 * The projects the person is a member of (Guest or higher, including through groups). Each
 * level is the highest of `levels` the person reaches there; one listing per level, side by side.
 * `onProgress` gets the distinct projects read so far and the guest listing's total, when sent.
 */
export async function memberships(
  api: GitLabApi,
  token: string,
  levels: readonly number[],
  options: Omit<MembershipListing, 'levels'> = {},
): Promise<SignInMembership[]> {
  const sorted = [...new Set([gitlabLevels.guest, ...levels])]
    .filter((level) => level >= gitlabLevels.guest)
    .toSorted((a, b) => a - b)
  const seen = new Set<string>()
  let total: number | undefined
  const listen =
    (level: number): PageListener =>
    (page) => {
      for (const path of page.paths) seen.add(path)
      if (level === gitlabLevels.guest && page.total !== undefined) total = page.total
      options.onProgress?.({ read: seen.size, ...(total !== undefined && { total }) })
    }
  const listings = await Promise.all(
    sorted.map((level) =>
      projectPaths(api, token, level, {
        ...(options.signal && { signal: options.signal }),
        onPage: listen(level),
      }),
    ),
  )
  const reached = new Map<string, number>()
  sorted.forEach((level, i) => {
    for (const path of listings[i]!) reached.set(path, level)
  })
  return [...reached].map(([path, level]) => ({ path, level }))
}
