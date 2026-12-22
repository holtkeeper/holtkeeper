import { describe, expect, test } from 'bun:test'

import { gitlab } from './gitlab.ts'

describe('GitLab cross-repository search', () => {
  test('searches merge requests across accessible projects and extracts repo paths', async () => {
    const requests: URL[] = []
    const forge = gitlab({
      url: 'https://git.example.com/gitlab',
      token: 'secret',
      fetch: async (input) => {
        const url = new URL(input)
        requests.push(url)
        return Response.json([
          {
            iid: 42,
            title: 'feat: [ABC-123] Round checkout total',
            description: 'Details',
            source_branch: 'feat/abc-123',
            target_branch: 'main',
            state: 'merged',
            created_at: '2026-12-20T10:00:00.000Z',
            updated_at: '2026-12-21T10:00:00.000Z',
            merged_at: '2026-12-21T10:00:00.000Z',
            sha: 'aaa111',
            merge_commit_sha: 'bbb222',
            web_url: 'https://git.example.com/gitlab/acme/checkout-web/-/merge_requests/42',
            references: { full: 'acme/checkout-web!42' },
          },
          {
            iid: 9,
            title: 'ABC-123 API contract',
            source_branch: 'abc-123',
            target_branch: 'main',
            state: 'opened',
            created_at: '2026-12-20T11:00:00.000Z',
            updated_at: '2026-12-21T11:00:00.000Z',
            sha: 'ccc333',
            web_url: 'https://git.example.com/gitlab/acme/orders-api/-/merge_requests/9',
          },
        ])
      },
    }).create()

    const found = await forge.searchMergeRequests!({ search: 'ABC-123', limit: 20 })
    expect(found.map((mr) => [mr.repo, mr.id, mr.state])).toEqual([
      ['acme/checkout-web', 42, 'merged'],
      ['acme/orders-api', 9, 'open'],
    ])
    expect(requests[0]?.pathname).toBe('/gitlab/api/v4/merge_requests')
    expect(requests[0]?.searchParams.get('scope')).toBe('all')
    expect(requests[0]?.searchParams.get('search')).toBe('ABC-123')
  })

  test('searches commits globally and falls back to empty when global commit search is disabled', async () => {
    const okForge = gitlab({
      url: 'https://git.example.com',
      token: 'secret',
      fetch: async () =>
        Response.json([
          {
            id: 'deadbeef1234',
            parent_ids: ['11111111'],
            author_name: 'Alex',
            author_email: 'alex@example.com',
            authored_date: '2026-12-22T09:00:00.000Z',
            title: 'fix(ABC-123): hotfix rounding',
            message: 'fix(ABC-123): hotfix rounding',
            web_url: 'https://git.example.com/acme/untracked-tool/-/commit/deadbeef1234',
          },
        ]),
    }).create()
    const commits = await okForge.searchCommits!({ search: 'ABC-123' })
    expect(commits).toHaveLength(1)
    expect(commits[0]?.repo).toBe('acme/untracked-tool')
    expect(commits[0]?.sha).toBe('deadbeef1234')

    const disabledForge = gitlab({
      url: 'https://git.example.com',
      token: 'secret',
      fetch: async () =>
        Response.json({ message: '400 Bad Request - Scope not supported' }, { status: 400 }),
    }).create()
    expect(await disabledForge.searchCommits!({ search: 'ABC-123' })).toEqual([])
  })
})
