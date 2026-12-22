type Search = Readonly<Record<string, string | undefined>>

const withSearch = (path: string, search: Search = {}) => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(search)) if (value) params.set(key, value)
  const text = params.toString()
  return text ? `${path}?${text}` : path
}

const segment = encodeURIComponent

/** Filters of Ops › Runs. */
interface RunsSearch {
  repo?: string
  status?: string
  analyzer?: string
  trigger?: string
  schedule?: string
  signature?: string
  view?: string
}

/**
 * What a Security link opens: `repo` (`forge:path`) narrows it to one repository, `severity`
 * keeps one severity, `urgent: 'only'` keeps urgent findings, `finding` opens a finding group's
 * sheet (`<advisory>:<package>`), `view: 'allowlist'` the allowlist.
 */
interface SecuritySearch {
  view?: 'allowlist'
  repo?: string
  severity?: 'critical' | 'high' | 'medium' | 'low'
  urgent?: 'only'
  finding?: string
}

/** What a Reviews link opens: the merge request (`forge:path!iid`) and whose reviews. */
interface ReviewsSearch {
  mr?: string
  scope?: 'mine' | 'active' | 'all'
}

/** Tabs of the repository hub; `overview` is the default. */
type RepoHubTab =
  | 'overview'
  | 'reviews'
  | 'rules'
  | 'automatic-review'
  | 'auto-approve'
  | 'commits'
  | 'security'
  | 'libraries'
  | 'releases'
  | 'settings'

/**
 * What a repository hub link opens: a tab, an area of it (`section`, e.g. `licenses` on Security,
 * `suggestions` or `image-checks` on Rules), a file at a ref for areas that show one, and a
 * 1-based `line` of the rules page.
 */
interface RepoHubSearch {
  tab?: RepoHubTab
  section?: string
  file?: string
  ref?: string
  line?: string
}

/** `/repos/<forge>/<path>` for a `forge:path` key, each segment encoded on its own. */
const repoHubPath = (repo: string) => {
  const separator = repo.indexOf(':')
  const forge = repo.slice(0, Math.max(separator, 0))
  const path = repo.slice(separator + 1)
  return `/repos/${[forge, ...path.split('/')].map(segment).join('/')}`
}

/** Sections of Settings. */
type SettingsSection =
  | 'people'
  | 'ai'
  | 'integrations'
  | 'analyzers'
  | 'policies'
  | 'system'
  | 'audit'

/** Sections of the Account page. */
type AccountSection = 'profile' | 'access' | 'agents' | 'reviews' | 'preferences'

/**
 * Paths of panel pages, relative to the panel's origin and starting with `/`. Search parameters
 * that are empty or `undefined` are left out; values are URL-encoded. Repository keys are
 * `forge:path`; the repository hub puts them in the path as `/repos/<forge>/<path>`.
 */
export const webPaths = {
  repos: (search: { setup?: 'missing' } = {}) => withSearch('/repos', { ...search }),
  repo: (repo: string, search: RepoHubSearch = {}) => withSearch(repoHubPath(repo), { ...search }),
  reviews: (search: ReviewsSearch = {}) => withSearch('/reviews', { ...search }),
  reviewStats: () => '/reviews/stats',
  security: (search: SecuritySearch = {}) => withSearch('/security', { ...search }),
  secretReports: (report?: string) => withSearch('/security/secret-reports', { report }),
  libraries: () => '/libraries',
  releases: (search: { repo?: string } = {}) => withSearch('/releases', { ...search }),
  jira: (tab?: 'boards' | 'activity' | 'knowledge') =>
    tab === 'activity' ? '/jira/activity' : tab === 'knowledge' ? '/jira/knowledge' : '/jira',
  slack: (tab?: 'channels' | 'memory' | 'activity') =>
    tab === 'memory' ? '/slack/memory' : tab === 'activity' ? '/slack/activity' : '/slack',
  runs: (search: RunsSearch = {}) => withSearch('/ops/runs', { ...search }),
  settings: (section: SettingsSection) => `/settings/${section}`,
  account: (section: AccountSection) => `/account/${section}`,
} as const

/** `path` of `webPaths` as an absolute URL on the panel at `publicUrl`; trailing slashes are ignored. */
export const webUrl = (publicUrl: string, path: string): string =>
  `${publicUrl.replace(/\/+$/, '')}${path}`
