/** A dependency a path points into. */
export interface DependencyPath {
  /** Package name or Go import path; absent when the path names none exactly (a glob). */
  package?: string
  ecosystem: 'npm' | 'Go'
  /** Version the path itself names (the Go module cache does). */
  version?: string
  /** Path inside the package, `''` for the package folder itself. */
  rest: string
}

const GLOB = /[*?[\]{}]/

/**
 * The dependency `path` points into: a package under `node_modules` (dot folders such as `.bin`
 * and globs name none), a module in the Go module cache (`…/pkg/mod/<module>@v<version>/…`, with
 * its `!x` escapes undone) or a vendored Go package (`vendor/<host.tld>/<name>…` at the root,
 * `<owner>/<name>` on hosts that have owners); `undefined` for any other path, the repository's own `pkg/mod` and `vendor` folders
 * included.
 */
export function dependencyPath(path: string): DependencyPath | undefined {
  const parts = path.replaceAll('\\', '/').split('/').filter(Boolean)
  const modules = parts.lastIndexOf('node_modules')
  if (modules !== -1) {
    const [first = '', second = '', ...after] = parts.slice(modules + 1)
    const scoped = first.startsWith('@')
    const name = scoped ? `${first}/${second}` : first
    const rest = (scoped ? after : [second, ...after]).filter(Boolean).join('/')
    return name && !name.startsWith('.') && !GLOB.test(name) && (!scoped || second)
      ? { package: name, ecosystem: 'npm', rest }
      : { ecosystem: 'npm', rest: '' }
  }
  const cache = parts.findIndex((part, index) => part === 'mod' && parts[index - 1] === 'pkg')
  const after = cache === -1 ? [] : parts.slice(cache + 1).map(unescapeGo)
  const at = after.findIndex((part) => /@v\d/.test(part))
  if (at !== -1) {
    const [last = '', version = ''] = (after[at] ?? '').split('@')
    return {
      package: [...after.slice(0, at), last].join('/'),
      ecosystem: 'Go',
      ...(version && { version }),
      rest: after.slice(at + 1).join('/'),
    }
  }
  const depth = OWNER_HOSTS.has(parts[1] ?? '') ? 3 : 2
  if (parts[0] === 'vendor' && GO_HOST.test(parts[1] ?? '') && parts.length > depth) {
    const vendored = parts.slice(1)
    const file =
      vendored.length > depth && isGoFile(vendored.at(-1) ?? '') ? vendored.at(-1) : undefined
    const folder = file ? vendored.slice(0, -1) : vendored
    return folder.some((part) => GLOB.test(part))
      ? { ecosystem: 'Go', rest: '' }
      : { package: folder.join('/'), ecosystem: 'Go', rest: file ?? '' }
  }
  return undefined
}

/** A segment of the Go module cache as written: `!x` stands for an upper-case `X`. */
const unescapeGo = (part: string) =>
  part.replace(/!([a-z])/g, (_, letter: string) => letter.toUpperCase())

/** Hosts whose module paths have an owner before the name (`host/owner/name`). */
const OWNER_HOSTS: ReadonlySet<string> = new Set(['github.com', 'gitlab.com', 'bitbucket.org'])

/**
 * Whether the last element of a path into a Go package is a file it holds (`log.go`, `LICENSE`,
 * `Makefile`, `go.work`) rather than a package folder; `yaml.v3` is a package.
 */
export const isGoFile = (part: string): boolean =>
  /\.(go|s|h|c|cc|cpp|proto|mod|sum|txt|md|json|ya?ml)$/.test(part) ||
  /^[A-Z][A-Z0-9_.-]*$/.test(part) ||
  part === 'Makefile' ||
  part === 'go.work'

/** The first path element of a Go module path: a host name, not a folder named like a file. */
const GO_HOST = /^(?!.*\.(?:js|mjs|cjs|ts|css|json|map|html|md)$)[a-z0-9-]+(\.[a-z0-9-]+)+$/
