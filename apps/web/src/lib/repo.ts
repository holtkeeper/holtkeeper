import type { RepoAccessResult, RepoRef } from '@holtkeeper/api'

import type { DotTone } from '../ui/Legend.tsx'

/** `forge:path`, the form the API uses in query strings and audit targets. */
export const repoKey = (repo: RepoRef): string => `${repo.forge}:${repo.path}`

/** Parses `forge:path`; `undefined` when there is no forge prefix or path. */
export function parseRepoKey(key: string | undefined): RepoRef | undefined {
  if (!key) return undefined
  const separator = key.indexOf(':')
  if (separator <= 0 || separator === key.length - 1) return undefined
  return { forge: key.slice(0, separator), path: key.slice(separator + 1) }
}

/** `forge/path`, the splat of the repository hub route `/repos/$`. */
export const repoSplat = (repo: RepoRef): string => `${repo.forge}/${repo.path}`

/** Parses a hub splat `forge/path`; `undefined` without a forge segment or path. */
export function parseRepoSplat(splat: string | undefined): RepoRef | undefined {
  const value = splat?.replace(/^\/+|\/+$/g, '')
  if (!value) return undefined
  const separator = value.indexOf('/')
  if (separator <= 0) return undefined
  const path = value.slice(separator + 1).replace(/^\/+/, '')
  return path ? { forge: value.slice(0, separator), path } : undefined
}

const repoHubTabs = [
  'overview',
  'reviews',
  'rules',
  'automatic-review',
  'auto-approve',
  'commits',
  'security',
  'libraries',
  'releases',
  'settings',
] as const

/** Tabs of the repository hub, in display order; `overview` is the default. */
export type RepoHubTab = (typeof repoHubTabs)[number]

/**
 * Search parameters of the repository hub: a tab, an area of it (`section`, e.g. `image-checks`
 * or `updates`), a file at a ref for areas that show one, and a line of the Rules page.
 */
export interface RepoHubSearch {
  tab?: RepoHubTab
  section?: string
  file?: string
  ref?: string
  line?: string
}

/** Whether `value` names a hub tab. */
export const isRepoHubTab = (value: unknown): value is RepoHubTab =>
  repoHubTabs.some((tab) => tab === value)

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)

const legacyRulesSections: Record<string, Pick<RepoHubSearch, 'tab' | 'section'>> = {
  review: { tab: 'automatic-review' },
  approvals: { tab: 'auto-approve' },
  commits: { tab: 'commits' },
  assets: { tab: 'rules', section: 'image-checks' },
  suggestions: { tab: 'rules', section: 'suggestions' },
  'image-checks': { tab: 'rules', section: 'image-checks' },
  defaults: { tab: 'rules', section: 'defaults' },
}

/**
 * Where a hub link from before the Rules tab became one page opens: `?tab=rules&section=review`
 * is the Automatic review tab, `approvals` Auto-approve, `commits` Commit conventions, `assets`
 * the image checks panel, `suggestions` the first suggestion and `defaults` the defaults panel;
 * other Rules sections open the page. Links already posted on merge requests keep working this way.
 */
export function legacyHubSearch(search: RepoHubSearch): RepoHubSearch {
  if (search.tab !== 'rules' || !search.section) return search
  const { section, ...rest } = search
  return { ...rest, tab: 'rules', ...legacyRulesSections[section] }
}

/** The hub's search parameters from a URL; unknown tabs and empty values are dropped. */
export function parseRepoHubSearch(search: Record<string, unknown>): RepoHubSearch {
  const section = text(search.section)
  const file = text(search.file)
  const ref = text(search.ref)
  const line = typeof search.line === 'number' ? String(search.line) : text(search.line)
  return legacyHubSearch({
    ...(isRepoHubTab(search.tab) ? { tab: search.tab } : {}),
    ...(section ? { section } : {}),
    ...(file ? { file } : {}),
    ...(ref ? { ref } : {}),
    ...(line && /^\d+$/.test(line) ? { line } : {}),
  })
}

