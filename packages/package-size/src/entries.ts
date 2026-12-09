/** One way into a package and the files it loads. Paths are relative to the archive root. */
export interface Entrypoint {
  name: string
  /** Files loaded on import: the entry file and what it imports statically. */
  initial: string[]
}

/** Conditions of `exports` a bundler for browsers picks, most preferred first. */
const conditions = ['browser', 'import', 'module', 'default', 'require', 'node']

/** Entrypoints of one package that are measured. */
export const MAX_PACKAGE_ENTRIES = 100

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function pick(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = pick(item)
      if (found) return found
    }
    return undefined
  }
  if (!isRecord(value)) return undefined
  for (const key of conditions) {
    const found = key in value ? pick(value[key]) : undefined
    if (found) return found
  }
  for (const [key, item] of Object.entries(value)) {
    if (key === 'types' || key === 'typings' || conditions.includes(key)) continue
    const found = pick(item)
    if (found) return found
  }
  return undefined
}

const clean = (path: string) => path.replace(/^\.\//, '')

function existing(target: string, files: ReadonlySet<string>): string | undefined {
  const path = clean(target)
  return [path, `${path}.js`, `${path}.mjs`, `${path}/index.js`, `${path}/index.mjs`].find(
    (candidate) => files.has(candidate),
  )
}

const escape = (text: string) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')

/** Every entrypoint the manifest declares, before the `MAX_PACKAGE_ENTRIES` cap. */
export function declaredEntries(
  manifest: Record<string, unknown>,
  files: ReadonlySet<string>,
): Entrypoint[] {
  const entries: Entrypoint[] = []
  const add = (name: string, target: string | undefined) => {
    const file = target ? existing(target, files) : undefined
    if (file) entries.push({ name, initial: [file] })
  }
  const exports = manifest['exports']
  if (exports !== undefined && exports !== null) {
    const map =
      isRecord(exports) && Object.keys(exports).some((key) => key.startsWith('.'))
        ? exports
        : { '.': exports }
    const patterns: [string, string][] = []
    for (const [subpath, value] of Object.entries(map)) {
      if (!subpath.startsWith('.') || subpath === './package.json') continue
      const target = pick(value)
      if (!target) continue
      if (subpath.includes('*') && target.includes('*')) patterns.push([subpath, target])
      else add(subpath, target)
    }
    for (const [subpath, target] of patterns) {
      const pattern = new RegExp(`^${escape(clean(target)).replace('*', '(.+)')}$`)
      for (const file of files) {
        const match = pattern.exec(file)?.[1]
        if (match !== undefined) add(subpath.replace('*', match), file)
      }
    }
    return entries
  }
  const browser = typeof manifest['browser'] === 'string' ? manifest['browser'] : undefined
  const main = [manifest['module'], browser, manifest['main'], 'index.js'].find(
    (value): value is string => typeof value === 'string' && existing(value, files) !== undefined,
  )
  add('.', main)
  return entries
}

/**
 * Entry files of a package by subpath: what a browser bundler resolves for each `exports`
 * subpath (conditions `browser`, `import`, `module`, `default`, `require`, `node`; never `types`),
 * then `*` patterns expanded over the archive, at most `MAX_PACKAGE_ENTRIES` in all. Without
 * `exports`: `module`, a string `browser`, `main`, else `index.js`. Subpaths whose file is missing
 * are left out.
 */
export function packageEntries(
  manifest: Record<string, unknown>,
  files: ReadonlySet<string>,
): Entrypoint[] {
  return declaredEntries(manifest, files).slice(0, MAX_PACKAGE_ENTRIES)
}
