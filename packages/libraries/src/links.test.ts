import { describe, expect, test } from 'bun:test'

import { repositoryWebUrl, safeWebUrl } from './links.ts'

describe('repositoryWebUrl', () => {
  test('links folders and files on github.com, gitlab.com and bitbucket.org at a ref', () => {
    expect(
      repositoryWebUrl(
        { host: 'github.com', path: 'some-org/some-monorepo' },
        { kind: 'tree', ref: 'some-lib@3.2.1', path: 'packages/some-lib' },
      ),
    ).toBe('https://github.com/some-org/some-monorepo/tree/some-lib%403.2.1/packages/some-lib')
    expect(
      repositoryWebUrl(
        { host: 'gitlab.com', path: 'shape-group/sub/shapes' },
        { kind: 'blob', ref: 'geom/v1.2.0', path: 'geom/area.go', line: 27 },
      ),
    ).toBe('https://gitlab.com/shape-group/sub/shapes/-/blob/geom/v1.2.0/geom/area.go#L27')
    expect(
      repositoryWebUrl(
        { host: 'bitbucket.org', path: 'widget-team/widgets' },
        { kind: 'blob', ref: 'v2.0.0', path: 'src/a b.ts', line: 3 },
      ),
    ).toBe('https://bitbucket.org/widget-team/widgets/src/v2.0.0/src/a%20b.ts#lines-3')
    expect(
      repositoryWebUrl(
        { host: 'github.com', path: 'some-org/some-lib' },
        { kind: 'tree', ref: 'abc123', path: '.' },
      ),
    ).toBe('https://github.com/some-org/some-lib/tree/abc123')
  })

  test('without a ref only the repository root is linked', () => {
    expect(
      repositoryWebUrl({ host: 'github.com', path: 'some-org/some-lib' }, { kind: 'tree' }),
    ).toBe('https://github.com/some-org/some-lib')
    expect(
      repositoryWebUrl(
        { host: 'github.com', path: 'some-org/some-lib' },
        { kind: 'tree', path: 'packages/x' },
      ),
    ).toBeUndefined()
  })

  test('refuses unknown hosts, odd owner segments and paths that climb out', () => {
    expect(
      repositoryWebUrl({ host: 'git.example.com', path: 'a/b' }, { kind: 'tree', ref: 'v1' }),
    ).toBeUndefined()
    expect(
      repositoryWebUrl({ host: 'github.com', path: 'a/b/c' }, { kind: 'tree', ref: 'v1' }),
    ).toBeUndefined()
    expect(
      repositoryWebUrl({ host: 'github.com', path: 'a/<b>' }, { kind: 'tree', ref: 'v1' }),
    ).toBeUndefined()
    expect(
      repositoryWebUrl({ host: 'github.com', path: '../b' }, { kind: 'tree', ref: 'v1' }),
    ).toBeUndefined()
    expect(
      repositoryWebUrl(
        { host: 'github.com', path: 'a/b' },
        { kind: 'blob', ref: 'v1', path: '../secret' },
      ),
    ).toBeUndefined()
  })
})

describe('safeWebUrl', () => {
  test('keeps public https URLs, normalized, and refuses http, private hosts, credentials and spaces', () => {
    expect(safeWebUrl('https://some-lib.example.dev/docs')).toBe(
      'https://some-lib.example.dev/docs',
    )
    expect(safeWebUrl('https://Example.org')).toBe('https://example.org/')
    expect(safeWebUrl('http://example.org')).toBeUndefined()
    expect(safeWebUrl('https://10.0.0.5/')).toBeUndefined()
    expect(safeWebUrl('https://169.254.169.254/latest')).toBeUndefined()
    expect(safeWebUrl('https://[::1]/')).toBeUndefined()
    expect(safeWebUrl('https://localhost/')).toBeUndefined()
    expect(safeWebUrl('https://docs.local/')).toBeUndefined()
    expect(safeWebUrl('https://wiki.corp.internal/')).toBeUndefined()
    expect(safeWebUrl('javascript:alert(1)')).toBeUndefined()
    expect(safeWebUrl('https://u:p@example.com/')).toBeUndefined()
    expect(safeWebUrl('https://example.com/a b')).toBeUndefined()
    expect(safeWebUrl('https://example.com/>x')).toBeUndefined()
    expect(safeWebUrl('/relative')).toBeUndefined()
    expect(safeWebUrl(undefined)).toBeUndefined()
  })
})
