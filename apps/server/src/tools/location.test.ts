import { describe, expect, test } from 'bun:test'

import { ToolError } from '@holtkeeper/agent-tools'
import type { LibraryVersionRecord } from '@holtkeeper/store'

import {
  type PackageSpecifier,
  libraryVersion,
  renderLocation,
  specifierSubject,
  splitSpecifier,
  unknown,
} from './location.ts'

describe('splitSpecifier', () => {
  const cases: [string, Parameters<typeof splitSpecifier>[1], PackageSpecifier][] = [
    ['@acme/widget-kit', {}, { name: '@acme/widget-kit', ecosystem: 'npm', rest: '' }],
    ['some-lib', {}, { name: 'some-lib', ecosystem: 'npm', rest: '' }],
    ['@acme/widget-kit/button', {}, { name: '@acme/widget-kit', ecosystem: 'npm', rest: 'button' }],
    ['some-lib/fp', {}, { name: 'some-lib', ecosystem: 'npm', rest: 'fp' }],
    ['chart.kit/auto', {}, { name: 'chart.kit/auto', ecosystem: 'Go', rest: '' }],
    ['shape.js/auto', {}, { name: 'shape.js', ecosystem: 'npm', rest: 'auto' }],
    [
      '@acme/widget-kit/button@2.0.0',
      {},
      { name: '@acme/widget-kit', ecosystem: 'npm', rest: 'button', version: '2.0.0' },
    ],
    ['some-lib@3.2.1', {}, { name: 'some-lib', ecosystem: 'npm', rest: '', version: '3.2.1' }],
    [
      'some-lib',
      { version: '3.2.1' },
      { name: 'some-lib', ecosystem: 'npm', rest: '', version: '3.2.1' },
    ],
    [
      'some-lib@3.2.1',
      { version: '3.2.1' },
      { name: 'some-lib', ecosystem: 'npm', rest: '', version: '3.2.1' },
    ],
    ['example.com/kit/log', {}, { name: 'example.com/kit/log', ecosystem: 'Go', rest: '' }],
    [
      'example.com/shapes/v2@v2.3.1/geom',
      {},
      { name: 'example.com/shapes/v2/geom', ecosystem: 'Go', rest: '', version: 'v2.3.1' },
    ],
    [
      'example.com/kit@v1.4.0',
      {},
      { name: 'example.com/kit', ecosystem: 'Go', rest: '', version: 'v1.4.0' },
    ],
    ['acme/kit', { ecosystem: 'Go' }, { name: 'acme/kit', ecosystem: 'Go', rest: '' }],
    [
      'node_modules/some-lib/dist/esm/parse.js',
      {},
      { name: 'some-lib', ecosystem: 'npm', rest: 'dist/esm/parse.js' },
    ],
    [
      'apps/shop/node_modules/@acme/widget-kit/src/button/index.ts',
      {},
      { name: '@acme/widget-kit', ecosystem: 'npm', rest: 'src/button/index.ts' },
    ],
    [
      '/home/dev/go/pkg/mod/example.com/!shape!org/kit@v1.4.0/log/log.go',
      {},
      {
        name: 'example.com/ShapeOrg/kit/log',
        ecosystem: 'Go',
        rest: 'log.go',
        version: 'v1.4.0',
      },
    ],
    [
      '/home/dev/go/pkg/mod/example.com/kit@v1.4.0/log',
      {},
      { name: 'example.com/kit/log', ecosystem: 'Go', rest: '', version: 'v1.4.0' },
    ],
    [
      'vendor/example.com/kit/log/log.go',
      {},
      { name: 'example.com/kit/log', ecosystem: 'Go', rest: 'log.go' },
    ],
    [
      '/home/dev/go/pkg/mod/example.com/!some!org/lib@v1.2.0/sub/LICENSE',
      {},
      { name: 'example.com/SomeOrg/lib/sub', ecosystem: 'Go', rest: 'LICENSE', version: 'v1.2.0' },
    ],
    [
      'corp/kit@v1.2.0/log',
      { ecosystem: 'Go' },
      { name: 'corp/kit/log', ecosystem: 'Go', rest: '', version: 'v1.2.0' },
    ],
    [
      'example.com/kit@v1.0.0',
      { ecosystem: 'npm' },
      { name: 'example.com', ecosystem: 'npm', rest: 'kit', version: 'v1.0.0' },
    ],
    [
      '/home/dev/app/node_modules/some-lib/dist/a.js:10:5',
      {},
      { name: 'some-lib', ecosystem: 'npm', rest: 'dist/a.js' },
    ],
    ['some-lib/dist/a.js?v=3#top', {}, { name: 'some-lib', ecosystem: 'npm', rest: 'dist/a.js' }],
  ]
  for (const [input, options, expected] of cases)
    test(`${input} ${JSON.stringify(options)}`, () => {
      expect(splitSpecifier(input, options)).toEqual(expected)
    })

  const refused: [string, Parameters<typeof splitSpecifier>[1], string][] = [
    ['node_modules/.bin/tsc', {}, 'names no package'],
    ['node_modules/@acme/*/index.ts', {}, 'names no package'],
    ['@acme', {}, 'is a scope'],
    ['@acme/', {}, 'is a scope'],
    ['some-lib/../secret', {}, '..'],
    ['/etc/some-lib', {}, 'absolute path'],
    ['some-lib@2.0.0', { version: '3.0.0' }, 'names version 2.0.0 but `version` is 3.0.0'],
    ['some-lib@', {}, 'write the version last'],
    ['./some-lib', {}, 'relative path'],
    ['.', {}, 'relative path'],
    ['https://example.com/some-lib', {}, 'is a URL'],
    ['node_modules/some-lib/a.js', { ecosystem: 'Go' }, 'drop `ecosystem`'],
    ['some-lib/a b.js', {}, 'holds characters'],
    ['some-lib/<x>', {}, 'holds characters'],
  ]
  for (const [input, options, message] of refused)
    test(`refuses ${input}`, () => {
      expect(() => splitSpecifier(input, options)).toThrow(ToolError)
      expect(() => splitSpecifier(input, options)).toThrow(message)
    })

  test('the subject is the package name, or the input when it names none', () => {
    expect(specifierSubject('@acme/widget-kit/button@2.0.0')).toBe('@acme/widget-kit')
    expect(specifierSubject('node_modules/.bin/tsc')).toBe('node_modules/.bin/tsc')
  })
})

