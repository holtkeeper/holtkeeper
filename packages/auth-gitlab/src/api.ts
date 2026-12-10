import type { SignInIdentity, SignInMembership } from '@holtkeeper/auth'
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

async function get(api: GitLabApi, token: string, path: string): Promise<Response> {
  const response = await api.fetch(new URL(`/api/v4/${path}`, api.url), {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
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

async function projectPaths(api: GitLabApi, token: string, minLevel: number): Promise<string[]> {
  const paths: string[] = []
  let page = '1'
  for (let count = 0; page; count++) {
    if (count === api.maxPages) {
      api.warn(
        `GitLab sign-in: stopped listing memberships at access level ${minLevel} after ${api.maxPages} pages`,
      )
      break
    }
    const query = `projects?membership=true&min_access_level=${minLevel}&simple=true&per_page=100&page=${page}`
    // oxlint-disable-next-line no-await-in-loop -- pages follow each other
    const response = await get(api, token, query)
    // oxlint-disable-next-line no-await-in-loop -- see above
    for (const project of projectsSchema.parse(await response.json()))
      paths.push(project.path_with_namespace)
    page = response.headers.get('x-next-page') ?? ''
  }
  return paths
}

/**
 * The projects the person is a member of (Guest or higher, including through groups). Each
 * level is the highest of `levels` the person reaches there; one listing per level.
 */
export async function memberships(
  api: GitLabApi,
  token: string,
  levels: readonly number[],
): Promise<SignInMembership[]> {
  const sorted = [...new Set([gitlabLevels.guest, ...levels])]
    .filter((level) => level >= gitlabLevels.guest)
    .toSorted((a, b) => a - b)
  const reached = new Map<string, number>()
  for (const level of sorted) {
    // oxlint-disable-next-line no-await-in-loop -- one pass per level keeps the request rate low
    for (const path of await projectPaths(api, token, level)) reached.set(path, level)
  }
  return [...reached].map(([path, level]) => ({ path, level }))
}
