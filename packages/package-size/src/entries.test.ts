import { expect, test } from 'bun:test'

import { packageEntries } from './entries.ts'

test('package entries follow browser conditions, skip types and expand patterns', () => {
  const archive = new Set([
    'dist/index.mjs',
    'dist/index.cjs',
    'dist/index.d.ts',
    'dist/icons/a.js',
    'dist/icons/b.js',
    'dist/utils.js',
  ])
  const entries = packageEntries(
    {
      exports: {
        '.': {
          types: './dist/index.d.ts',
          import: './dist/index.mjs',
          require: './dist/index.cjs',
        },
        './utils': './dist/utils',
        './icons/*': { default: './dist/icons/*.js' },
        './package.json': './package.json',
        './missing': './dist/missing.js',
      },
    },
    archive,
  )
  expect(entries).toEqual([
    { name: '.', initial: ['dist/index.mjs'] },
    { name: './utils', initial: ['dist/utils.js'] },
    { name: './icons/a', initial: ['dist/icons/a.js'] },
    { name: './icons/b', initial: ['dist/icons/b.js'] },
  ])
  expect(
    packageEntries({ main: 'lib/main.js', module: 'lib/esm.js' }, new Set(['lib/esm.js'])),
  ).toEqual([{ name: '.', initial: ['lib/esm.js'] }])
})

test('explicit subpaths come before pattern expansions under the cap', () => {
  const icons = Array.from({ length: 150 }, (_, index) => `dist/icons/i${index}.js`)
  const entries = packageEntries(
    { exports: { './icons/*': './dist/icons/*.js', '.': './dist/index.js' } },
    new Set(['dist/index.js', ...icons]),
  )
  expect(entries).toHaveLength(100)
  expect(entries[0]?.name).toBe('.')
})