const version = (
  value: string,
  extra: Partial<LibraryVersionRecord> = {},
): LibraryVersionRecord => ({
  ecosystem: 'npm',
  name: 'some-lib',
  version: value,
  roles: [],
  usedBy: [],
  sources: {},
  updatedAt: '2026-10-01T00:00:00.000Z',
  ...extra,
})

describe('libraryVersion', () => {
  const records = [
    version('3.4.0', { roles: ['latest'] }),
    version('3.2.1', { usedBy: ['work:acme/app'] }),
    version('3.0.0'),
  ]

  test('requested, then the consumer’s, then latest, then the newest', () => {
    expect(libraryVersion(records, { requested: 'v3.0.0' })).toMatchObject({
      record: { version: '3.0.0' },
      source: 'requested',
    })
    expect(libraryVersion(records, { consumer: 'work:acme/app' })).toMatchObject({
      record: { version: '3.2.1' },
      source: 'used',
    })
    expect(
      libraryVersion(records, { requested: 'latest', consumer: 'work:acme/app' }),
    ).toMatchObject({ record: { version: '3.4.0' }, source: 'latest' })
    expect(libraryVersion(records.slice(1), {})).toMatchObject({
      record: { version: '3.2.1' },
      source: 'newest',
    })
  })

  test('nothing for an unindexed requested version or no versions', () => {
    expect(libraryVersion(records, { requested: '9.9.9' })).toBeUndefined()
    expect(libraryVersion([], {})).toBeUndefined()
  })
})

describe('renderLocation', () => {
  test('prints fields in label order with bare URLs and unknowns, then notes', () => {
    expect(
      renderLocation({
        name: 'some-lib',
        version: '3.2.1',
        owner: 'third-party',
        ecosystem: 'npm',
        fields: [
          { label: 'Docs', items: [{ url: 'https://some-lib.example.dev/' }, { text: 'indexed' }] },
          { label: 'Ref', items: [unknown('no tag or commit of this version was found')] },
          { label: 'Version', items: [{ text: '3.2.1, latest' }] },
          { label: 'Symbol', items: [] },
          {
            label: 'Repository',
            items: [{ url: 'https://example.com/some-lib', after: 'as the registry states it' }],
          },
        ],
        notes: ['A note.'],
      }),
    ).toBe(
      [
        '# some-lib 3.2.1 (third-party, npm)',
        'Version: 3.2.1, latest',
        'Repository: <https://example.com/some-lib> as the registry states it',
        'Ref: unknown (no tag or commit of this version was found)',
        'Docs: <https://some-lib.example.dev/> · indexed',
        'A note.',
      ].join('\n'),
    )
  })
})
