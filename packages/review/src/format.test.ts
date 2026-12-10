import { expect, test } from 'bun:test'

import {
  ACTIONS_START,
  REVIEW_OFF_MARKER,
  commentBody,
  commentFinding,
  introBlock,
  isOffNote,
  isSummaryNote,
  offNote,
  requestedFooter,
  rulesNotice,
  sizeAdviceBlock,
  sizeCallout,
  summaryNote,
} from './format.ts'
import { adviceTexts } from './size.ts'

test('commentFinding reads back the category, severity and id commentBody wrote', () => {
  const body = commentBody({
    id: 'f-12',
    severity: 'minor',
    category: 'style',
    title: 'Name the widget factory',
    body: 'Use a named function.',
    source: 'agent',
  })
  expect(commentFinding(body)).toEqual({ category: 'style', severity: 'minor', findingId: 'f-12' })
  const major = commentBody({
    id: 'f-13',
    severity: 'major',
    category: 'bug',
    title: 'Widget count can go negative',
    body: 'Clamp it at zero.',
    source: 'lint',
  })
  expect(commentFinding(major)).toEqual({
    category: 'bug',
    severity: 'major',
    findingId: 'f-13',
  })
  expect(commentFinding('Plain reply without a marker.')).toBeUndefined()
  expect(commentFinding('Summary\n\n<!-- holtkeeper:review summary head=abc -->')).toBeUndefined()
})

test('isSummaryNote recognizes the summary note only', () => {
  const summary = summaryNote({
    head: 'a'.repeat(40),
    mode: 'full',
    verdict: 'looks-good',
    summary: 'The widget factory is fine.',
    comments: [],
    threads: [],
    skipped: [],
    stats: {
      files: 1,
      changedLines: 3,
      dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
    },
    checks: [],
  })
  expect(isSummaryNote(summary)).toBe(true)
  expect(isSummaryNote('### Holtkeeper review: Looks good\n\nCopied by hand.')).toBe(false)
  expect(isSummaryNote(`Quoting:\n\n${summary}`)).toBe(false)
})

test('sizeAdviceBlock gives the advice to split and the note for AI agents, never a direction', () => {
  const texts = adviceTexts('too-large', 150)
  const size = { minutes: 150, level: 'too-large' as const, files: 8, lines: 1300, groups: 3 }
  expect(sizeAdviceBlock(size)).toBe('')
  const block = sizeAdviceBlock(
    {
      ...size,
      advice: {
        texts,
        splittable: true,
        direction: 'Ship the widget model first, then the gadget screens.',
      },
    },
    'Review effort: 4/5.',
  )
  expect(block).toBe(
    `**${texts.estimate} ${texts.limit}** Review effort: 4/5. ${texts.split}\n\n_${texts.ai}_`,
  )

  const atomic = sizeAdviceBlock({
    ...size,
    advice: { texts, splittable: false, reason: 'A mechanical rename.' },
  })
  expect(atomic).toBe(`**${texts.estimate} ${texts.limit}**\n\nA mechanical rename.`)
})

test('summaryNote takes fixed texts from the messages and ends reviews with the feedback request', () => {
  const data = {
    head: 'a'.repeat(40),
    mode: 'full' as const,
    verdict: 'needs-changes' as const,
    summary: 'The widget shelf needs a guard.',
    comments: [],
    threads: [],
    skipped: [{ path: 'shelf.bin', reason: 'binary' as const }],
    stats: {
      files: 2,
      changedLines: 9,
      dropped: { belowSeverity: 1, overLimit: 0, duplicates: 0, invalid: 0 },
    },
    checks: [],
  }
  const english = summaryNote(data)
  expect(english).toContain('Holtkeeper turns such answers into suggested REVIEW.md changes')
  expect(english).toContain('| Severity | Findings |')
  const marked = summaryNote(data, {
    locale: 'xx',
    t: (key, params) => `«${key}${params ? ` ${JSON.stringify(params)}` : ''}»`,
  })
  expect(marked.startsWith('### Holtkeeper review: «verdict.needsChanges»')).toBe(true)
  expect(marked).toContain('| Severity | «findings.count» |')
  expect(marked).toContain('- `shelf.bin` — «notReviewed.binary»')
  expect(marked).toContain('«notReviewed.belowSeverity {"count":1}»')
  expect(marked).toContain('«summary.feedback»')
  expect(isSummaryNote(marked)).toBe(true)
  expect(summaryNote({ ...data, mode: 'skipped', verdict: 'skipped' })).not.toContain(
    'turns such answers into suggested REVIEW.md changes',
  )
})

const thread = (discussionId: string, action: 'resolved' | 'replied' | 'kept') => ({
  discussionId,
  action,
  reason: 'x',
})

