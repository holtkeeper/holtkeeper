import { expect, test } from 'bun:test'

import { encodeFloat32 } from './atlassian-index.ts'
import type { IndexedConfluencePageRecord, IndexedJiraIssueRecord, Store } from './types.ts'

const jiraIssue = (
  issueKey: string,
  projectKey: string,
  overrides: Partial<IndexedJiraIssueRecord> = {},
): IndexedJiraIssueRecord => ({
  issueKey,
  projectKey,
  projectName: projectKey === 'DGT' ? 'Dragon Tiger' : 'Baccarat',
  issueType: 'Bug',
  status: 'Open',
  statusCategory: 'todo',
  priority: 'Medium',
  summary: 'Sample summary',
  metaText: '',
  bodyText: '',
  labels: [],
  components: [],
  fixVersions: [],
  linkedKeys: [],
  customFields: {},
  url: `https://jira.example.com/browse/${issueKey}`,
  indexedAt: '2026-12-22T12:00:00.000Z',
  issueUpdatedAt: '2026-12-22T12:00:00.000Z',
  ...overrides,
})

const confPage = (
  pageId: string,
  overrides: Partial<IndexedConfluencePageRecord> = {},
): IndexedConfluencePageRecord => ({
  pageId,
  spaceKey: 'ENG',
  spaceName: 'Engineering',
  title: 'Sample page',
  metaText: 'ENG Engineering',
  bodyText: 'Sample content',
  versionNumber: 1,
  isRestricted: false,
  indexedBy: 'global',
  labels: [],
  headings: [],
  ancestors: [],
  url: `https://jira.example.com/wiki/pages/${pageId}`,
  indexedAt: '2026-12-22T12:00:00.000Z',
  pageUpdatedAt: '2026-12-22T12:00:00.000Z',
  ...overrides,
})