/** Last path segment, for compact labels. */
export const repoName = (repo: RepoRef): string => repo.path.split('/').at(-1) ?? repo.path

/** Checks a repository path as the forge shows it (`team/app`); an error message or `undefined`. */
export function validateRepoPath(path: string): string | undefined {
  const value = path.trim()
  if (!value) return 'Enter the repository path'
  if (/\s/.test(value)) return 'Paths cannot contain spaces'
  if (value.startsWith('/') || value.endsWith('/')) return 'No leading or trailing "/"'
  if (/[*?[\]{}]/.test(value)) return 'Use an exact path; edit the forge for patterns'
  if (!value.includes('/')) return 'Include the namespace: team/app'
  return undefined
}

/**
 * Checks an id of a forge or a schedule: lowercase letters, digits and dashes, starting
 * with a letter.
 */
export const validateConfigId = (id: string): string | undefined =>
  /^[a-z][a-z0-9-]*$/.test(id.trim()) ? undefined : 'Lowercase letters, digits and dashes'

/**
 * Pattern lists (a forge's fleet `include`) with exact `paths` added, each no
 * longer excluded by the same exact path. Glob excludes stay: they keep matching.
 */
export function withPaths(
  patterns: { include: readonly string[]; exclude: readonly string[] },
  paths: readonly string[],
): { include: string[]; exclude: string[] } {
  return {
    include: [...new Set([...patterns.include, ...paths])],
    exclude: patterns.exclude.filter((pattern) => !paths.includes(pattern)),
  }
}

/** Paths pasted into the add wizard, read line by line. */
export interface PastedPaths {
  /** Distinct valid paths in the order pasted. */
  paths: string[]
  /** Paths that were trimmed from a forge URL. */
  fromUrl: string[]
  /** Lines that are no repository path, with the reason. */
  invalid: { line: string; error: string }[]
}

const urlPath = (line: string): string | undefined => {
  const ssh = /^[\w.-]+@[\w.-]+:(.+)$/.exec(line)
  if (ssh) return ssh[1]
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(line)) return undefined
  let url: URL
  try {
    url = new URL(line)
  } catch {
    return undefined
  }
  const segments = url.pathname.split('/-/')[0]?.split('/').filter(Boolean) ?? []
  return (url.hostname === 'github.com' ? segments.slice(0, 2) : segments).join('/')
}

/**
 * Repository paths from pasted text: one per line (commas and spaces separate too), forge URLs and
 * SSH clone addresses trimmed to their path (GitLab's `/-/…` and a `.git` suffix dropped), blank
 * lines and repeats skipped, anything else that is no exact `team/app` path reported as invalid.
 */
export function parsePastedPaths(pasted: string): PastedPaths {
  const paths: string[] = []
  const fromUrl: string[] = []
  const invalid: PastedPaths['invalid'] = []
  for (const line of pasted.split(/[\s,]+/)) {
    const value = line.trim()
    if (!value) continue
    const trimmed = urlPath(value)
    const path = (trimmed ?? value).replace(/\.git$/, '').replace(/^\/+|\/+$/g, '')
    const error = validateRepoPath(path)
    if (error) invalid.push({ line: value, error })
    else if (!paths.includes(path)) {
      paths.push(path)
      if (trimmed !== undefined) fromUrl.push(path)
    }
  }
  return { paths, fromUrl, invalid }
}

/** `team/sub/app` → namespace `team/sub/` and name `app`, for two-tone labels. */
export function splitRepoPath(path: string): { namespace: string; name: string } {
  const slash = path.lastIndexOf('/')
  return slash < 0
    ? { namespace: '', name: path }
    : { namespace: path.slice(0, slash + 1), name: path.slice(slash + 1) }
}

const firstLetter = (segment: string | undefined) =>
  (segment?.match(/[\p{L}\p{N}]/u)?.[0] ?? '').toUpperCase()