test('summaryNote counts earlier threads that stay without a reply as still open', () => {
  const note = summaryNote({
    head: 'c'.repeat(40),
    mode: 'incremental' as const,
    verdict: 'looks-good' as const,
    summary: 'The gizmo is fine.',
    comments: [],
    threads: [
      thread('1', 'resolved'),
      thread('2', 'kept'),
      thread('3', 'kept'),
      thread('4', 'replied'),
    ],
    skipped: [],
    stats: {
      files: 1,
      changedLines: 3,
      dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
    },
    checks: [],
  })
  expect(note).toContain('Earlier threads: 1 resolved, 3 still open.')
})

test('summaryNote puts the summary first, then the rules used, the buttons and the MCP suggestion', () => {
  const note = summaryNote(
    {
      head: 'c'.repeat(40),
      mode: 'full',
      verdict: 'looks-good',
      summary: 'The gadget is fine.',
      comments: [],
      threads: [],
      skipped: [],
      stats: {
        files: 1,
        changedLines: 3,
        dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
      },
      checks: [],
    },
    undefined,
    {
      live: '![Live status](https://hk.example/badge/review/abc.svg)',
      human: '**~2 min to review** · Quick',
      notice: '<sub>Rules: `REVIEW.md`</sub>',
      intro: introBlock({
        buttons: [{ label: 'No auto-review', href: 'https://hk.example/act/x' }],
        mcpPromo: { url: 'https://hk.example/agents' },
      }),
    },
  )
  const order = [
    '![Live status]',
    '~2 min to review',
    'The gadget is fine.',
    '| Severity |',
    'Rules: `REVIEW.md`',
    '**[No auto-review]',
    'https://hk.example/agents',
    'A comment is wrong',
  ].map((part) => note.indexOf(part))
  expect(order.every((index) => index >= 0)).toBe(true)
  expect(order).toEqual(order.toSorted((a, b) => a - b))
})

test('summaryNote gives the review time in the review language, for the whole merge request when incremental', () => {
  const data = {
    head: 'b'.repeat(40),
    previousHead: 'a'.repeat(40),
    mode: 'full' as const,
    verdict: 'looks-good' as const,
    summary: 'The gadget is fine.',
    size: { minutes: 130, level: 'ok' as const, files: 4, lines: 900, groups: 2 },
    comments: [],
    threads: [],
    skipped: [],
    stats: {
      files: 1,
      changedLines: 3,
      dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
    },
    checks: [],
  }
  expect(summaryNote({ ...data, effort: 2 })).toContain(
    '> ⏱️ **Estimated review time: ~2 h 10 min.** Review effort: 2/5.\n\nThe gadget is fine.\n\nReviewed `bbbbbbbb`: 1 file(s), 3 changed line(s).\n\n',
  )
  expect(summaryNote(data)).toStartWith(
    '### Holtkeeper review: Looks good\n\n> ⏱️ **Estimated review time: ~2 h 10 min.**\n\nThe gadget is fine.',
  )
  expect(summaryNote({ ...data, mode: 'incremental' })).toContain(
    '> ⏱️ **Estimated review time of the whole merge request: ~2 h 10 min.**',
  )
  const marked = summaryNote(
    { ...data, mode: 'incremental' },
    { locale: 'xx', t: (key, params) => `«${key}${params ? ` ${JSON.stringify(params)}` : ''}»` },
  )
  expect(marked).toContain(
    '«scope.timeWhole {"time":"«duration.hoursMinutes {\\"hours\\":2,\\"minutes\\":10}»"}»',
  )
})

test('sizeCallout quotes the advice to split under an emoji of its level', () => {
  const texts = adviceTexts('too-large', 150)
  const size = {
    minutes: 150,
    level: 'too-large' as const,
    files: 8,
    lines: 1300,
    groups: 3,
    advice: { texts, splittable: false, reason: 'A mechanical rename.' },
  }
  expect(sizeCallout(size, 'full')).toBe(
    `> 🛑 **${texts.estimate} ${texts.limit}**\n>\n> A mechanical rename.`,
  )
  expect(sizeCallout({ ...size, level: 'large' }, 'full')).toStartWith('> ⚠️ **')
  expect(sizeCallout(undefined, 'full')).toBe('')
  expect(sizeCallout({ ...size, minutes: 0 }, 'full')).toBe('')
})

