import type { DepGraph, DepNode } from '@holtkeeper/depgraph'
import {
  type JsWorkspace,
  type JsWorkspaces,
  type Manifest,
  declaredDependencies,
  lockfiles,
} from '@holtkeeper/depgraph-js'
import { parseGoMod } from '@holtkeeper/go-source'
import type { RepoSnapshotPackageRecord } from '@holtkeeper/store'

const LOCKFILE_NAMES = new Set(lockfiles.map((item) => item.file))
const MAX_CHAIN_HOPS = 6
const SKIPPED_DIRS = new Set(['node_modules', 'vendor', 'testdata', 'dist', 'build', '.git'])

const isObject = (value: unknown): value is Manifest =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseJsonObject = (content: string | undefined): Manifest | undefined => {
  if (!content) return undefined
  try {
    const parsed: unknown = JSON.parse(content)
    return isObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

const cleanPattern = (pattern: string) => pattern.replace(/^\.\//u, '').replace(/\/+$/u, '')

const normalizeSpecifierVersion = (range: string): string | undefined => {
  const trimmed = range.trim()
  if (!trimmed) return undefined
  if (
    trimmed.startsWith('workspace:') ||
    trimmed.startsWith('link:') ||
    trimmed.startsWith('file:') ||
    trimmed.startsWith('portal:')
  ) {
    return undefined
  }
  const npmAlias = trimmed.startsWith('npm:') ? trimmed.slice(4) : trimmed
  const atIdx = npmAlias.indexOf('@', 1)
  const rawVer = atIdx >= 0 ? npmAlias.slice(atIdx + 1) : npmAlias
  const stripped = rawVer.replace(/^[~^>=<v\s]+/u, '').trim()
  return /^\d+\.\d+\.\d+/u.test(stripped) ? stripped : rawVer || undefined
}

const isSkippedTreePath = (filePath: string): boolean => {
  const parts = filePath.split('/')
  for (let i = 0; i < parts.length - 1; i++) {
    const dir = parts[i]!
    if (SKIPPED_DIRS.has(dir) || dir.startsWith('.')) return true
  }
  return false
}

export function candidateDependencyTreePaths(treePaths: readonly string[]): string[] {
  const wanted = new Set<string>()
  for (const filePath of treePaths) {
    if (isSkippedTreePath(filePath)) continue
    const depth = filePath.split('/').length - 1
    if (depth > 4) continue
    const base = filePath.split('/').at(-1) ?? filePath
    if (
      base === 'package.json' ||
      base === 'pnpm-workspace.yaml' ||
      base === 'go.mod' ||
      LOCKFILE_NAMES.has(base)
    ) {
      wanted.add(filePath)
    }
  }
  return [...wanted].toSorted()
}

function buildWorkspacesInMemory(
  projectDir: string,
  allFiles: ReadonlyMap<string, string>,
): JsWorkspaces {
  const relFile = (subPath: string) =>
    projectDir === '.' ? subPath : subPath === '.' ? projectDir : `${projectDir}/${subPath}`

  const rootManifest = parseJsonObject(allFiles.get(relFile('package.json'))) ?? {}
  const patterns: string[] = []
  let source = 'package.json'

  const declared = rootManifest.workspaces
  patterns.push(
    ...stringList(
      Array.isArray(declared) ? declared : isObject(declared) ? declared.packages : undefined,
    ),
  )

  const pnpmText = allFiles.get(relFile('pnpm-workspace.yaml'))
  if (pnpmText) {
    try {
      const parsedYaml: unknown = Bun.YAML.parse(pnpmText)
      const pnpmPatterns = stringList(isObject(parsedYaml) ? parsedYaml.packages : undefined)
      if (pnpmPatterns.length > 0) {
        patterns.push(...pnpmPatterns)
        source = 'pnpm-workspace.yaml'
      }
    } catch {}
  }

  const includeGlobs = patterns
    .filter((p) => !p.startsWith('!'))
    .map((p) => new Bun.Glob(`${cleanPattern(p)}/package.json`))
  const excludeGlobs = patterns
    .filter((p) => p.startsWith('!'))
    .map((p) => new Bun.Glob(cleanPattern(p.slice(1))))

  const prefix = projectDir === '.' ? '' : `${projectDir}/`
  const packages: JsWorkspace[] = []
  if (includeGlobs.length > 0) {
    const matchedDirs: string[] = []
    for (const fullPath of allFiles.keys()) {
      if (!fullPath.endsWith('/package.json')) continue
      if (prefix && !fullPath.startsWith(prefix)) continue
      const subFile = prefix ? fullPath.slice(prefix.length) : fullPath
      if (!includeGlobs.some((glob) => glob.match(subFile))) continue
      const subDir = subFile.slice(0, -'/package.json'.length)
      if (!subDir || subDir.split('/').includes('node_modules')) continue
      if (excludeGlobs.some((glob) => glob.match(subDir))) continue
      matchedDirs.push(subDir)
    }
    for (const subDir of matchedDirs.toSorted()) {
      const manifest = parseJsonObject(allFiles.get(relFile(`${subDir}/package.json`)))
      if (!manifest) continue
      const name = typeof manifest.name === 'string' && manifest.name ? manifest.name : subDir
      const version =
        typeof manifest.version === 'string' && manifest.version ? manifest.version : undefined
      packages.push({
        name,
        ...(version ? { version } : {}),
        path: subDir,
        manifest,
      })
    }
  }

  const rootName =
    typeof rootManifest.name === 'string' && rootManifest.name
      ? rootManifest.name
      : projectDir === '.'
        ? 'root'
        : projectDir
  const rootVersion =
    typeof rootManifest.version === 'string' && rootManifest.version
      ? rootManifest.version
      : undefined

  return {
    source,
    root: {
      name: rootName,
      ...(rootVersion ? { version: rootVersion } : {}),
      path: '.',
      manifest: rootManifest,
    },
    packages,
  }
}

function extractFromDepGraph(graph: DepGraph, projectDir: string): RepoSnapshotPackageRecord[] {
  const nodesById = new Map<string, DepNode>(graph.nodes.map((n) => [n.id, n]))
  const adjacency = new Map<string, string[]>()
  for (const edge of graph.edges) {
    let list = adjacency.get(edge.from)
    if (!list) {
      list = []
      adjacency.set(edge.from, list)
    }
    list.push(edge.to)
  }

  interface PathInfo {
    direct: boolean
    importer: string
    chain: string[]
  }

  const visited = new Map<string, PathInfo>()
  const queue: { nodeId: string; importer: string; chain: string[] }[] = []

  const workspaceNodes = graph.nodes.filter((n) => n.kind === 'workspace')
  for (const ws of workspaceNodes) {
    const rawPath = ws.path ?? '.'
    const importerPath =
      projectDir === '.' ? rawPath : rawPath === '.' ? projectDir : `${projectDir}/${rawPath}`
    const neighbors = adjacency.get(ws.id) ?? []
    for (const targetId of neighbors) {
      const target = nodesById.get(targetId)
      if (!target || target.kind !== 'package' || !target.version) continue
      const existing = visited.get(targetId)
      if (!existing || !existing.direct) {
        visited.set(targetId, { direct: true, importer: importerPath, chain: [] })
        queue.push({
          nodeId: targetId,
          importer: importerPath,
          chain: [`${target.name}@${target.version}`],
        })
      }
    }
  }

  if (queue.length === 0) {
    for (const node of graph.nodes) {
      if (node.kind === 'package' && node.version && !visited.has(node.id)) {
        visited.set(node.id, { direct: true, importer: projectDir, chain: [] })
      }
    }
  }

  let head = 0
  while (head < queue.length) {
    const current = queue[head++]!
    if (current.chain.length >= MAX_CHAIN_HOPS) continue
    const neighbors = adjacency.get(current.nodeId) ?? []
    for (const nextId of neighbors) {
      if (visited.has(nextId)) continue
      const nextNode = nodesById.get(nextId)
      if (!nextNode || nextNode.kind !== 'package' || !nextNode.version) continue
      visited.set(nextId, {
        direct: false,
        importer: current.importer,
        chain: current.chain,
      })
      queue.push({
        nodeId: nextId,
        importer: current.importer,
        chain: [...current.chain, `${nextNode.name}@${nextNode.version}`],
      })
    }
  }

  const out: RepoSnapshotPackageRecord[] = []
  for (const [nodeId, info] of visited) {
    const node = nodesById.get(nodeId)
    if (!node || node.kind !== 'package' || !node.version) continue
    out.push({
      ecosystem: 'npm',
      name: node.name,
      version: node.version,
      direct: info.direct,
      ...(!info.direct && info.chain.length > 0 ? { via: info.chain.join(' -> ') } : {}),
      importer: info.importer,
    })
  }
  return out
}

export function extractSnapshotPackagesFromFiles(
  files: ReadonlyMap<string, string>,
): RepoSnapshotPackageRecord[] {
  const results = new Map<string, RepoSnapshotPackageRecord>()
  const putRecord = (record: RepoSnapshotPackageRecord) => {
    const key = `${record.ecosystem}\u0000${record.name}\u0000${record.version}\u0000${record.importer ?? ''}`
    const prev = results.get(key)
    if (!prev || (!prev.direct && record.direct)) {
      results.set(key, record)
    }
  }

  const projectLockDirs = new Set<string>()
  for (const filePath of files.keys()) {
    const slash = filePath.lastIndexOf('/')
    const dir = slash < 0 ? '.' : filePath.slice(0, slash)
    const base = slash < 0 ? filePath : filePath.slice(slash + 1)
    if (LOCKFILE_NAMES.has(base)) projectLockDirs.add(dir)
  }

  const coveredManifestDirs = new Set<string>()
  for (const projectDir of [...projectLockDirs].toSorted()) {
    const rel = (name: string) => (projectDir === '.' ? name : `${projectDir}/${name}`)
    const manifest = parseJsonObject(files.get(rel('package.json')))
    const preferredManager =
      typeof manifest?.packageManager === 'string'
        ? manifest.packageManager.split('@')[0]
        : undefined
    const present = lockfiles.filter((lf) => files.has(rel(lf.file)))
    const chosen = present.find((lf) => lf.manager === preferredManager) ?? present[0]
    if (!chosen) continue
    const lockText = files.get(rel(chosen.file))
    if (!lockText) continue

    const workspaces = buildWorkspacesInMemory(projectDir, files)
    coveredManifestDirs.add(projectDir)
    for (const ws of workspaces.packages) {
      coveredManifestDirs.add(projectDir === '.' ? ws.path : `${projectDir}/${ws.path}`)
    }

    try {
      const graph = chosen.parse(lockText, workspaces)
      const extracted = extractFromDepGraph(graph, projectDir)
      for (const rec of extracted) putRecord(rec)
    } catch {
      coveredManifestDirs.delete(projectDir)
    }
  }

  for (const [filePath, content] of files) {
    const slash = filePath.lastIndexOf('/')
    const dir = slash < 0 ? '.' : filePath.slice(0, slash)
    const base = slash < 0 ? filePath : filePath.slice(slash + 1)

    if (base === 'package.json' && !coveredManifestDirs.has(dir)) {
      const manifest = parseJsonObject(content)
      if (!manifest) continue
      for (const dep of declaredDependencies(manifest)) {
        const ver = normalizeSpecifierVersion(dep.range)
        if (!ver) continue
        putRecord({
          ecosystem: 'npm',
          name: dep.name,
          version: ver,
          direct: true,
          importer: dir,
        })
      }
    }

    if (base === 'go.mod') {
      try {
        const mod = parseGoMod(content)
        const replaceByKey = new Map<string, { to: string; toVersion?: string; local: boolean }>()
        for (const rep of mod.replace) {
          replaceByKey.set(rep.version ? `${rep.path}@${rep.version}` : rep.path, rep)
        }
        for (const req of mod.require) {
          const rep = replaceByKey.get(`${req.path}@${req.version}`) ?? replaceByKey.get(req.path)
          if (rep?.local) continue
          const name = rep ? rep.to : req.path
          const version = (rep?.toVersion ?? req.version).replace(/^v/u, '')
          if (!version) continue
          putRecord({
            ecosystem: 'Go',
            name,
            version,
            direct: !req.indirect,
            ...(req.indirect && mod.module ? { via: `${mod.module} (indirect)` } : {}),
            importer: dir,
          })
        }
      } catch {}
    }
  }

  return [...results.values()]
}
