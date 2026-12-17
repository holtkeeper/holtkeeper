/** Private packages a repository installs from its forge, by what its lockfiles and go.mod name. */
export interface PackageSources {
  /** npm packages by the forge project (numeric id or path) whose registry serves them. */
  npm: Map<string, Set<string>>
  /** npm packages the forge serves without naming their project. */
  unresolved: Set<string>
  /** Go modules below the forge host, as paths without the host and the `/v2` suffix. */
  go: Set<string>
}

/** File names `packageSources` reads. */
export const PACKAGE_FILES: readonly string[] = [
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'go.mod',
]

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const decoded = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** The packages `files` (name and content) install from the GitLab instance at `forgeUrl`. */
export function packageSources(
  files: readonly { name: string; text: string }[],
  forgeUrl: string,
): PackageSources {
  const url = new URL(forgeUrl)
  const base = `${url.host}${url.pathname.replace(/\/+$/, '')}`
  const tarball = new RegExp(
    `${escaped(base)}/api/v4/(?:projects/([^/\\s"']+)/)?packages/npm/((?:@|%40)[^/\\s"'%]+(?:/|%2[fF])[^/\\s"']+|[^/\\s"'@]+)/-/`,
    'g',
  )
  const module = new RegExp(
    `^\\s*(?:require\\s+)?${escaped(`${url.hostname}${url.pathname.replace(/\/+$/, '')}`)}/(\\S+)\\s+v\\d`,
    'gm',
  )
  const sources: PackageSources = { npm: new Map(), unresolved: new Set(), go: new Set() }
  for (const { name, text } of files) {
    if (name.endsWith('go.mod')) {
      for (const [, path = ''] of text.matchAll(module))
        sources.go.add(path.replace(/\/v\d+$/, '').replace(/\.git$/, ''))
      continue
    }
    for (const [, project, encoded = ''] of text.matchAll(tarball)) {
      const packageName = decoded(encoded)
      if (!project) {
        sources.unresolved.add(packageName)
        continue
      }
      const id = decoded(project)
      const names = sources.npm.get(id) ?? new Set()
      names.add(packageName)
      sources.npm.set(id, names)
    }
  }
  return sources
}
