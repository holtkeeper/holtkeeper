import { expect, test } from 'bun:test'

import type { Action, Principal, Scope } from '@holtkeeper/api'

import { visibleSettingsSections } from '../../lib/access.ts'
import { settingItems } from '../../lib/palette.ts'
import { settingsIndex } from '../../lib/settings-search.ts'
import {
  activeNav,
  docsLinkFor,
  groupByWorkspace,
  navKey,
  navLink,
  paletteNav,
  visibleNav,
} from './nav.ts'

const principal = {
  id: 'a',
  name: 'A',
  provider: 'users',
  grants: [
    { scope: { repos: ['w:x/**'] }, actions: ['audits:read' as const, 'users:read' as const] },
  ],
}

const withGrant = (scope: Scope, ...actions: (Action | '*')[]) => ({
  ...principal,
  grants: [{ scope, actions }],
})

const workspaceOf = (p: Principal, id: string, catalogReach: 'off' | 'snippets' = 'snippets') =>
  groupByWorkspace(visibleNav(p, catalogReach)).find((g) => g.workspace.id === id)

test('the rail holds the workspaces in order, with Settings at the bottom', () => {
  const everything = withGrant({ all: true }, '*')
  const groups = groupByWorkspace(visibleNav(everything, 'snippets'))
  expect(groups.map((g) => [g.workspace.label, g.workspace.bottom === true])).toEqual([
    ['Home', false],
    ['Repos', false],
    ['Reviews', false],
    ['Security', false],
    ['Libraries', false],
    ['Releases', false],
    ['Jira', false],
    ['Slack', false],
    ['Ops', false],
    ['Settings', true],
  ])
  expect(groups.map((g) => [g.workspace.id, g.items.map(navKey)])).toEqual([
    ['home', ['/']],
    ['repos', ['/repos']],
    ['reviews', ['/reviews', '/reviews/stats']],
    ['security', ['/security', '/security/licenses', '/security/secret-reports']],
    ['libraries', ['/libraries', '/libraries/stack', '/libraries/public-api']],
    ['releases', ['/releases', '/releases/compare', '/releases/qa']],
    ['jira', ['/jira', '/jira/activity', '/jira/knowledge']],
    ['slack', ['/slack', '/slack/memory', '/slack/activity']],
    ['ops', ['/ops/spend', '/ops/runs']],
    [
      'settings',
      [
        '/settings/people',
        '/settings/ai',
        '/settings/integrations',
        '/settings/analyzers',
        '/settings/policies',
        '/settings/system',
        '/settings/audit',
      ],
    ],
  ])
})

test('hides entries the principal cannot use', () => {
  expect(visibleNav(principal, 'snippets').map((i) => i.label)).toEqual([
    'Overview',
    'Vulnerabilities',
    'People & access',
  ])
  expect(
    groupByWorkspace(visibleNav(principal, 'snippets')).map((g) => [
      g.workspace.id,
      g.items.map((i) => i.label),
    ]),
  ).toEqual([
    ['home', ['Overview']],
    ['security', ['Vulnerabilities']],
    ['settings', ['People & access']],
  ])
  const analyst = withGrant({ all: true }, 'analyses:read')
  expect(visibleNav(analyst, 'snippets').map((i) => i.label)).toEqual([
    'Overview',
    'Live',
    'Statistics',
    'Licenses',
    'Libraries',
    'Stack',
    'Public API',
    'Runs',
  ])
})

test('entries the server checks globally need a grant over everything', () => {
  const scoped = withGrant({ repos: ['w:games/**'] }, 'settings:read')
  const labels = visibleNav(scoped, 'snippets').map((i) => i.label)
  expect(labels).toEqual(expect.arrayContaining(['AI', 'Integrations']))
  expect(labels).not.toContain('System')
  const admin = withGrant({ all: true }, 'settings:read')
  expect(workspaceOf(admin, 'ops')).toBeUndefined()
  expect(visibleNav(admin, 'snippets').map((i) => i.label)).toContain('System')
})

