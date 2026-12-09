import { expect, test } from 'bun:test'

import { MAX_PACKAGE_ENTRIES } from './entries.ts'
import { toDistPath } from './imports.ts'
import { measurePackage } from './measure.ts'

const encode = (text: string) => new TextEncoder().encode(text)

const files = (entries: Record<string, string>) =>
  new Map(Object.entries(entries).map(([path, text]) => [path, encode(text)]))

test('measures shipped code, the main entry closure and the archive weight', async () => {
  const size = await measurePackage(
    files({
      'package.json': JSON.stringify({
        name: '@acme/ui',
        version: '2.1.0',
        exports: { '.': './dist/index.js', './extra': './dist/extra.js' },
        dependencies: { clsx: '^2.0.0' },
        peerDependencies: { react: '^19.0.0' },
      }),
      'dist/index.js': "import { button } from './button.js'\nexport const ui = () => button()\n",
      'dist/button.js': `export const button = () => ${JSON.stringify('x'.repeat(2000))}\n`,
      'dist/extra.js': `export const extra = ${JSON.stringify('y'.repeat(4000))}\n`,
      'dist/index.d.ts': 'export declare const ui: () => string\n',
      'dist/index.js.map': '{}',
      'README.md': '# ui\n',
    }),
  )
  expect(size).toMatchObject({ entrypoints: 2, files: 7, dependencies: 1 })
  expect(size.main).toBeGreaterThan(0)
  expect(size.gzip).toBeGreaterThan(size.main ?? 0)
  expect(size.unpacked).toBeGreaterThan(6000)
  expect(size.entrypointsFound).toBeUndefined()
})

test('packages without declared entries count the modules nothing else imports', async () => {
  const size = await measurePackage(
    files({
      'package.json': JSON.stringify({ name: 'hooks', version: '0.4.3' }),
      'useTabKey.js':
        "import { KEY } from './registry/constants.js'\nexport const useTabKey = () => KEY\n",
      'registry/constants.js': "export const KEY = 'tab'\n",
      'registry/index.js': "export * from './constants.js'\n",
    }),
  )
  expect(size.entrypoints).toBe(2)
  expect(size.main).toBeUndefined()
})

test('more entrypoints than the cap are counted', async () => {
  const icons = Object.fromEntries(
    Array.from({ length: MAX_PACKAGE_ENTRIES + 20 }, (_, index) => [
      `icons/i${index}.js`,
      `export const i${index} = ${index}\n`,
    ]),
  )
  const size = await measurePackage(
    files({ 'package.json': JSON.stringify({ exports: { './*': './icons/*.js' } }), ...icons }),
  )
  expect(size.entrypoints).toBe(MAX_PACKAGE_ENTRIES)
  expect(size.entrypointsFound).toBe(MAX_PACKAGE_ENTRIES + 20)
})

test('a broken manifest throws', async () => {
  expect(measurePackage(files({ 'package.json': '{ nope' }))).rejects.toThrow()
})

test('root-relative imports resolve with a base or against the importing folder', () => {
  const known = new Set(['assets/x.js', 'frontend/scripts/game.js'])
  expect(toDistPath('/app/assets/x.js', '', known)).toBe('assets/x.js')
  expect(toDistPath('/scripts/game.js?v=1', 'frontend', known)).toBe('frontend/scripts/game.js')
  expect(toDistPath('/scripts/missing.js', 'frontend', known)).toBeUndefined()
  expect(toDistPath('https://cdn.example/x.js', '', known)).toBeUndefined()
})