test('rulesNotice lists the sources and warns without review rules', () => {
  expect(
    rulesNotice({
      sources: [
        { label: 'REVIEW.md', targetBranch: true },
        { label: 'AGENTS.md' },
        { label: 'linked: gitlab:acme/shared REVIEW.md', status: 'unreadable' },
      ],
      reviewMd: 'repo',
    }),
  ).toBe(
    '<sub>Rules: `REVIEW.md` (changed in this merge request, target branch version used) · `AGENTS.md` · `linked: gitlab:acme/shared REVIEW.md` (skipped: not readable)</sub>',
  )
  expect(
    rulesNotice({ sources: [], reviewMd: 'none', rulesPageUrl: 'https://hk.example/r' }),
  ).toContain('[rules page in Holtkeeper](https://hk.example/r)')
  expect(
    rulesNotice({
      sources: [
        { label: 'Holtkeeper defaults', kind: 'defaults' },
        { label: 'rules page', kind: 'page' },
        { label: 'web/REVIEW.md', kind: 'nested-review', skipped: 'not-touched' },
        { label: 'shapes/gone › REVIEW.md', kind: 'include', status: 'cycle' },
      ],
      hasRules: true,
    }),
  ).toBe('<sub>Rules: `rules page` · `shapes/gone › REVIEW.md` (skipped: cycle)</sub>')
})

test('commentBody adds the rule line and a footer before the marker', () => {
  const body = commentBody(
    {
      id: 'f1',
      severity: 'minor',
      category: 'bug',
      title: 'T',
      body: 'B',
      source: 'agent',
      rule: { source: 'REVIEW.md', section: 'Errors' },
    },
    { footer: '[Dismiss](https://hk.example/act/x)' },
  )
  expect(body).toContain('Rule: REVIEW.md › Errors\n\n[Dismiss](https://hk.example/act/x)')
  expect(commentFinding(body)?.findingId).toBe('f1')
})

test('offNote says why automatic review is off, how to ask and keeps its buttons replaceable', () => {
  const note = offNote({
    level: 'repository',
    reason: 'Generated widgets',
    bot: 'shape-bot',
    actions: '[Start](https://panel.test/act/x)',
  })
  expect(note).toContain(
    '**Automatic review is off for this repository.** Reason: Generated widgets',
  )
  expect(note).toContain('press Start review, mention @shape-bot')
  expect(note).toContain(ACTIONS_START)
  expect(note.endsWith(REVIEW_OFF_MARKER)).toBe(true)
  expect(isOffNote(note)).toBe(true)
  const plain = offNote({ level: 'personal' })
  expect(plain).toContain('their preference')
  expect(plain).toContain('mention Holtkeeper in a comment')
  expect(plain).not.toContain(ACTIONS_START)
})

test('introBlock and requestedFooter render only what the intro carries', () => {
  expect(introBlock(undefined)).toBe('')
  const block = introBlock({
    buttons: [
      { label: 'No widgets', href: 'https://panel.test/act/y', image: 'https://panel.test/a.svg' },
      { label: 'Shape rules', href: 'https://panel.test/rules', image: 'https://panel.test/b.svg' },
    ],
    settings: { personal: 'https://panel.test/me', repository: 'https://panel.test/repo' },
    mcpPromo: { url: 'https://panel.test/agents' },
  })
  expect(block.split('\n\n')).toEqual([
    '[![No widgets](https://panel.test/a.svg)](https://panel.test/act/y)&nbsp; [![Shape rules](https://panel.test/b.svg)](https://panel.test/rules)<br>\n<sub>Automatic review settings: [Repository settings](https://panel.test/repo) · [My review preferences](https://panel.test/me)</sub>',
    expect.stringContaining('[Connect MCP ›](https://panel.test/agents)'),
    '<sub>Shown because you have no Holtkeeper MCP token in use. Turn reviews off for your MRs in [My review preferences](https://panel.test/me).</sub>',
  ])
  const tools = ['package_api', 'find_packages']
  const counted = introBlock(
    { mcpPromo: { url: 'https://panel.test/agents', tools } },
    undefined,
    { find_packages: 1, package_api: 5, 'code.search': 9 },
    'which widgets still call the old shape helper',
  )
  expect(counted).toContain('**This review asked Holtkeeper 6 times. Your coding agent can too.**')
  expect(counted).toContain('`package_api ×5` `find_packages ×1`')
  expect(counted).toContain('For example: which widgets still call the old shape helper')
  expect(counted).toContain('[Set up MCP in 2 minutes ›](https://panel.test/agents)')
  expect(counted).not.toContain('code.search')
  const few = introBlock({ mcpPromo: { url: 'https://panel.test/agents', tools } }, undefined, {
    package_api: 2,
    'code.search': 9,
  })
  expect(few).not.toContain('asked Holtkeeper')
  expect(few).toContain('Your coding agent can ask Holtkeeper too.')
  expect(requestedFooter({})).toBe('')
  expect(requestedFooter({ requested: { bot: 'shape-bot' } })).toContain('mention @shape-bot again')
})
