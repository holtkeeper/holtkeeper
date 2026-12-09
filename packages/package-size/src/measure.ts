import { posix } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

import { type Entrypoint, MAX_PACKAGE_ENTRIES, declaredEntries } from './entries.ts'
import { entryNameOf, scanImports, toDistPath } from './imports.ts'

const gzipAsync = promisify(gzip)

/** What one published package version weighs. */
export interface PackageSize {
  /** Gzip bytes of the JS and CSS the main entrypoint (`.`) loads; absent without one. */
  main?: number
  /** Gzip bytes of every JS and CSS file the package ships. */
  gzip: number
  /** Entrypoints measured. */
  entrypoints: number
  /** Entrypoints declared, when there were more than `MAX_PACKAGE_ENTRIES`. */
  entrypointsFound?: number
  /** Bytes of every file in the archive, declarations, docs and source maps included. */
  unpacked: number
  /** Files in the archive. */
  files: number
  /** Runtime dependencies the manifest declares. */
  dependencies: number
}

const ignored = [
  '**/*.d.ts',
  '**/*.d.mts',
  '**/*.d.cts',
  '**/*.map',
  '**/*.md',
  '**/*.markdown',
  '**/*.tsbuildinfo',
  '**/LICEN[CS]E*',
  '**/CHANGELOG*',
  'package.json',
].map((glob) => new Bun.Glob(glob))

const isCode = (file: string) => /\.(?:[cm]?js|css)$/.test(file)
const isScript = (file: string) => /\.[cm]?js$/.test(file)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Measures one published package version from its unpacked archive (paths without the top folder,
 * `package/` for npm). Shipped JS and CSS are the files without declarations, source maps, docs,
 * licenses and `package.json`, gzipped at level 9 one by one. Entrypoints are the manifest's
 * (`packageEntries`), or for packages that declare none and ship no `index.js` every script no
 * other script imports; the main entrypoint is completed with the files it imports statically.
 * Imports of dependencies are not followed: sizes are the package's own code. Nothing is run.
 * Throws when `package.json` is not valid JSON.
 */
export async function measurePackage(files: ReadonlyMap<string, Uint8Array>): Promise<PackageSize> {
  const raw = files.get('package.json')
  const parsed: unknown = raw ? JSON.parse(new TextDecoder().decode(raw)) : {}
  const manifest = isRecord(parsed) ? parsed : {}
  const paths = new Set(files.keys())
  const shipped = [...paths].filter(
    (file) => isCode(file) && !ignored.some((glob) => glob.match(file)),
  )
  const shippedSet = new Set(shipped)
  const sizes = new Map(
    await Promise.all(
      shipped.map(
        async (file) =>
          [
            file,
            (await gzipAsync(files.get(file) ?? new Uint8Array(), { level: 9 })).byteLength,
          ] as const,
      ),
    ),
  )
  const decoder = new TextDecoder()
  const importCache = new Map<string, string[]>()
  const staticImports = (file: string) => {
    let found = importCache.get(file)
    if (!found) {
      const code = isScript(file) ? decoder.decode(files.get(file)) : ''
      const dir = posix.dirname(file)
      found = scanImports(code).static.flatMap((ref) => toDistPath(ref, dir, shippedSet) ?? [])
      importCache.set(file, found)
    }
    return found
  }
  const declared = declaredEntries(manifest, paths)
  const entries: Entrypoint[] = declared.length ? declared : importGraphEntries(shipped, files)
  const measured = entries.slice(0, MAX_PACKAGE_ENTRIES)
  const main = measured.find((entry) => entry.name === '.')
  const closure = new Set<string>()
  for (let queue = [...(main?.initial ?? [])], file = queue.pop(); file; file = queue.pop()) {
    if (closure.has(file)) continue
    closure.add(file)
    queue.push(...staticImports(file))
  }
  const sum = (list: Iterable<string>) => {
    let total = 0
    for (const file of list) total += sizes.get(file) ?? 0
    return total
  }
  const dependencies = manifest['dependencies']
  return {
    ...(main ? { main: sum(closure) } : {}),
    gzip: sum(shipped),
    entrypoints: measured.length,
    ...(entries.length > MAX_PACKAGE_ENTRIES ? { entrypointsFound: entries.length } : {}),
    unpacked: [...files.values()].reduce((total, data) => total + data.length, 0),
    files: files.size,
    dependencies: isRecord(dependencies) ? Object.keys(dependencies).length : 0,
  }
}

function importGraphEntries(
  shipped: readonly string[],
  files: ReadonlyMap<string, Uint8Array>,
): Entrypoint[] {
  const scripts = shipped.filter(isScript)
  const known = new Set(scripts)
  const imported = new Set<string>()
  const decoder = new TextDecoder()
  for (const file of scripts) {
    const found = scanImports(decoder.decode(files.get(file)))
    for (const ref of [...found.static, ...found.dynamic]) {
      const target = toDistPath(ref, posix.dirname(file), known)
      if (target) imported.add(target)
    }
  }
  return scripts
    .filter((file) => !imported.has(file))
    .map((file) => ({ name: `./${entryNameOf(file)}`, initial: [file] }))
}