test('Jira and Slack admin subpages require global settings:read', () => {
  const member = withGrant({ repos: ['w:games/**'] }, 'releases:read', 'settings:read')
  expect(workspaceOf(member, 'jira')?.items.map(navKey)).toEqual(['/jira'])
  expect(workspaceOf(member, 'slack')?.items.map(navKey)).toEqual(['/slack'])

  const reader = withGrant({ all: true }, 'releases:read')
  expect(workspaceOf(reader, 'jira')?.items.map(navKey)).toEqual(['/jira'])
  expect(workspaceOf(reader, 'slack')?.items.map(navKey)).toEqual(['/slack'])

  const admin = withGrant({ all: true }, 'releases:read', 'settings:read')
  expect(workspaceOf(admin, 'jira')?.items.map(navKey)).toEqual([
    '/jira',
    '/jira/activity',
    '/jira/knowledge',
  ])
  expect(workspaceOf(admin, 'slack')?.items.map(navKey)).toEqual([
    '/slack',
    '/slack/memory',
    '/slack/activity',
  ])
})

const sections = (p: Principal) => workspaceOf(p, 'settings', 'off')?.items.map((i) => i.section)

test('Settings sections follow what the server lets the principal read', () => {
  expect(sections(principal)).toEqual(['people'])
  expect(sections(withGrant({ repos: ['w:shapes/**'] }, 'ai:admin'))).toBeUndefined()
  expect(sections(withGrant({ repos: ['w:x/*'] }, 'credentials:read'))).toEqual([
    'ai',
    'integrations',
  ])
  expect(sections(withGrant({ all: true }, 'settings:read'))).toEqual([
    'people',
    'ai',
    'integrations',
    'analyzers',
    'policies',
    'system',
  ])
  expect(sections(withGrant({ all: true }, 'audit:read'))).toEqual(['audit'])
})

test('Analyzers and Policies open for settings:read on any scope, each with its own icon', () => {
  const scoped = workspaceOf(
    withGrant({ repos: ['w:shapes/**'] }, 'settings:read'),
    'settings',
    'off',
  )
  const entries = scoped?.items.filter(
    (item) => item.section === 'analyzers' || item.section === 'policies',
  )
  expect(entries?.map((item) => [navKey(item), item.label])).toEqual([
    ['/settings/analyzers', 'Analyzers'],
    ['/settings/policies', 'Policies'],
  ])
  const items = scoped?.items ?? []
  expect(new Set(items.map((item) => item.icon)).size).toBe(items.length)
  expect(activeNav('/settings/policies')?.label).toBe('Policies')
})

test('AI spend sits under Ops for ai:read or ai:admin; review statistics under Reviews', () => {
  for (const action of ['ai:read', 'ai:admin'] as const)
    expect(
      workspaceOf(withGrant({ repos: ['w:shapes/**'] }, action), 'ops')?.items.map(navKey),
    ).toEqual(['/ops/spend'])
  const settingsReader = visibleNav(withGrant({ all: true }, 'settings:read'), 'off').map(navKey)
  expect(settingsReader).not.toContain('/ops/spend')
  expect(activeNav('/reviews/stats')?.label).toBe('Statistics')
  expect(activeNav('/reviews/stats')?.workspace).toBe('reviews')
})

test('repository readers see Repos and Settings with only the Audit log', () => {
  const reader = withGrant({ repos: ['w:shop/**'] }, 'repos:read')
  expect(visibleNav(reader, 'off').map(navKey)).toEqual(['/', '/repos', '/settings/audit'])
  expect(workspaceOf(reader, 'settings', 'off')?.items.map((i) => i.label)).toEqual(['Audit log'])
})

test('catalog pages follow catalog reach and catalog:read', () => {
  const catalogPages = ['Libraries', 'Stack', 'Public API']
  const reader = withGrant({ repos: ['w:games/**'] }, 'repos:read')
  expect(visibleNav(reader, 'metadata').map((i) => i.label)).toEqual(
    expect.arrayContaining(catalogPages),
  )
  const closed = visibleNav(reader, 'off').map((i) => i.label)
  for (const label of catalogPages) expect(closed).not.toContain(label)
  expect(
    visibleNav(withGrant({ repos: ['w:games/**'] }, 'catalog:read'), 'off').map((i) => i.label),
  ).toEqual(expect.arrayContaining(catalogPages))
})

