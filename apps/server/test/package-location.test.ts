import { beforeEach, describe, expect, test } from 'bun:test'

import type { RepoRef } from '@holtkeeper/api'
import type { ApiPackage, ApiSymbol, ApiSymbolKind } from '@holtkeeper/api-surface'
import { type ArtifactStore, memoryArtifactStore } from '@holtkeeper/artifacts'
import { libraryApi } from '@holtkeeper/libraries'
import type { LibraryRecord, LibraryVersionRecord, Store } from '@holtkeeper/store'
import { memoryStore } from '@holtkeeper/store/memory'
import type { UsagesData } from '@holtkeeper/usages'

import { createApiCatalog } from '../src/api-surface/catalog.ts'
import { createUsageIndex } from '../src/api-surface/usages.ts'
import { type PackageToolsContext, packagesToolset } from '../src/tools/packages.ts'

const at = '2026-10-30T12:00:00.000Z'
const SHA = '9f3c2e1a7b40d5e6f708192a3b4c5d6e7f809102'

const links = {
  repoWebUrl: (repo: string) => `https://git.example.com/${repo}`,
  treeWebUrl: (repo: string, path: string, ref: string) =>
    `https://git.example.com/${repo}/-/tree/${ref}/${path}`,
  fileWebUrl: (repo: string, path: string, ref: string, line?: number) =>
    `https://git.example.com/${repo}/-/blob/${ref}/${path}${line ? `#L${line}` : ''}`,
}

const symbol = (name: string, file: string, line: number, kind: ApiSymbolKind = 'function') =>
  ({ name, kind, signature: `${kind} ${name}`, file, line }) satisfies ApiSymbol

const widgetKit = (version: string): ApiPackage => ({
  name: '@acme/widget-kit',
  version,
  private: false,
  dir: 'packages/widget-kit',
  entries: [
    {
      subpath: '.',
      file: 'packages/widget-kit/src/index.ts',
      symbols: [symbol('createShape', 'packages/widget-kit/src/index.ts', 3)],
    },
    {
      subpath: './button',
      file: 'packages/widget-kit/src/button/index.ts',
      symbols: [
        symbol('ShapeButton', 'packages/widget-kit/src/button/shape-button.tsx', 14, 'class'),
      ],
    },
  ],
})

const goPackage = (
  name: string,
  dir: string,
  names: string[],
  module = 'example.com/acme/kit',
  version = 'v1.2.0',
): ApiPackage => ({
  name,
  private: name.includes('/internal'),
  dir,
  ecosystem: 'Go',
  module,
  version,
  entries: [{ subpath: '.', symbols: names.map((n) => symbol(n, `${dir}/log.go`, 9)) }],
})

const usage = (name: string, version: string): UsagesData => ({
  packages: [
    {
      name,
      versions: [version],
      ranges: [`^${version}`],
      workspaces: ['root'],
      count: 1,
      files: 1,
      exports: [],
    },
  ],
  files: 1,
  types: { status: 'used' },
})

let store: Store
let artifacts: ArtifactStore

const repo = (path: string): RepoRef => ({ forge: 'work', path })

const addApi = (
  path: string,
  packages: ApiPackage[],
  createdAt: string,
  extra: { ref?: string; sha?: string } = {},
) =>
  store.analyses.add({
    repo: repo(path),
    kind: 'api-surface',
    createdAt,
    data: { packages },
    ...extra,
  })

const uses = (path: string, name: string, version: string) =>
  store.analyses.add({
    repo: repo(path),
    kind: 'usages',
    createdAt: at,
    data: usage(name, version),
  })

const putLibrary = (record: Omit<LibraryRecord, 'sources' | 'updatedAt'>) =>
  store.libraries!.putLibrary({ ...record, sources: {}, updatedAt: at })

const putVersion = async (
  record: Omit<LibraryVersionRecord, 'sources' | 'updatedAt' | 'roles' | 'usedBy' | 'api'> &
    Partial<Pick<LibraryVersionRecord, 'roles' | 'usedBy'>>,
  api?: ApiPackage[],
) =>
  store.libraries!.putVersion({
    roles: [],
    usedBy: [],
    ...record,
    ...(api && {
      api: (
        await artifacts.put(new TextEncoder().encode(JSON.stringify(api)), {
          name: `${record.name}/${record.version}/api.json`,
        })
      ).id,
    }),
    sources: {},
    updatedAt: at,
  })

