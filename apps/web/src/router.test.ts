import { describe, expect, test } from 'bun:test'

import { router } from './router.tsx'

const concrete = (path: string) =>
  path.replace(/\/\$$/, '/gitlab/acme/widget-kit').replace(/\$[A-Za-z_]+/g, 'x')

const matched = (path: string) => router.matchRoutes(path, {}).at(-1)?.fullPath

describe('router', () => {
  test('every page path opens its own route, never a sibling splat', () => {
    const paths = Object.values(router.routesByPath)
      .filter((route) => route.fullPath !== '/' && !route.children)
      .map((route) => route.fullPath)
    expect(paths.length).toBeGreaterThan(20)
    for (const path of paths) expect([path, concrete(path)].map(matched)).toEqual([path, path])
  })

  test('the repositories list and hub resolve apart', () => {
    expect(matched('/repos')).toBe('/repos/')
    expect(matched('/repos/gitlab/acme/widget-kit')).toBe('/repos/$')
  })
})

test('the sign-in progress page sits outside the signed-in app', () => {
  const matches = router.matchRoutes('/signing-in', { next: '/repos' })
  expect(matches.at(-1)?.fullPath).toBe('/signing-in')
  expect(matches.some((match) => match.routeId === '/app')).toBe(false)
})

test('the retired Knowledge pages are gone', () => {
  for (const old of ['/knowledge/rules', '/knowledge/learnings']) expect(matched(old)).not.toBe(old)
})

test('the retired teams page redirects to the repositories', () => {
  expect(matched('/repos/teams')).toBe('/repos/teams')
})