test('the active entry is the longest path prefix', () => {
  expect(activeNav('/')?.label).toBe('Overview')
  expect(activeNav('/inbox')).toBeUndefined()
  expect(activeNav('/repos/work/acme/widget-kit')?.label).toBe('Repositories')
  expect(activeNav('/chat')).toBeUndefined()
  expect(activeNav('/libraries/npm/@scope/widget')?.label).toBe('Libraries')
  expect(activeNav('/security/runs/r1')?.label).toBe('Vulnerabilities')
  expect(activeNav('/security/licenses')?.workspace).toBe('security')
  expect(activeNav('/reviews')?.label).toBe('Live')
  expect(activeNav('/releases')?.label).toBe('Overview')
  expect(activeNav('/releases')?.workspace).toBe('releases')
  expect(activeNav('/releases/compare')?.label).toBe('Compare')
  expect(activeNav('/releases/qa/ABC-1')?.label).toBe('QA')
  expect(activeNav('/jira')?.label).toBe('Boards')
  expect(activeNav('/jira/activity')?.label).toBe('Activity')
  expect(activeNav('/jira/knowledge')?.label).toBe('Knowledge')
  expect(activeNav('/slack')?.label).toBe('Channels')
  expect(activeNav('/slack/memory')?.label).toBe('Memory')
  expect(activeNav('/slack/activity')?.label).toBe('Activity')
  expect(activeNav('/knowledge/learnings')).toBeUndefined()
  expect(activeNav('/ops/runs/j1')?.label).toBe('Runs')
  expect(activeNav('/ops/spend')?.label).toBe('AI spend')
  expect(activeNav('/ops/history')).toBeUndefined()
  expect(activeNav('/ops/automation')).toBeUndefined()
  expect(activeNav('/supply')).toBeUndefined()
  expect(activeNav('/quality/branches')).toBeUndefined()
  expect(activeNav('/account/profile')).toBeUndefined()
  for (const old of ['/jobs', '/audits', '/dependencies', '/knowledge', '/ci', '/history'])
    expect(activeNav(old)).toBeUndefined()
})

test('Settings entries are told apart by their section in the path', () => {
  expect(activeNav('/settings/ai')?.label).toBe('AI')
  expect(activeNav('/settings/system')?.label).toBe('System')
  expect(activeNav('/settings/audit')?.label).toBe('Audit log')
  expect(activeNav('/settings')).toBeUndefined()
  expect(activeNav('/settings/access')).toBeUndefined()
  const visible = visibleNav(principal, 'snippets')
  expect(activeNav('/settings/people', undefined, visible)?.label).toBe('People & access')
  expect(activeNav('/settings/system', undefined, visible)).toBeUndefined()
})

test('links open the entry, with the section as a route parameter', () => {
  const everything = visibleNav(withGrant({ all: true }, '*'), 'snippets')
  expect(navLink(everything.find((i) => i.section === 'audit')!)).toEqual({
    to: '/settings/$section',
    params: { section: 'audit' },
  })
  expect(navLink(everything.find((i) => i.label === 'Runs')!)).toEqual({ to: '/ops/runs' })
})

test('an analysis record belongs to the page of its kind, else to Repositories', () => {
  expect(activeNav('/analyses/a1')).toBeUndefined()
  expect(activeNav('/analyses/a1', 'branches')?.to).toBe('/repos')
  expect(activeNav('/analyses/a1', 'depgraph')?.label).toBe('Libraries')
  expect(activeNav('/analyses/a1', 'stack')?.to).toBe('/libraries/stack')
  expect(activeNav('/analyses/a1', 'review')?.to).toBe('/reviews')
  expect(activeNav('/analyses/a1', 'widgets')?.label).toBe('Repositories')
})

test('the palette lists each Settings section once, from the settings index', () => {
  const everything = withGrant({ all: true }, '*')
  const pages = paletteNav(visibleNav(everything, 'snippets')).map((item) =>
    JSON.stringify(navLink(item)),
  )
  const settings = settingItems(settingsIndex([], visibleSettingsSections(everything))).map(
    (item) => JSON.stringify(item.link),
  )
  const links = [...pages, ...settings]
  expect(settings.length).toBeGreaterThan(0)
  expect(new Set(links).size).toBe(links.length)
})

test('docsLinkFor opens the guide page of the current workspace', () => {
  expect(docsLinkFor('reviews')).toBe('https://holtkeeper.github.io/guide/reviews/live/')
  expect(docsLinkFor('security')).toBe(
    'https://holtkeeper.github.io/guide/security/vulnerabilities/',
  )
  expect(docsLinkFor('quality')).toBe('https://holtkeeper.github.io/guide/')
  expect(docsLinkFor(undefined)).toBe('https://holtkeeper.github.io/guide/')
  expect(docsLinkFor('unknown')).toBe('https://holtkeeper.github.io/guide/')
})