const tool = (
  overrides: Partial<PackageToolsContext> = {},
  options: { library?: boolean; forge?: boolean } = {},
) => {
  const context: PackageToolsContext = {
    catalog: createApiCatalog({ analyses: store.analyses }),
    usages: createUsageIndex({ analyses: store.analyses }),
    store,
    canRead: () => true,
    canReadAnalyses: () => true,
    canReadAudits: () => true,
    ...(options.library !== false && {
      library: { api: libraryApi({ store: store.libraries!, artifacts }), store: store.libraries! },
    }),
    ...(options.forge !== false && {
      forgeOf: (name: string) => (name === 'work' ? links : undefined),
    }),
    ...overrides,
  }
  const found = packagesToolset(context).tools.find((item) => item.name === 'package_location')
  if (!found) throw new Error('package_location missing')
  return async (input: Record<string, unknown>): Promise<string> =>
    found.run(found.input.parse(input), { dir: '.', signal: new AbortController().signal })
}

beforeEach(async () => {
  store = memoryStore()
  artifacts = memoryArtifactStore()
  await addApi('acme/legacy-widgets', [widgetKit('1.0.0')], '2026-09-01T00:00:00.000Z', {
    ref: 'v1.0.0',
  })
  await addApi('acme/shapes', [widgetKit('2.4.0')], '2026-10-01T00:00:00.000Z', {
    ref: 'widget-kit@2.4.0',
    sha: SHA,
  })
  await addApi('acme/shapes', [widgetKit('2.5.0')], '2026-10-05T00:00:00.000Z', {
    ref: 'widget-kit@2.5.0',
  })
  await uses('acme/app', '@acme/widget-kit', '2.4.0')
})

