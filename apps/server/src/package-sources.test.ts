import { expect, test } from 'bun:test'

import { packageSources } from './package-sources.ts'

const npm = 'https://forge.test/api/v4/projects/12/packages/npm'

test('reads npm projects from lockfiles of every package manager', () => {
  const { npm: found, unresolved } = packageSources(
    [
      {
        name: 'package-lock.json',
        text: `"resolved": "${npm}/@acme/widget/-/@acme/widget-1.0.0.tgz", "resolved": "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz"`,
      },
      {
        name: 'yarn.lock',
        text: `resolved "https://forge.test/api/v4/projects/13/packages/npm/%40acme%2fgadget/-/gadget-1.0.0.tgz#abc"`,
      },
      {
        name: 'pnpm-lock.yaml',
        text: `tarball: https://forge.test/api/v4/packages/npm/@acme/lost/-/@acme/lost-1.0.0.tgz`,
      },
    ],
    'https://forge.test/',
  )
  expect([...found].map(([id, names]) => [id, [...names]])).toEqual([
    ['12', ['@acme/widget']],
    ['13', ['@acme/gadget']],
  ])
  expect([...unresolved]).toEqual(['@acme/lost'])
})

test('reads Go modules below the forge host without version suffixes', () => {
  const { go } = packageSources(
    [
      {
        name: 'api/go.mod',
        text: 'module forge.test/acme/app\n\nrequire (\n\tforge.test/acme/libs/shape/v2 v2.1.0\n\tforge.test/acme/tool.git v0.1.0 // indirect\n\tgithub.com/foo/bar v1.0.0\n)\nrequire forge.test/acme/one v1.0.0\n',
      },
    ],
    'https://forge.test',
  )
  expect([...go]).toEqual(['acme/libs/shape', 'acme/tool', 'acme/one'])
})
