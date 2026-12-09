import { describe, expect, test } from 'bun:test'

import {
  boardRow,
  collectFacts,
  planRelease,
  readDeployState,
  releaseSettings,
  releaseStage,
} from '../src/index.ts'
import { FakeForge } from '../src/testing.ts'

const now = new Date('2026-11-01T09:00:00Z')
const repo = { forge: 'work', path: 'g/app' }

function deferredFlow() {
  const fake = new FakeForge()
  fake.commitTo('main', 'feat: [ABC-1] first widget')
  fake.tag('v1.0.0')
  fake.commitTo('development', 'feat: [ABC-2] gadgets panel', 'fix: [ABC-3] crash on load')
  return fake
}

const settings = releaseSettings({
  enabled: true,
  deploy: {
    environments: [
      { name: 'preprod', job: 'deploy:preprod' },
      { name: 'prod', job: 'deploy:prod' },
    ],
  },
})

const facts = (fake: FakeForge) => collectFacts({ forge: fake.forge, repo, settings })

const openCandidate = (fake: FakeForge) =>
  fake.requests.push({
    id: 1,
    title: 'Release candidate',
    description: '',
    sourceBranch: 'development',
    targetBranch: 'main',
    state: 'open',
    draft: false,
    labels: [],
    author: 'dev',
    webUrl: 'https://forge/mr/1',
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  })

describe('merge request flow', () => {
  test('follows a release from candidate to deployed', async () => {
    const fake = deferredFlow()

    let current = await facts(fake)
    expect(releaseStage(settings, current)).toBe('candidate')
    expect(boardRow(settings, current, now)).toMatchObject({
      stage: 'candidate',
      latest: { tag: 'v1.0.0' },
      next: '1.1.0',
      ahead: 2,
      tickets: ['ABC-2', 'ABC-3'],
      tasks: 2,
      leftOut: 0,
      environments: [
        { name: 'preprod', status: 'no-pipeline' },
        { name: 'prod', status: 'no-pipeline' },
      ],
    })
    expect(boardRow(settings, current, now).reasons.length).toBeGreaterThan(0)

    openCandidate(fake)
    fake.commitTo('development', 'perf: faster table')
    current = await facts(fake)
    expect(releaseStage(settings, current)).toBe('proposed')

    fake.merge('development', 'main')
    current = await facts(fake)
    expect(releaseStage(settings, current)).toBe('awaiting-version')
    expect(current.merged?.id).toBe(1)

    const next = planRelease({ step: 'version', facts: current, settings, now })
    expect(next.suggested.version).toBe('1.1.0')
    expect(next.tag).toBe('v1.1.0')
    expect(next.changelog).toContain('### Features')
    expect(next.entries.filter((entry) => entry.included).map((entry) => entry.text)).toEqual([
      'gadgets panel',
      'crash on load',
      'faster table',
    ])

    fake.tag('v1.1.0')
    expect(releaseStage(settings, await facts(fake))).toBe('released')

    fake.addPipeline('v1.1.0', 'manual', [
      { name: 'build', status: 'success' },
      { name: 'deploy:preprod', status: 'success' },
      { name: 'deploy:prod', status: 'manual' },
    ])
    const deploy = await readDeployState(fake.forge, repo, settings, 'v1.1.0')
    expect(deploy.environments.map((env) => [env.name, env.status])).toEqual([
      ['preprod', 'success'],
      ['prod', 'ready'],
    ])
  })
})

describe('trunk flow', () => {
  test('suggests the first version straight from the target branch', async () => {
    const fake = new FakeForge()
    fake.commitTo('main', 'feat: one')
    const trunk = releaseSettings({ flow: { mode: 'trunk' } })
    const current = await collectFacts({ forge: fake.forge, repo, settings: trunk })
    expect(current.source).toBeUndefined()
    expect(releaseStage(trunk, current)).toBe('awaiting-version')
    const plan = planRelease({ step: 'version', facts: current, settings: trunk, now })
    expect(plan.version).toBe('0.1.0')
    expect(plan.summary.startsWith('1 feature, 1 other change.')).toBe(true)
  })

  test('has nothing waiting right after a version', async () => {
    const fake = new FakeForge()
    fake.tag('v1.0.0')
    const trunk = releaseSettings({ flow: { mode: 'trunk' } })
    const current = await collectFacts({ forge: fake.forge, repo, settings: trunk })
    expect(releaseStage(trunk, current)).toBe('released')
    expect(planRelease({ step: 'version', facts: current, settings: trunk, now }).entries).toEqual(
      [],
    )
  })
})