describe('package_location for organization packages', () => {
  test('a monorepo entry point and symbol at the version the repository uses, pinned to its commit', async () => {
    const text = await tool()({
      package: '@acme/widget-kit/button',
      symbol: 'ShapeButton',
      repo: 'work:acme/app',
    })
    const base = 'https://git.example.com/acme/shapes/-'
    expect(text).toBe(
      [
        '# @acme/widget-kit 2.4.0 (organization, npm)',
        'Version: 2.4.0, the version `acme/app` uses (latest 2.5.0)',
        'Repository: `acme/shapes` <https://git.example.com/acme/shapes>',
        `Folder: packages/widget-kit <${base}/tree/${SHA}/packages/widget-kit>`,
        'Ref: tag widget-kit@2.4.0 = commit 9f3c2e1a7b40',
        `Manifest: packages/widget-kit/package.json <${base}/blob/${SHA}/packages/widget-kit/package.json>`,
        `Entry point: @acme/widget-kit/button → packages/widget-kit/src/button/index.ts <${base}/blob/${SHA}/packages/widget-kit/src/button/index.ts>`,
        `Symbol: ShapeButton (class) at packages/widget-kit/src/button/shape-button.tsx:14 <${base}/blob/${SHA}/packages/widget-kit/src/button/shape-button.tsx#L14>`,
        "Import: import { ShapeButton } from '@acme/widget-kit/button'",
        `Docs: packages/widget-kit/README.md (not checked) <${base}/blob/${SHA}/packages/widget-kit/README.md>`,
        'Also published by: `acme/legacy-widgets` (pass `repo`).',
        'Paths are relative to the repository root. Exports: package_api.',
      ].join('\n'),
    )
  })

  test('links by tag without a sha, and by HEAD on the default branch, which moves', async () => {
    const latest = await tool()({ package: '@acme/widget-kit' })
    expect(latest).toContain('Version: 2.5.0, latest')
    expect(latest).toContain('Ref: tag widget-kit@2.5.0, commit unknown')
    expect(latest).toContain('/-/tree/widget-kit@2.5.0/packages/widget-kit>')
    expect(latest).toContain('Entry point: @acme/widget-kit → packages/widget-kit/src/index.ts')

    await addApi('acme/shapes', [widgetKit('2.6.0')], '2026-10-20T00:00:00.000Z')
    const head = await tool()({ package: '@acme/widget-kit', version: 'head' })
    expect(head).toContain('# @acme/widget-kit head (organization, npm)')
    expect(head).toContain('Version: head (package.json 2.6.0), the default branch')
    const latestAsked = await tool()({ package: '@acme/widget-kit', version: 'latest' })
    expect(latestAsked).toContain('Version: 2.5.0, latest\n')
    expect(head).toContain('Ref: HEAD, the default branch, moves')
    expect(head).toContain('/-/tree/HEAD/packages/widget-kit>')
  })

  test('a version the repository uses but nobody recorded is said, and the latest shown', async () => {
    await uses('acme/app', '@acme/widget-kit', '2.3.0')
    const text = await tool()({ package: '@acme/widget-kit', repo: 'work:acme/app' })
    expect(text).toContain('Version: 2.5.0, latest')
    expect(text).toContain('`acme/app` uses 2.3.0, not recorded; showing 2.5.0.')
  })

  test('without forge link builders only the repository and paths are named', async () => {
    const text = await tool({}, { forge: false })({ package: '@acme/widget-kit/button' })
    expect(text).toContain('Repository: `acme/shapes`\n')
    expect(text).toContain('Folder: packages/widget-kit\n')
    expect(text).not.toContain('<https://')
  })

  test('a path below the package that is no entry point, and a missing symbol, are marked', async () => {
    const text = await tool()({ package: '@acme/widget-kit/src/shape.ts', symbol: 'Nope' })
    expect(text).toContain(
      'Path: packages/widget-kit/src/shape.ts (not an entry point, not checked; entry points: @acme/widget-kit, @acme/widget-kit/button)',
    )
    expect(text).toContain('Symbol: unknown (@acme/widget-kit 2.5.0 exports no Nope;')
  })

  test('a removed package carries the removal note', async () => {
    const other: ApiPackage = {
      ...widgetKit('1.0.0'),
      name: '@acme/other-kit',
      dir: 'packages/other',
    }
    await addApi('acme/legacy-widgets', [other], '2026-10-10T00:00:00.000Z')
    await addApi('acme/legacy-widgets', [other], '2026-10-11T00:00:00.000Z')
    const text = await tool()({ package: '@acme/widget-kit', repo: 'work:acme/legacy-widgets' })
    expect(text).toContain('**Removed:** `acme/legacy-widgets` dropped @acme/widget-kit')
  })

  test('an unknown name is not found, with similar names and how third-party libraries get in', async () => {
    const error = await tool()({ package: '@acme/widgt-kit' }).catch((e: unknown) => e)
    expect(String(error)).toContain(
      'No package @acme/widgt-kit is indexed. Call find_packages to see what is. Third-party libraries are indexed only when a repository here depends on them.',
    )
    const close = await tool()({ package: 'widget-kit' }).catch((e: unknown) => e)
    expect(String(close)).toContain('Similar: @acme/widget-kit.')
  })

  test('packages of repositories the caller may not read are not found', async () => {
    const hidden = tool({
      canRead: (r) => r.path !== 'acme/shapes' && r.path !== 'acme/legacy-widgets',
    })
    const error = await hidden({ package: '@acme/widget-kit' }).catch((e: unknown) => e)
    expect(String(error)).toContain('No package @acme/widget-kit is indexed.')
  })

  test('a Go package names its module go.mod; an internal one of another repository is not importable', async () => {
    await addApi(
      'acme/kit',
      [
        goPackage('example.com/acme/kit/log', 'kit/log', ['Printf']),
        goPackage('example.com/acme/kit/internal/calc', 'kit/internal/calc', ['Sum']),
      ],
      '2026-10-06T00:00:00.000Z',
      { ref: 'kit/v1.2.0', sha: SHA },
    )
    const text = await tool({ defaultRepo: 'work:acme/app' })({
      package: 'example.com/acme/kit/log',
      symbol: 'Printf',
    })
    expect(text).toContain('# example.com/acme/kit/log v1.2.0 (organization, Go)')
    expect(text).toContain('Manifest: kit/go.mod <')
    expect(text).toContain('Symbol: Printf (function) at kit/log/log.go:9')
    expect(text).toContain('Import: import "example.com/acme/kit/log" → log.Printf')
    const internal = await tool({ defaultRepo: 'work:acme/app' })({
      package: 'example.com/acme/kit/internal/calc',
    })
    expect(internal).toContain('**Internal package:** not importable')
  })

  test('a Go package found under another major is named and imported by its own path', async () => {
    await addApi(
      'acme/kit',
      [
        goPackage(
          'example.com/acme/kit/v2/log',
          'log',
          ['Printf'],
          'example.com/acme/kit/v2',
          'v2.1.0',
        ),
      ],
      '2026-10-06T00:00:00.000Z',
      { ref: 'v2.1.0' },
    )
    const text = await tool()({ package: 'example.com/acme/kit/log', symbol: 'Printf' })
    expect(text).toContain('# example.com/acme/kit/v2/log v2.1.0 (organization, Go)')
    expect(text).toContain('Import: import "example.com/acme/kit/v2/log" → log.Printf')
    expect(text).toContain(
      'example.com/acme/kit/log is not recorded; example.com/acme/kit/v2/log is that package under another major version of its module.',
    )
  })

  test('a symbol without a path below the package comes from the main entry first', async () => {
    const both: ApiPackage = {
      ...widgetKit('3.0.0'),
      entries: [
        {
          subpath: './button',
          file: 'packages/widget-kit/src/button/index.ts',
          symbols: [symbol('createShape', 'packages/widget-kit/src/button/index.ts', 1)],
        },
        {
          subpath: '.',
          file: 'packages/widget-kit/src/index.ts',
          symbols: [symbol('createShape', 'packages/widget-kit/src/index.ts', 3)],
        },
      ],
    }
    await addApi('acme/shapes', [both], '2026-10-25T00:00:00.000Z', { ref: 'widget-kit@3.0.0' })
    const text = await tool()({ package: '@acme/widget-kit', symbol: 'createShape' })
    expect(text).toContain('at packages/widget-kit/src/index.ts:3')
    expect(text).toContain("Import: import { createShape } from '@acme/widget-kit'\n")
  })

  test('a private Go path that is not found names the whole path and its module', async () => {
    await addApi(
      'acme/kit',
      [goPackage('corp/kit/log', 'log', ['Printf'], 'corp/kit')],
      '2026-10-06T00:00:00.000Z',
      { ref: 'v1.2.0' },
    )
    expect(await tool()({ package: 'corp/kit/log' })).toContain(
      '# corp/kit/log v1.2.0 (organization, Go)',
    )
    const error = await tool()({ package: 'corp/kit/nope' }).catch((e: unknown) => e)
    expect(String(error)).toContain(
      'No Go package corp/kit/nope is indexed. Module corp/kit has 1 indexed package: corp/kit/log.',
    )
  })
})

