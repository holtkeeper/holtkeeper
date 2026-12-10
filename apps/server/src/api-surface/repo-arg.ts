import { type HoltkeeperConfig, fleetPatterns } from '@holtkeeper/core'
import type { GitForge, RepoRef } from '@holtkeeper/forge'
import type { AnalysisStore } from '@holtkeeper/store'

const SSH =
  /^(?:(?:ssh|git|git\+ssh|ssh\+git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|[^@/\s]+@([^:/\s]+):)(.+)$/i

const cleanPath = (path: string) =>
  path
    .replace(/\/-\/.*$/, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/, '')

const urlOf = (value: string) => {
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

const prefixOf = (url: URL) => url.pathname.replace(/\/+$/, '')

const NOTHING: { key?: string; choices: string[] } = { choices: [] }

const readRepoArg = (
  { forges, fleet }: HoltkeeperConfig,
  value: string,
): { key?: string; choices: string[] } => {
  const names = Object.keys(forges)
  const trimmed = value.trim()
  const separator = trimmed.indexOf(':')
  const forgePart = separator > 0 ? trimmed.slice(0, separator).toLowerCase() : ''
  const named = names.find((name) => name.toLowerCase() === forgePart)
  if (named) return { key: `${named}:${cleanPath(trimmed.slice(separator + 1))}`, choices: [] }
  // A web address written without its scheme, e.g. gitlab.com/group/app.
  const text = /^[a-z0-9-]+(\.[a-z0-9-]+)+\//i.test(trimmed) ? `https://${trimmed}` : trimmed

  const covers = (name: string, path: string) => {
    const patterns = fleetPatterns({ fleet }, name)
    return (
      patterns.include.some((glob) => new Bun.Glob(glob).match(path)) &&
      !patterns.exclude.some((glob) => new Bun.Glob(glob).match(path))
    )
  }
  const pick = (candidates: string[], path: string) => {
    if (!path) return NOTHING
    if (candidates.length < 2)
      return candidates[0] ? { key: `${candidates[0]}:${path}`, choices: [] } : NOTHING
    const covering = candidates.filter((name) => covers(name, path))
    if (covering.length === 1) return { key: `${covering[0]}:${path}`, choices: [] }
    return { choices: (covering.length ? covering : candidates).map((name) => `${name}:${path}`) }
  }

  if (/^https?:\/\//i.test(text)) {
    const remote = urlOf(text)
    if (!remote) return NOTHING
    const matching = names
      .flatMap((name) => {
        const url = urlOf(forges[name]?.url ?? '')
        if (!url || url.host.toLowerCase() !== remote.host.toLowerCase()) return []
        const prefix = prefixOf(url)
        return remote.pathname === prefix || remote.pathname.startsWith(`${prefix}/`)
          ? [{ name, prefix }]
          : []
      })
      .toSorted((one, other) => other.prefix.length - one.prefix.length)
    const longest = matching.filter((match) => match.prefix === matching[0]?.prefix)
    return pick(
      longest.map((match) => match.name),
      cleanPath(remote.pathname.slice(longest[0]?.prefix.length ?? 0)),
    )
  }

  const ssh = SSH.exec(text)
  if (ssh) {
    const host = (ssh[1] ?? ssh[2] ?? '').toLowerCase()
    return pick(
      names.filter((name) => urlOf(forges[name]?.url ?? '')?.hostname.toLowerCase() === host),
      cleanPath(ssh[3] ?? ''),
    )
  }

  const path = cleanPath(text)
  if (!path || path.includes(':') || /\s/.test(path)) return NOTHING
  return pick(names, path)
}

/**
 * Turns what people's agents know a repository by into the `forge:path` the tools take: a
 * `forge:path` of a configured forge stays as it is; a git remote or web URL (`https://`,
 * `ssh://`, `git@host:path`) becomes the path on the forge with that host (a web URL also has to
 * match the forge URL's port and path prefix, which is stripped; forges that share a host are
 * told apart by whose fleet covers the path); a bare path gets the only configured forge, or with
 * several the one forge whose fleet covers the path. Anything else (an unknown host, a path
 * several forges could mean, see `repoArgChoices`) is returned unchanged, so the tool answers
 * with its own "no repository" message. Reads `config()` on every call.
 */
export function repoArgResolver(config: () => HoltkeeperConfig): (value: string) => string {
  return (value) => readRepoArg(config(), value).key ?? value
}

/** How a tool's `repo` argument description says what to pass, after "The repository …". */
export const REPO_FORMS = 'by its path such as acme/app (a git remote or web URL works too)'

/** How an MCP tool answer names a repository it was given as `forge:path` or a `RepoRef`. */
export type RepoLabel = (repo: string | RepoRef) => string

const KEY = /^([\w.-]+):([^/:\s][^:\s]*)$/

const keyRef = (key: string): RepoRef | undefined => {
  const match = KEY.exec(key)
  return match?.[1] && match[2] ? { forge: match[1], path: match[2] } : undefined
}

/**
 * Names a repository by its plain path (`acme/app`), for when no forges config is at hand. Any
 * text that is not a `forge:path` is returned unchanged.
 */
export const plainRepoLabel: RepoLabel = (repo) =>
  typeof repo === 'string' ? (keyRef(repo)?.path ?? repo) : repo.path

/**
 * The name MCP tool answers give a repository: its plain path (`acme/app`) when
 * `repoArgResolver` maps that path back to the same repository, else its forge's web address
 * without the scheme (`git.example.com/acme/app`) or with it, whichever resolves back, and only
 * when nothing does, the `forge:path` itself. Every label resolves back to the repository it
 * names, so an agent may pass it on as a `repo` argument. Text that is not a `forge:path` is
 * returned unchanged. Reads `config()` on every call.
 */
export function repoLabel(config: () => HoltkeeperConfig): RepoLabel {
  const resolve = repoArgResolver(config)
  const cache = new WeakMap<object, WeakMap<object, Map<string, string>>>()
  const knownFor = ({ forges, fleet }: HoltkeeperConfig) => {
    // Keyed on the forges and fleet objects, not the config: a live config is one object for good.
    const byFleet = cache.get(forges) ?? new WeakMap<object, Map<string, string>>()
    cache.set(forges, byFleet)
    const known = byFleet.get(fleet) ?? new Map<string, string>()
    byFleet.set(fleet, known)
    return known
  }
  const labelOf = (ref: RepoRef) => {
    const key = `${ref.forge}:${ref.path}`
    const current = config()
    const known = knownFor(current)
    const hit = known.get(key)
    if (hit !== undefined) return hit
    const url = urlOf(current.forges[ref.forge]?.url ?? '')
    const web = url ? `${url.host}${prefixOf(url)}/${ref.path}` : undefined
    const label =
      [ref.path, ...(web && url ? [web, `${url.protocol}//${web}`] : [])].find(
        (candidate) => resolve(candidate) === key,
      ) ?? key
    known.set(key, label)
    return label
  }
  return (repo) => {
    if (typeof repo !== 'string') return labelOf(repo)
    const ref = keyRef(repo)
    return ref ? labelOf(ref) : repo
  }
}

/**
 * The labels (`repoLabel`) of every repository `value` could mean when `repoArgResolver` cannot
 * pick one because several configured forges fit it (a bare path no fleet or several fleets
 * cover, a host several forges share), so an agent can be asked to pass one of them; with
 * `canRead`, only those it allows. Empty when `value` resolves to one repository or fits no
 * forge. Reads `config()` on every call.
 */
export function repoArgChoices(
  config: () => HoltkeeperConfig,
  canRead: (repo: RepoRef) => boolean = () => true,
): (value: string) => string[] {
  const label = repoLabel(config)
  return (value) =>
    readRepoArg(config(), value).choices.flatMap((key) => {
      const ref = keyRef(key)
      return ref && canRead(ref) ? [label(ref)] : []
    })
}

/** The HTTP status a forge client's error carries, when it has one. */
const statusOf = (error: unknown) => {
  const status =
    typeof error === 'object' && error !== null && 'status' in error ? error.status : undefined
  return typeof status === 'number' ? status : undefined
}

/** How long `knownRepoChecker` trusts an answer: a known repository long, an unknown one briefly. */
const KNOWN_TTL_MS = 30 * 60_000
const UNKNOWN_TTL_MS = 60_000
const CHECKED_MAX = 2000

/**
 * The `forge:path` Holtkeeper knows `value` by, spelled as the forge spells it, or `undefined`
 * when it knows no such repository: one with a stored analysis is known as written; otherwise
 * the forge is asked (`getRepository`), which also corrects the case of the path. A forge that
 * is not configured is unknown; a forge outage or a client that cannot be built is no proof, so
 * the value is then passed on as written. Answers are kept for a while.
 */
export function knownRepoChecker(deps: {
  analyses: Pick<AnalysisStore, 'latestHeads'>
  /** Whether `forge` is a configured forge id. */
  configured: (forge: string) => boolean
  /** The forge client of a configured forge id; asked only for repositories without analyses. */
  forgeOf: (forge: string) => GitForge | undefined
  now: () => Date
}): (repo: string) => Promise<string | undefined> {
  const checked = new Map<string, { at: number; known: string | undefined }>()
  return async (value) => {
    const separator = value.indexOf(':')
    if (separator < 1 || separator === value.length - 1) return value
    const repo = { forge: value.slice(0, separator), path: value.slice(separator + 1) }
    if (!deps.configured(repo.forge)) return undefined
    const now = deps.now().getTime()
    const hit = checked.get(value)
    if (hit && now - hit.at < (hit.known ? KNOWN_TTL_MS : UNKNOWN_TTL_MS)) return hit.known
    const remember = (known: string | undefined) => {
      checked.set(value, { at: now, known })
      if (checked.size > CHECKED_MAX) checked.delete(checked.keys().next().value ?? value)
      return known
    }
    if ((await deps.analyses.latestHeads({ repo })).length > 0) return remember(value)
    let forge: GitForge | undefined
    try {
      forge = deps.forgeOf(repo.forge)
    } catch {
      // A forge whose client cannot be built is down, not proof that the repository is missing.
      return value
    }
    if (!forge || typeof forge.getRepository !== 'function') return value
    return forge.getRepository(repo.path).then(
      (found) => remember(found.path ? `${repo.forge}:${found.path}` : value),
      // Only a forge that says the repository is not there makes it unknown; an outage does not.
      (error: unknown) => (statusOf(error) === 404 ? remember(undefined) : value),
    )
  }
}