/**
 * Two letters for a repository, the same the server draws on generated avatars: the first of its
 * parent and of its name, or the first two words of a top-level name.
 */
export function repoInitials(path: string): string {
  const segments = path.split('/').filter(Boolean)
  const name = segments.at(-1) ?? ''
  if (segments.length > 1) return `${firstLetter(segments.at(-2))}${firstLetter(name)}` || '?'
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return (
    (words.length > 1
      ? `${firstLetter(words[0])}${firstLetter(words[1])}`
      : name.slice(0, 2).toUpperCase()) || '?'
  )
}

/** What the add wizard says about one checked path. */
export interface PathCheck {
  label: string
  tone: DotTone
  /** Why, or what to do about it. */
  why: string
  /** Whether the path can be added. */
  ready: boolean
}

/**
 * The verdict on one path of the add wizard: already added paths are skipped; otherwise the access
 * check decides, naming whom to invite (`account`, the forge token's account) when the token cannot
 * see the path. A check the forge could not answer still lets the path be added.
 */
export function pathCheck(
  result: RepoAccessResult | undefined,
  options: { added?: boolean; fromUrl?: boolean; account?: { username: string } } = {},
): PathCheck {
  const who = options.account ? `@${options.account.username}` : 'the account of the forge token'
  if (options.added)
    return {
      label: 'Already added',
      tone: 'none',
      why: 'Holtkeeper works on it already',
      ready: false,
    }
  if (!result)
    return {
      label: 'Not checked',
      tone: 'none',
      why: options.fromUrl ? 'Trimmed from a forge URL' : 'Checked when you continue',
      ready: false,
    }
  switch (result.status) {
    case 'ok':
      return {
        label: 'Readable',
        tone: 'success',
        why: options.fromUrl ? 'Trimmed from a forge URL' : `Through ${who}`,
        ready: true,
      }
    case 'not-found':
      return {
        label: 'Not found',
        tone: 'danger',
        why: `It does not exist or ${who} is not a member; invite it as Reporter (Developer to open merge requests)`,
        ready: false,
      }
    case 'unauthorized':
      return {
        label: 'Token rejected',
        tone: 'danger',
        why: 'The forge token is invalid, revoked or expired; replace it in Integrations',
        ready: false,
      }
    case 'forbidden':
      return {
        label: 'No access',
        tone: 'warning',
        why: `Give the token the api or read_api scope, or ${who} a role in the project`,
        ready: false,
      }
    case 'archived':
      return {
        label: 'Archived',
        tone: 'warning',
        why: 'Holtkeeper skips archived repositories; unarchive it first',
        ready: false,
      }
  }
  return {
    label: 'Not checked',
    tone: 'warning',
    why: result.message ?? 'The forge did not answer; it can still be added',
    ready: true,
  }
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++)
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    previous = current
  }
  return previous[b.length] ?? 0
}

/**
 * "Did you mean" for an address that names no repository: up to `limit` of `repos` (only those the
 * viewer can see) whose `forge:path`, path or name is a few typos away from `wanted`, closest
 * first. An exact match is not a suggestion.
 */
export function suggestRepos(wanted: string, repos: readonly RepoRef[], limit = 3): RepoRef[] {
  const needle = wanted
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .toLowerCase()
  if (!needle) return []
  const allowed = Math.max(2, Math.floor(needle.length / 3))
  return repos
    .flatMap((repo) => {
      const forms = [repoKey(repo), repo.path, repoName(repo)].map((form) => form.toLowerCase())
      if (forms[0] === needle || forms[1] === needle) return []
      const distance = Math.min(...forms.map((form) => editDistance(needle, form)))
      return distance <= allowed ? [{ repo, distance }] : []
    })
    .toSorted((a, b) => a.distance - b.distance || a.repo.path.localeCompare(b.repo.path))
    .slice(0, limit)
    .map((entry) => entry.repo)
}