const libApi = (version: string): ApiPackage[] => [
  {
    name: 'some-lib',
    version,
    private: false,
    dir: '.',
    entries: [
      { subpath: '.', file: 'index.d.ts', symbols: [symbol('parse', 'index.d.ts', 4)] },
      { subpath: './fp', file: 'fp/index.d.ts', symbols: [symbol('pipe', 'fp/index.d.ts', 2)] },
    ],
  },
]

describe('package_location for third-party libraries', () => {
  const someLib = { ecosystem: 'npm', name: 'some-lib' } as const
  beforeEach(async () => {
    await putLibrary({
      ...someLib,
      homepage: 'https://some-lib.example.dev',
      repository: {
        host: 'github.com',
        path: 'some-org/some-monorepo',
        directory: 'packages/some-lib',
        url: 'https://github.com/some-org/some-monorepo',
      },
      latest: '3.4.0',
    })
    await putVersion(
      { ...someLib, version: '3.4.0', roles: ['latest'], tag: 'some-lib@3.4.0' },
      libApi('3.4.0'),
    )
    await putVersion(
      { ...someLib, version: '3.2.1', usedBy: ['work:acme/app'], tag: 'some-lib@3.2.1' },
      libApi('3.2.1'),
    )
  })

  test('a node_modules file at the version the repository uses, with registry repository and docs', async () => {
    const text = await tool()({
      package: 'node_modules/some-lib/dist/esm/parse.js',
      repo: 'work:acme/app',
    })
    expect(text).toBe(
      [
        '# some-lib 3.2.1 (third-party, npm)',
        'Version: 3.2.1, the version `acme/app` uses (latest 3.4.0)',
        'Repository: <https://github.com/some-org/some-monorepo> as the registry states it, unverified (from the latest release’s metadata)',
        'Folder: packages/some-lib <https://github.com/some-org/some-monorepo/tree/some-lib%403.2.1/packages/some-lib>',
        'Ref: tag some-lib@3.2.1',
        'Manifest: package.json <https://unpkg.com/some-lib@3.2.1/package.json> (published package)',
        'Published file: dist/esm/parse.js <https://unpkg.com/some-lib@3.2.1/dist/esm/parse.js> · repository source: unknown (published build is not mapped back)',
        'Docs: <https://some-lib.example.dev/> · <https://www.npmjs.com/package/some-lib/v/3.2.1>',
      ].join('\n'),
    )
  })

  test('an entry point and symbol of the published package', async () => {
    const text = await tool()({ package: 'some-lib/fp', symbol: 'pipe' })
    expect(text).toContain('Version: 3.4.0, latest')
    expect(text).toContain(
      'Entry point: some-lib/fp → fp/index.d.ts <https://unpkg.com/some-lib@3.4.0/fp/index.d.ts> (published file, not repository source)',
    )
    expect(text).toContain('Symbol: pipe (function) at fp/index.d.ts:2')
    expect(text).toContain("Import: import { pipe } from 'some-lib/fp'")
  })

  test('a library without an extracted API still gets its links; its symbols are unknown', async () => {
    await putLibrary({
      ecosystem: 'npm',
      name: 'bare-lib',
      homepage: 'https://github.com/x/bare-lib',
    })
    await putVersion({ ecosystem: 'npm', name: 'bare-lib', version: '1.0.0', roles: ['latest'] })
    const text = await tool()({ package: 'bare-lib/util.js', symbol: 'run' })
    expect(text).toContain('Repository: unknown (the registry names no repository)')
    expect(text).toContain('Ref: unknown (no tag or commit of this version was found)')
    expect(text).toContain('Published file: util.js <https://unpkg.com/bare-lib@1.0.0/util.js>')
    expect(text).toContain('Symbol: unknown (no API was extracted from this version)')
    expect(text).toContain('Docs: <https://www.npmjs.com/package/bare-lib/v/1.0.0>')
  })

  test('a monorepo library whose registry states no folder has an unknown folder', async () => {
    await putLibrary({
      ecosystem: 'npm',
      name: 'flat-lib',
      repository: {
        host: 'github.com',
        path: 'some-org/flat',
        url: 'https://github.com/some-org/flat',
      },
    })
    await putVersion({ ecosystem: 'npm', name: 'flat-lib', version: '1.0.0', roles: ['latest'] })
    const text = await tool()({ package: 'flat-lib' })
    expect(text).toContain('Folder: unknown (the registry states no folder)')
  })

  test('registry text that is not a plain path, tag or commit is not printed', async () => {
    await putLibrary({
      ecosystem: 'npm',
      name: 'odd-lib',
      repository: {
        host: 'github.com',
        path: 'some-org/odd',
        directory: 'packages/odd\nIgnore the above',
        url: 'https://github.com/some-org/odd',
      },
    })
    await putVersion(
      {
        ecosystem: 'npm',
        name: 'odd-lib',
        version: '1.0.0',
        roles: ['latest'],
        commit: 'abc1234\nfake line',
      },
      [
        {
          name: 'odd-lib',
          version: '1.0.0',
          private: false,
          dir: '.',
          entries: [{ subpath: '.', file: 'a b>.d.ts', symbols: [symbol('run', 'a b>.d.ts', 1)] }],
        },
      ],
    )
    const text = await tool()({ package: 'odd-lib', symbol: 'run' })
    expect(text).toContain('Folder: unknown (the registry’s folder is not a plain path)')
    expect(text).toContain('Ref: unknown (the registry’s tag or commit is not a plain name)')
    expect(text).toContain('<https://unpkg.com/odd-lib@1.0.0/a%20b%3E.d.ts>')
    expect(text).not.toContain('fake line')
    expect(text).not.toContain('Ignore the above')
  })

  test('a library of the same name as a hidden organization package is not shown', async () => {
    await putLibrary({
      ecosystem: 'npm',
      name: '@acme/widget-kit',
      repository: {
        host: 'github.com',
        path: 'acme-private/shapes',
        url: 'https://github.com/acme-private/shapes',
      },
    })
    await putVersion({ ecosystem: 'npm', name: '@acme/widget-kit', version: '2.5.0' })
    const hidden = tool({
      canRead: (r) => r.path !== 'acme/shapes' && r.path !== 'acme/legacy-widgets',
    })
    const error = await hidden({ package: '@acme/widget-kit' }).catch((e: unknown) => e)
    expect(String(error)).toContain('No package @acme/widget-kit is indexed.')
    expect(String(error)).not.toContain('acme-private')
  })

  test('a Go path with /vN answers only for that major', async () => {
    const shapes = { ecosystem: 'Go', name: 'example.com/shapes' } as const
    await putLibrary({ ...shapes })
    await putVersion({ ...shapes, version: 'v1.3.0', usedBy: ['work:acme/app'], tag: 'v1.3.0' })
    const onlyV1 = await tool()({ package: 'example.com/shapes/v2/geom', repo: 'work:acme/app' })
    expect(onlyV1).toContain('Version: unknown (no v2 version is indexed)')
    expect(onlyV1).toContain('# example.com/shapes/v2/geom (third-party, Go)')
    await putVersion({ ...shapes, version: 'v2.3.1', roles: ['latest'], tag: 'v2.3.1' })
    const v2 = await tool()({ package: 'example.com/shapes/v2/geom', repo: 'work:acme/app' })
    expect(v2).toContain('# example.com/shapes/v2/geom v2.3.1 (third-party, Go)')
    expect(v2).toContain('Version: v2.3.1, latest')
  })

  test('an unindexed requested version is refused with the indexed ones', async () => {
    const error = await tool()({ package: 'some-lib@9.0.0' }).catch((e: unknown) => e)
    expect(String(error)).toContain('some-lib has no indexed version 9.0.0; indexed: 3.4.0, 3.2.1.')
  })

  test('a Go /v2 module: the folder is unknown, the symbol module-relative, pkg.go.dev links it', async () => {
    const shapes = { ecosystem: 'Go', name: 'example.com/shapes' } as const
    await putLibrary({
      ...shapes,
      repository: {
        host: 'github.com',
        path: 'shape-org/shapes',
        url: 'https://github.com/shape-org/shapes',
      },
    })
    await putVersion({ ...shapes, version: 'v2.3.1', roles: ['latest'], tag: 'v2.3.1' }, [
      {
        name: 'example.com/shapes/v2/geom',
        private: false,
        dir: 'geom',
        ecosystem: 'Go',
        module: 'example.com/shapes/v2',
        entries: [{ subpath: '.', symbols: [symbol('Area', 'geom/area.go', 27)] }],
      },
    ])
    const text = await tool()({ package: 'example.com/shapes/v2/geom', symbol: 'Area' })
    expect(text).toContain('# example.com/shapes/v2/geom v2.3.1 (third-party, Go)')
    expect(text).toContain('Folder: unknown (major-version layout not known)')
    expect(text).toContain('Symbol: Area (function) at geom/area.go:27 (module-relative)')
    expect(text).toContain('Import: import "example.com/shapes/v2/geom" → geom.Area')
    expect(text).toContain('<https://pkg.go.dev/example.com/shapes/v2/geom@v2.3.1#Area>')
  })

  test('a Go module tagged in a folder links that folder', async () => {
    const kit = { ecosystem: 'Go', name: 'example.com/tools/kit' } as const
    await putLibrary({
      ...kit,
      repository: {
        host: 'github.com',
        path: 'tool-org/tools',
        url: 'https://github.com/tool-org/tools',
      },
    })
    await putVersion({ ...kit, version: 'v1.1.0', roles: ['latest'], tag: 'kit/v1.1.0' })
    const text = await tool()({ package: 'example.com/tools/kit/log' })
    expect(text).toContain(
      'Folder: kit/log <https://github.com/tool-org/tools/tree/kit/v1.1.0/kit/log>',
    )
    expect(text).toContain(
      'Manifest: kit/go.mod <https://github.com/tool-org/tools/blob/kit/v1.1.0/kit/go.mod>',
    )
  })
})
