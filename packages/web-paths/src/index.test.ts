import { describe, expect, test } from 'bun:test'

import { webPaths, webUrl } from './index.ts'

describe('webPaths', () => {
  test('workspace pages without search parameters', () => {
    expect(webPaths.repos()).toBe('/repos')
    expect(webPaths.runs()).toBe('/ops/runs')
    expect(webPaths.reviews()).toBe('/reviews')
    expect(webPaths.reviewStats()).toBe('/reviews/stats')
    expect(webPaths.libraries()).toBe('/libraries')
    expect(webPaths.security()).toBe('/security')
    expect(webPaths.security({ repo: 'work:games/a' })).toBe('/security?repo=work%3Agames%2Fa')
    expect(webPaths.security({ urgent: 'only', finding: 'GHSA-1:some-lib' })).toBe(
      '/security?urgent=only&finding=GHSA-1%3Asome-lib',
    )
    expect(webPaths.security({ severity: 'critical' })).toBe('/security?severity=critical')
    expect(webPaths.repos({ setup: 'missing' })).toBe('/repos?setup=missing')
    expect(webPaths.reviews({ mr: 'work:games/a!7', scope: 'mine' })).toBe(
      '/reviews?mr=work%3Agames%2Fa%217&scope=mine',
    )
  })

  test('drops empty and undefined search parameters and encodes the rest', () => {
    expect(
      webPaths.runs({ status: 'failed', analyzer: 'widgets', signature: undefined, repo: '' }),
    ).toBe('/ops/runs?status=failed&analyzer=widgets')
    expect(webPaths.releases({ repo: 'gitlab:acme/widget-kit' })).toBe(
      '/releases?repo=gitlab%3Aacme%2Fwidget-kit',
    )
    expect(webPaths.releases()).toBe('/releases')
  })

  test('the rules tab opens a section or a line, review modes have their own tabs', () => {
    expect(webPaths.repo('work:acme/web', { tab: 'rules', section: 'suggestions' })).toBe(
      '/repos/work/acme/web?tab=rules&section=suggestions',
    )
    expect(webPaths.repo('work:acme/web', { tab: 'rules', line: '12' })).toBe(
      '/repos/work/acme/web?tab=rules&line=12',
    )
    expect(webPaths.repo('work:acme/web', { tab: 'automatic-review' })).toBe(
      '/repos/work/acme/web?tab=automatic-review',
    )
  })

  test('path parameters are encoded as single segments', () => {
    expect(webPaths.secretReports()).toBe('/security/secret-reports')
    expect(webPaths.secretReports('r 1')).toBe('/security/secret-reports?report=r+1')
  })

  test('the repository hub carries the repository in its path', () => {
    expect(webPaths.repo('gitlab:acme/widget-kit')).toBe('/repos/gitlab/acme/widget-kit')
    expect(
      webPaths.repo('gitlab:acme/sub/widget kit', {
        tab: 'security',
        section: 'licenses',
        file: 'img/a b.png',
        ref: '',
      }),
    ).toBe('/repos/gitlab/acme/sub/widget%20kit?tab=security&section=licenses&file=img%2Fa+b.png')
    expect(webPaths.repo('gitlab:acme/widget-kit', { tab: 'settings', section: 'updates' })).toBe(
      '/repos/gitlab/acme/widget-kit?tab=settings&section=updates',
    )
  })

  test('settings sections', () => {
    expect(webPaths.settings('integrations')).toBe('/settings/integrations')
    expect(webPaths.settings('audit')).toBe('/settings/audit')
    expect(webPaths.settings('policies')).toBe('/settings/policies')
    expect(webPaths.account('reviews')).toBe('/account/reviews')
  })
})

describe('webUrl', () => {
  test('joins the public URL and a path without doubling slashes', () => {
    expect(webUrl('https://hk.acme.dev/', webPaths.runs())).toBe('https://hk.acme.dev/ops/runs')
    expect(webUrl('https://hk.acme.dev//', '/')).toBe('https://hk.acme.dev/')
  })
})