export function atlassianIndexStoreTests(store: () => Store): void {
  test('atlassianIndex: upserts, searches, filters, and tracks Jira user project activity', async () => {
    const idx = store().atlassianIndex
    if (!idx) return

    const cyrillicWord = '\u0431\u0430\u043a\u043a\u0430\u0440\u0430'
    await idx.upsertJiraIssues([
      jiraIssue('DGT-1072', 'DGT', {
        summary: `First letter badge misaligned in ${cyrillicWord}`,
        bodyText: 'Translation overflow on localized Dragon spot.',
        assigneeEmail: 'qa@example.com',
        assigneeId: 'acc-qa',
        statusCategory: 'in_progress',
        labels: ['localization', 'ui'],
        embedding: encodeFloat32(new Float32Array([1, 0, 0])),
      }),
      jiraIssue('BCT-4950', 'BCT', {
        summary: 'Spot label first letter badge rendering',
        bodyText: 'Fixed by clamping badge container height in MR !42.',
        reporterEmail: 'qa@example.com',
        reporterId: 'acc-qa',
        status: 'Done',
        statusCategory: 'done',
        labels: ['localization'],
        issueUpdatedAt: '2026-12-20T10:00:00.000Z',
        embedding: encodeFloat32(new Float32Array([0.9, 0.1, 0])),
      }),
      jiraIssue('RLT-10', 'RLT', {
        summary: 'Audio crackling on reconnect',
        bodyText: 'WebRTC jitter buffer reset.',
        statusCategory: 'done',
        embedding: encodeFloat32(new Float32Array([0, 1, 0])),
      }),
    ])

    expect((await idx.getJiraIssue('dgt-1072'))?.summary).toContain(cyrillicWord)

    const solvedOther = await idx.searchJiraIssues({
      queries: ['first letter badge'],
      excludeProjectKeys: ['DGT'],
      statusCategories: ['done'],
      limit: 5,
    })
    expect(solvedOther.map((r) => r.issue.issueKey)).toEqual(['BCT-4950'])

    const cyrillicHit = await idx.searchJiraIssues({
      queries: [cyrillicWord],
      limit: 5,
    })
    expect(cyrillicHit.map((r) => r.issue.issueKey)).toEqual(['DGT-1072'])

    const vectorHit = await idx.searchJiraIssues({
      queryEmbedding: new Float32Array([0, 1, 0]),
      limit: 1,
    })
    expect(vectorHit[0]?.issue.issueKey).toBe('RLT-10')

    const activity = await idx.userProjectActivity({ email: 'QA@example.com' })
    expect(activity.map((a) => `${a.projectKey}:${a.count}`)).toEqual(['DGT:1', 'BCT:1'])

    const recent = await idx.recentProjectIssues('DGT', { issueType: 'Bug', limit: 5 })
    expect(recent.map((i) => i.issueKey)).toEqual(['DGT-1072'])

    await idx.upsertJiraIssues([jiraIssue('DGT-1072', 'DGT', { summary: 'Updated badge issue' })])
    expect((await idx.getJiraIssue('DGT-1072'))?.summary).toBe('Updated badge issue')
    expect(await idx.deleteJiraIssue('RLT-10')).toBe(true)
    expect(await idx.getJiraIssue('RLT-10')).toBeUndefined()
  })

  test('atlassianIndex: upserts, searches, deletes Confluence pages and computes stats', async () => {
    const idx = store().atlassianIndex
    if (!idx) return

    await idx.upsertConfluencePages([
      confPage('101', {
        title: 'Release runbook',
        bodyText: 'Deploy preprod then purge Cloudflare cache.',
        isRestricted: false,
        embedding: encodeFloat32(new Float32Array([1, 0, 0])),
      }),
      confPage('202', {
        spaceKey: 'SEC',
        title: 'Private incident notes',
        bodyText: 'Restricted audit trail.',
        isRestricted: true,
        embedding: encodeFloat32(new Float32Array([0, 0, 1])),
      }),
    ])

    const hit = await idx.searchConfluencePages({ queries: ['cloudflare cache'], limit: 5 })
    expect(hit.map((r) => r.page.pageId)).toEqual(['101'])

    const vecHit = await idx.searchConfluencePages({
      queryEmbedding: new Float32Array([0, 0, 1]),
      limit: 1,
    })
    expect(vecHit[0]?.page.pageId).toBe('202')

    const stats = await idx.stats()
    expect(stats.confluencePages).toBe(2)
    expect(stats.confluenceSpaces).toBe(2)

    await idx.upsertJiraIssues([
      jiraIssue('DGT-1', 'DGT', {
        statusCategory: 'todo',
        embedding: encodeFloat32(new Float32Array([1, 0, 0])),
      }),
      jiraIssue('DGT-2', 'DGT', { statusCategory: 'done' }),
      jiraIssue('BCT-1', 'BCT', { statusCategory: 'in_progress' }),
    ])
    const detailed = await idx.detailedStats()
    expect(detailed.confluencePages).toBe(2)
    expect(detailed.embeddedConfluencePages).toBe(2)
    expect(detailed.spaces.map((s) => `${s.spaceKey}:${s.total}:${s.restrictedCount}`)).toEqual([
      'ENG:1:0',
      'SEC:1:1',
    ])
    expect(detailed.jiraIssues).toBeGreaterThanOrEqual(3)
    const dgt = detailed.projects.find((p) => p.projectKey === 'DGT')
    expect(dgt).toMatchObject({
      projectKey: 'DGT',
      todoCount: 1,
      doneCount: 1,
      embeddedCount: 1,
    })

    expect(await idx.deleteConfluencePage('202')).toBe(true)
    expect(await idx.getConfluencePage('202')).toBeUndefined()
  })

  test('atlassianIndex: chunk passages, word-form matching and chunk backlog', async () => {
    const idx = store().atlassianIndex
    if (!idx) return

    const deployGenitive = '\u0434\u0435\u043f\u043b\u043e\u044f'
    const deployQuery = '\u0434\u0435\u043f\u043b\u043e\u0439'
    await idx.upsertConfluencePages([
      confPage('301', {
        title: 'Baccarat environments',
        bodyText: 'Overview\n\n## Dealer module links\n\nprod https://dealer.example.com/baccarat',
        chunks: [
          { text: 'Overview of the Baccarat game and its owners.' },
          {
            heading: 'Dealer module links',
            text: 'prod https://dealer.example.com/baccarat preprod https://dealer-pre.example.com/baccarat',
          },
          { heading: 'Release notes', text: `Steps of ${deployGenitive} to production.` },
        ],
      }),
      confPage('302', { title: 'Unchunked page', bodyText: 'Nothing about modules here.' }),
    ])
    await idx.upsertJiraIssues([jiraIssue('DLR-1', 'DLR', { summary: 'Dealer link broken' })])

    const dealer = await idx.searchConfluencePages({ queries: ['dealer links'], limit: 5 })
    expect(dealer[0]?.page.pageId).toBe('301')
    expect(dealer[0]?.page.chunks).toBeUndefined()
    expect(dealer[0]?.passages?.[0]).toMatchObject({
      chunkIndex: 1,
      heading: 'Dealer module links',
    })

    const wordForm = await idx.searchConfluencePages({ queries: [deployQuery], limit: 5 })
    expect(wordForm.map((r) => r.page.pageId)).toContain('301')
    expect(wordForm.find((r) => r.page.pageId === '301')?.passages?.[0]?.chunkIndex).toBe(2)

    expect(await idx.listDocsWithoutChunks('confluence', 10)).toEqual(['302'])
    expect(await idx.listDocsWithoutChunks('jira', 10)).toContain('DLR-1')
    const sampleChunkEmbedding = encodeFloat32(
      Float32Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0)),
    )
    await idx.putChunks('jira', 'dlr-1', [
      {
        heading: 'Preprod',
        text: 'Dealer link returns 404 on preprod.',
        embedding: sampleChunkEmbedding,
      },
    ])
    const loadedChunks = await idx.getChunks?.('jira', 'dlr-1')
    expect(loadedChunks).toHaveLength(1)
    expect(loadedChunks?.[0]?.heading).toBe('Preprod')
    expect(loadedChunks?.[0]?.text).toBe('Dealer link returns 404 on preprod.')
    expect(loadedChunks?.[0]?.embedding?.byteLength).toBe(sampleChunkEmbedding.byteLength)
    expect(await idx.listDocsWithoutChunks('jira', 10)).not.toContain('DLR-1')
    const jiraHit = await idx.searchJiraIssues({ queries: ['preprod 404'], limit: 5 })
    expect(jiraHit[0]?.issue.issueKey).toBe('DLR-1')
    expect(jiraHit[0]?.passages?.[0]?.text).toContain('404')

    expect(await idx.deleteConfluencePage('301')).toBe(true)
    await idx.upsertConfluencePages([confPage('301', { title: 'Baccarat environments' })])
    expect(await idx.listDocsWithoutChunks('confluence', 10)).toContain('301')

    await idx.upsertConfluencePages([
      confPage('410', { bodyText: 'see ![fsm.png](attachment:fsm.png)' }),
      confPage('420', { bodyText: 'no images' }),
      confPage('430', { bodyText: '![a.png](attachment:a.png)' }),
    ])
    const first = await idx.scanConfluencePages({ contains: '](attachment:', limit: 1 })
    expect(first.map((p) => p.pageId)).toEqual(['410'])
    const rest = await idx.scanConfluencePages({
      contains: '](attachment:',
      afterPageId: '410',
      limit: 5,
    })
    expect(rest.map((p) => p.pageId)).toEqual(['430'])

    await idx.upsertConfluencePages([
      confPage('501', {
        spaceKey: 'PD',
        title: 'Common architecture - Baccarat',
        bodyText: 'Live Baccarat dealer state transitions and round states.',
        ancestors: [
          { id: '10', title: 'Live games' },
          { id: '20', title: 'Baccarat' },
        ],
      }),
      confPage('502', {
        spaceKey: 'PD',
        title: 'States - Speed Baccarat',
        bodyText: 'Speed Baccarat dealer state transitions and round states.',
        ancestors: [
          { id: '10', title: 'Live games' },
          { id: '30', title: 'Speed Baccarat Project' },
        ],
      }),
      confPage('503', {
        spaceKey: 'PD',
        title: 'Baccarat architecture',
        bodyText: 'RNG Baccarat dealer state transitions and round states.',
        ancestors: [
          { id: '40', title: 'RNG Games(INSTANT)' },
          { id: '50', title: 'RNG Baccarat' },
        ],
      }),
      confPage('504', {
        spaceKey: '~USER1',
        title: 'Personal Draft',
        bodyText: '![draft.png](attachment:draft.png)',
      }),
    ])

    const baseHit = await idx.searchConfluencePages({
      queries: ['baccarat state transitions'],
      limit: 3,
    })
    expect(baseHit[0]?.page.pageId).toBe('501')

    const speedHit = await idx.searchConfluencePages({
      queries: ['speed baccarat state transitions'],
      limit: 3,
    })
    expect(speedHit[0]?.page.pageId).toBe('502')

    const scopedHit = await idx.searchConfluencePages({
      queries: ['state transitions'],
      ancestorId: '50',
      limit: 3,
    })
    expect(scopedHit.map((r) => r.page.pageId)).toEqual(['503'])

    const children = await idx.listConfluenceChildren({ ancestorId: '20', directOnly: true })
    expect(children.map((p) => p.pageId)).toEqual(['501'])
    const byTitle = await idx.listConfluenceChildren({ titleQuery: 'Speed Baccarat' })
    expect(byTitle.map((p) => p.pageId)).toEqual(['502'])

    const nonPersonal = await idx.scanConfluencePages({
      contains: '](attachment:',
      afterPageId: '500',
      excludePersonalSpaces: true,
      limit: 10,
    })
    expect(nonPersonal.map((p) => p.pageId)).not.toContain('504')
  })
}
