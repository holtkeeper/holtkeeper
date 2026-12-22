import { describe, expect, test } from 'bun:test'

import { gitlab } from './gitlab.ts'

interface Recorded {
  method: string
  path: string
  body?: unknown
}

function makeForge(handler: (req: Recorded) => Response) {
  const calls: Recorded[] = []
  const forge = gitlab({
    url: 'https://git.example.com',
    token: 'tok-secret',
    fetch: async (input, init) => {
      const url = new URL(input)
      const rec: Recorded = {
        method: init?.method ?? 'GET',
        path: url.pathname + url.search,
        ...(typeof init?.body === 'string' && { body: JSON.parse(init.body) as unknown }),
      }
      calls.push(rec)
      return handler(rec)
    },
  }).create()
  return { forge, calls }
}

describe('GitLab release and deploy operations', () => {
  test('createMergeRequest defaults squash to false and returns headSha', async () => {
    const { forge, calls } = makeForge(() =>
      Response.json({
        iid: 14,
        title: 'Release storefront',
        description: 'ABC-12',
        source_branch: 'dev',
        target_branch: 'release',
        state: 'opened',
        draft: false,
        labels: ['release'],
        author: { username: 'bot' },
        web_url: 'https://git.example.com/acme/storefront-web/-/merge_requests/14',
        sha: 'abc123',
      }),
    )
    const mr = await forge.createMergeRequest!('acme/storefront-web', {
      sourceBranch: 'dev',
      targetBranch: 'release',
      title: 'Release storefront',
      description: 'ABC-12',
      labels: ['release'],
    })
    expect(mr.id).toBe(14)
    expect(mr.headSha).toBe('abc123')
    expect(calls[0]?.body).toEqual({
      source_branch: 'dev',
      target_branch: 'release',
      title: 'Release storefront',
      description: 'ABC-12',
      squash: false,
      remove_source_branch: false,
      labels: 'release',
    })
  })

  test('setMergeRequestAutoMerge reports armed, pending-pipeline, and blocked states', async () => {
    const armed = makeForge(() =>
      Response.json({ state: 'opened', merge_when_pipeline_succeeds: true }),
    )
    expect(
      await armed.forge.setMergeRequestAutoMerge!('acme/storefront-web', 14, {
        sha: 'abc123',
        squash: false,
      }),
    ).toEqual({ state: 'auto-merge-armed' })
    expect(armed.calls[0]?.body).toEqual({
      merge_when_pipeline_succeeds: true,
      squash: false,
      sha: 'abc123',
    })

    const pending = makeForge((req) => {
      if (req.method === 'PUT')
        return Response.json({ message: 'Pipeline still running' }, { status: 406 })
      return Response.json({
        state: 'opened',
        detailed_merge_status: 'ci_must_pass',
        head_pipeline: { status: 'running' },
      })
    })
    expect(await pending.forge.setMergeRequestAutoMerge!('acme/storefront-web', 14)).toEqual({
      state: 'pending-pipeline',
      reason: 'ci_must_pass',
    })

    const blocked = makeForge((req) => {
      if (req.method === 'PUT')
        return Response.json({ message: 'Merge conflicts' }, { status: 422 })
      return Response.json({
        state: 'opened',
        detailed_merge_status: 'conflict',
        head_pipeline: { status: 'success' },
      })
    })
    expect(await blocked.forge.setMergeRequestAutoMerge!('acme/storefront-web', 14)).toEqual({
      state: 'blocked',
      reason: 'merge conflicts must be resolved',
      blockers: ['merge conflicts must be resolved'],
    })

    const armedNeedsApproval = makeForge((req) => {
      if (req.method === 'PUT') {
        return Response.json({ state: 'opened', merge_when_pipeline_succeeds: true })
      }
      if (req.path.endsWith('/approvals')) {
        return Response.json({ approvals_required: 1, approvals_left: 1, approved: false })
      }
      return Response.json({
        state: 'opened',
        detailed_merge_status: 'not_approved',
        blocking_discussions_resolved: true,
      })
    })
    expect(
      await armedNeedsApproval.forge.setMergeRequestAutoMerge!('acme/storefront-web', 14),
    ).toEqual({
      state: 'auto-merge-armed',
      blockers: ['needs 1 approval from a developer'],
    })

    const blockedApprovalAndThreads = makeForge((req) => {
      if (req.method === 'PUT') {
        return Response.json({ message: 'Branch cannot be merged' }, { status: 405 })
      }
      if (req.path.endsWith('/approvals')) {
        return Response.json({ approvals_required: 2, approvals_left: 2, approved: false })
      }
      return Response.json({
        state: 'opened',
        detailed_merge_status: 'not_approved',
        blocking_discussions_resolved: false,
      })
    })
    expect(
      await blockedApprovalAndThreads.forge.setMergeRequestAutoMerge!('acme/storefront-web', 14),
    ).toEqual({
      state: 'blocked',
      reason: 'needs 2 approvals from a developer; unresolved discussions must be resolved',
      blockers: ['needs 2 approvals from a developer', 'unresolved discussions must be resolved'],
    })
  })

  test('createTag creates tag and optional release, playJob/retryJob and redacted log tail', async () => {
    const { forge, calls } = makeForge((req) => {
      if (req.path.endsWith('/repository/tags')) {
        return Response.json({
          name: 'v2.8.0',
          commit: { id: 'def456', committed_date: '2026-12-22T10:00:00.000Z' },
          created_at: '2026-12-22T10:00:00.000Z',
        })
      }
      if (req.path.endsWith('/releases')) return Response.json({})
      if (req.path.endsWith('/play') || req.path.endsWith('/retry')) {
        return Response.json({
          id: 99,
          name: 'deploy_prod',
          stage: 'deploy',
          status: 'pending',
          web_url: 'https://git.example.com/acme/storefront-web/-/jobs/99',
          pipeline: { id: 500 },
        })
      }
      if (req.path.endsWith('/trace')) {
        return new Response(
          '\u001b[31mError: Bearer super-secret-token-value\u001b[0m\nCF purge failed: token=cfsecret12345',
        )
      }
      return Response.json({}, { status: 404 })
    })

    const tag = await forge.createTag!('acme/storefront-web', {
      tag: 'v2.8.0',
      ref: 'release',
      releaseDescription: 'Highlights',
    })
    expect(tag.name).toBe('v2.8.0')
    expect(calls.some((c) => c.path.endsWith('/releases'))).toBe(true)

    const played = await forge.playJob!('acme/storefront-web', 99)
    expect(played.pipelineId).toBe(500)
    const retried = await forge.retryJob!('acme/storefront-web', 99)
    expect(retried.status).toBe('pending')

    const tail = await forge.getJobLogTail!('acme/storefront-web', 99, 200)
    expect(tail).not.toContain('\u001b[31m')
    expect(tail).not.toContain('super-secret-token-value')
    expect(tail).not.toContain('cfsecret12345')
    expect(tail).toContain('[redacted]')
  })
})
