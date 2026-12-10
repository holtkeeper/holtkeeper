import { expect, test } from 'bun:test'

import {
  ACTIONS_END,
  ACTIONS_START,
  DISMISSED_MARKER,
  REVIEW_OFF_MARKER,
  clampSentences,
  commentBody,
  commentFinding,
  dismissedFindingBody,
  findingTitle,
  imageFindingBody,
  introBlock,
  introButtons,
  isOffNote,
  isSummaryNote,
  offNote,
  requestedFooter,
  rulesNotice,
  sizeAdviceBlock,
  sizeCallout,
  strikeFinding,
  summaryNote,
  summaryTitle,
} from './format.ts'
import { adviceTexts } from './size.ts'

const stats = {
  files: 1,
  changedLines: 3,
  dropped: { belowSeverity: 0, overLimit: 0, duplicates: 0, invalid: 0 },
}

const base = {
  head: 'a'.repeat(40),
  mode: 'full' as const,
  verdict: 'looks-good' as const,
  summary: 'The widget factory is fine.',
  comments: [],
  threads: [],
  skipped: [],
  stats,
  checks: [],
}

const posted = (id: string, severity: 'critical' | 'major' | 'minor' | 'info') => ({
  id,
  path: 'src/widget.ts',
  line: 3,
  severity,
  category: 'bug' as const,
  title: `Widget ${id}`,
  body: 'Fix it.',
  source: 'agent' as const,
  posted: true,
})

const marked = {
  locale: 'xx',
  t: (key: string, params?: Record<string, unknown>) =>
    `«${key}${params ? ` ${JSON.stringify(params)}` : ''}»`,
}

test('commentBody leads with the group label, runs the title into the body and keeps the meta in the marker', () => {
  const body = commentBody({
    id: 'f-12',
    severity: 'minor',
    category: 'style',
    title: 'Name the widget factory',
    body: 'Use a named function.',
    source: 'agent',
  })
  expect(body.split('\n\n')[0]).toBe(
    '**Should fix** · **Name the widget factory.** Use a named function.',
  )
  expect(commentFinding(body)).toEqual({ category: 'style', severity: 'minor', findingId: 'f-12' })
  expect(findingTitle(body)).toBe('Name the widget factory')
  const major = commentBody({
    id: 'f-13',
    severity: 'major',
    category: 'bug',
    title: 'Widget count can go negative.',
    body: 'Clamp it at zero.',
    source: 'lint',
  })
  expect(major).toStartWith('**Must fix** · **Widget count can go negative.** Clamp it at zero.')
  expect(commentFinding(major)).toEqual({ category: 'bug', severity: 'major', findingId: 'f-13' })
  expect(commentFinding('Plain reply without a marker.')).toBeUndefined()
  expect(commentFinding('Summary\n\n<!-- holtkeeper:review summary head=abc -->')).toBeUndefined()
})

test('commentFinding and findingTitle still read comments of the older layout', () => {
  const legacy =
    '**Major** · bug — **Widget count can go negative**\n\nClamp it.\n\n<!-- holtkeeper:review id=f-1 -->'
  expect(commentFinding(legacy)).toEqual({ category: 'bug', severity: 'major', findingId: 'f-1' })
  expect(findingTitle(legacy)).toBe('Widget count can go negative')
})

test('commentBody adds the rule line and a footer before the marker', () => {
  const body = commentBody(
    {
      id: 'f1',
      severity: 'info',
      category: 'bug',
      title: 'T',
      body: 'B',
      source: 'agent',
      rule: { source: 'REVIEW.md', section: 'Errors' },
    },
    { footer: '[Dismiss](https://hk.example/act/x)' },
  )
  expect(body).toStartWith('**Suggestion**')
  expect(body).toContain('[Dismiss](https://hk.example/act/x)')
  expect(body.indexOf('Rule')).toBeLessThan(body.indexOf('[Dismiss]'))
  expect(commentFinding(body)?.findingId).toBe('f1')
})

test('dismissedFindingBody strikes the title, keeps the block and every marker', () => {
  const body = commentBody(
    {
      id: 'f9',
      severity: 'minor',
      category: 'style',
      title: 'Rename the gadget',
      body: 'Long text.',
      source: 'agent',
    },
    { footer: `${ACTIONS_START}\n\n[Dismiss](x)\n\n${ACTIONS_END}` },
  )
  const block = `${ACTIONS_START}\n\n_Dismissed._\n\n${DISMISSED_MARKER}\n\n${ACTIONS_END}`
  const dismissed = dismissedFindingBody(body, block)
  expect(dismissed).toStartWith('~~Rename the gadget~~\n\n')
  expect(dismissed).not.toContain('Long text.')
  expect(dismissed).toContain(DISMISSED_MARKER)
  expect(commentFinding(dismissed)).toEqual({
    category: 'style',
    severity: 'minor',
    findingId: 'f9',
  })
})

test('summaryTitle counts findings and suggestions with real plurals', () => {
  expect(summaryTitle(base)).toBe('### Review of `aaaaaaa`: no findings')
  expect(summaryTitle({ ...base, comments: [posted('1', 'major')] })).toBe(
    '### Review of `aaaaaaa`: 1 finding',
  )
  expect(
    summaryTitle({
      ...base,
      comments: [posted('1', 'major'), posted('2', 'minor'), posted('3', 'info')],
    }),
  ).toBe('### Review of `aaaaaaa`: 2 findings, 1 suggestion')
  expect(summaryTitle({ ...base, mode: 'skipped' })).toBe('### Review of `aaaaaaa`: not reviewed')
})

const flagged = (path: string, severity: 'error' | 'warning' | 'info') => ({
  path,
  rule: 'oversized' as const,
  severity,
  message: 'big',
  kept: true,
})

test('summaryNote counts flagged images as findings unless this review did not post them', () => {
  const data = {
    ...base,
    comments: [posted('1', 'major')],
    assets: [
      flagged('img/a.png', 'warning'),
      flagged('img/a.png', 'info'),
      flagged('img/b.png', 'info'),
      { ...flagged('img/c.png', 'error'), kept: false },
    ],
    assetsChecked: 3,
  }
  const note = summaryNote(data)
  expect(note).toStartWith('### Review of `aaaaaaa`: 2 findings, 1 suggestion')
  expect(note).toContain(
    '**Must fix** 1 · **Should fix** 1 · **Suggestions** 1 · **Images checked** 3',
  )
  expect(note).toContain('<summary>2 findings, 1 suggestion in 3 files</summary>')
  expect(note).toContain('- **Should fix** · big · image')
  expect(summaryNote(data, undefined, { imageFindings: false })).toStartWith(
    '### Review of `aaaaaaa`: 1 finding\n',
  )
})

test('isSummaryNote recognizes the summary note only, older titles included', () => {
  const summary = summaryNote(base)
  expect(isSummaryNote(summary)).toBe(true)
  expect(
    isSummaryNote(
      '### Holtkeeper review: Looks good\n\n<!-- holtkeeper:review summary head=abc -->',
    ),
  ).toBe(true)
  expect(isSummaryNote('### Review of `abc`: no findings\n\nCopied by hand.')).toBe(false)
  expect(isSummaryNote(`Quoting:\n\n${summary}`)).toBe(false)
})

test('summaryNote follows the mockup order', () => {
  const note = summaryNote(
    { ...base, comments: [posted('1', 'major')], assetsChecked: 2 },
    undefined,
    {
      live: '[![Live status](https://hk.example/badge/review/abc.svg)](https://hk.example/reviews)',
      human: '<details><summary>~2 min to review</summary>\n\nx\n\n</details>',
      counters: 'https://hk.example/badge/counts/1-0-2.svg',
      notice: '<details><summary>Rules used: REVIEW.md</summary>\n\n- `REVIEW.md`\n\n</details>',
      buttons: '[![Edit REVIEW.md](e.svg)](e)',
      intro: introBlock({ mcpPromo: { url: 'https://hk.example/agents' } }),
      mergeRequestUrl: 'https://forge.test/mr/7',
    },
  )
  const order = [
    '### Review of `aaaaaaa`: 1 finding',
    '![Live status]',
    'The widget factory is fine.',
    '![Must fix 1 · Should fix 0 · Images checked 2](https://hk.example/badge/counts/1-0-2.svg)',
    '[![Edit REVIEW.md]',
    'https://hk.example/agents',
    '<summary>~2 min to review',
    '<summary>1 finding in 1 file</summary>',
    '<summary>Rules used: REVIEW.md',
  ].map((part) => note.indexOf(part))
  expect(order.every((index) => index >= 0)).toBe(true)
  expect(order).toEqual(order.toSorted((a, b) => a - b))
  expect(note).toContain('- **Must fix** · [Widget 1](https://forge.test/mr/7/diffs#')
  expect(note).not.toContain('(s)')
})

const WALK = [{ files: ['src/part-0.ts'], change: 'Caches widgets.' }]

const many = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    ...posted(String(index + 1), index % 3 ? 'minor' : 'major'),
    path: `src/part-${index % 4}.ts`,
    line: index + 10,
  }))

/** Lines a reader sees with every `<details>` block closed. */
const visibleLines = (note: string) =>
  note
    .replace(/<details><summary>(.*?)<\/summary>[\s\S]*?<\/details>/g, '$1')
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .filter((line) => line.trim() && line.trim() !== '>')

test('a summary of 15 findings stays within 12 visible lines, the rest collapsed', () => {
  const note = summaryNote(
    {
      ...base,
      summary:
        'The widget cache drops entries early. The shape loader retries forever. The rest reads well. Naming is consistent.',
      comments: many(15),
      skipped: [{ path: 'shelf.bin', reason: 'binary' as const }],
      threads: [{ discussionId: 't1', action: 'resolved' as const, reason: 'fixed' }],
      walkthrough: WALK,
      usage: { turns: 3, costUsd: 0.42 },
      durationMs: 300_000,
    },
    undefined,
    {
      live: '[![Live status: done, 15 findings](https://hk.example/badge/review/t.svg)](https://hk.example/reviews)',
      human: '<details><summary>~25 min to review · Medium</summary>\n\nx\n\n</details>',
      counters: 'https://hk.example/badge/counts/5-10.svg',
      notice: '<details><summary>Rules used: REVIEW.md</summary>\n\n- `REVIEW.md`\n\n</details>',
      buttons: '[![Edit REVIEW.md](e.svg)](e)&nbsp; [![Repository settings](r.svg)](r)',
      intro:
        '[![Your coding agent can ask Holtkeeper too.](https://hk.example/badge/card/mcp/t.svg)](https://hk.example/agents)',
      mergeRequestUrl: 'https://forge.test/mr/7',
    },
  )
  const lines = visibleLines(note)
  expect(lines.length).toBeLessThanOrEqual(12)
  expect(note).toContain(
    'The widget cache drops entries early. The shape loader retries forever.\n',
  )
  expect(note).toContain('<summary>15 findings in 4 files</summary>')
  expect(note).toContain('The rest reads well. Naming is consistent.')
  expect(note).toContain('<summary>Not reviewed: 1 file</summary>')
  expect(note).toContain('The review took ~5 min and cost $0.42.')
  expect(note.indexOf('Not reviewed')).toBeGreaterThan(note.indexOf('<summary>Walkthrough'))
})

test('clampSentences cuts after whole sentences and never inside code', () => {
  expect(clampSentences('One. Two! Three?', 2)).toEqual({ head: 'One. Two!', rest: 'Three?' })
  expect(clampSentences('Call `a.b()` first. Then go.', 1)).toEqual({
    head: 'Call `a.b()` first.',
    rest: 'Then go.',
  })
  expect(clampSentences('Version 1.2 is out', 1)).toEqual({ head: 'Version 1.2 is out', rest: '' })
})

test('strikeFinding strikes the dismissed finding in the summary list once', () => {
  const note = summaryNote(
    { ...base, comments: [posted('1', 'major'), posted('2', 'minor')] },
    undefined,
    {
      mergeRequestUrl: 'https://forge.test/mr/7',
    },
  )
  const struck = strikeFinding(note, 'Widget 2.')
  expect(struck).toContain('- ~~**Should fix** · [Widget 2](')
  expect(struck).toContain('- **Must fix** · [Widget 1](')
  expect(strikeFinding(struck, 'Widget 2')).toBe(struck)
})

test('summaryNote writes the counters as text without an image and hides details in a collapsed block', () => {
  const note = summaryNote({
    ...base,
    skipped: [{ path: 'shelf.bin', reason: 'binary' as const }],
    stats: { ...stats, dropped: { ...stats.dropped, belowSeverity: 2 } },
  })
  expect(note).toContain('**Must fix** 0 · **Should fix** 0')
  expect(note).toContain(
    '<details><summary>Not reviewed: 1 file, 2 findings below the threshold</summary>',
  )
  expect(note).toContain('- `shelf.bin`')
  expect(note).toContain('2 findings')
  const translated = summaryNote(base, marked)
  expect(translated).toStartWith('### «title.review')
  expect(isSummaryNote(translated)).toBe(true)
})

test('summaryNote counts earlier threads that stay without a reply as still open', () => {
  const note = summaryNote({
    ...base,
    mode: 'incremental',
    threads: (['resolved', 'kept', 'kept', 'replied'] as const).map((action, index) => ({
      discussionId: String(index),
      action,
      reason: 'x',
    })),
  })
  expect(note).toContain('Earlier threads: 1 resolved, 3 still open.')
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

test('rulesNotice lists each source with its link, kind, rule count and topics', () => {
  const notice = rulesNotice({
    sources: [
      {
        label: 'REVIEW.md',
        kind: 'review',
        path: 'REVIEW.md',
        href: 'https://forge.test/r',
        rules: 12,
        topics: ['errors', 'naming'],
        targetBranch: true,
      },
      { label: 'AGENTS.md', kind: 'context', path: 'AGENTS.md' },
      { label: 'CLAUDE.md', kind: 'context', path: 'CLAUDE.md' },
      { label: 'shared', kind: 'linked', path: 'REVIEW.md', status: 'unreadable' },
    ],
    reviewMd: 'repo',
  })
  expect(notice.split('\n')).toEqual([
    '<details><summary>Rules used: REVIEW.md, AGENTS.md + 2 more</summary>',
    '',
    '- [`REVIEW.md`](https://forge.test/r) · repository · 12 rules: errors, naming · changed in this merge request, the target branch version was used',
    '- `AGENTS.md`, `CLAUDE.md` · context',
    '- Linked: `REVIEW.md` · from another repository · skipped: not readable',
    '',
    '</details>',
  ])
  expect(
    rulesNotice({
      sources: [{ label: 'REVIEW.md', kind: 'virtual', rules: 1 }],
      reviewMd: 'virtual',
    }),
  ).toContain('`REVIEW.md` · virtual, edited in Holtkeeper · 1 rule')
})

test('rulesNotice warns in an amber callout with its buttons when there is no REVIEW.md', () => {
  const callout = rulesNotice({
    sources: [{ label: 'AGENTS.md', kind: 'context', path: 'AGENTS.md' }],
    reviewMd: 'none',
    noRules: [
      { label: 'Write REVIEW.md', href: 'https://hk.example/w', image: 'https://hk.example/w.svg' },
    ],
  })
  expect(callout).toStartWith('> ⚠️ **No review rules for this repository**')
  expect(callout).toContain('general practices and `AGENTS.md` only')
  expect(callout).toContain(
    '> [![Write REVIEW.md](https://hk.example/w.svg)](https://hk.example/w)',
  )
  expect(rulesNotice({ sources: [], reviewMd: 'none' })).toContain('general practices only')
})

test('rulesNotice lists the page sources in order and leaves out blocks and untouched files', () => {
  const notice = rulesNotice({
    sources: [
      { label: 'Holtkeeper defaults', kind: 'defaults' },
      { label: 'AGENTS.md', kind: 'context', path: 'AGENTS.md', background: true },
      { label: 'rules page', kind: 'page', line: 1, href: 'https://hk.example/r', rules: 2 },
      { label: 'rules page', kind: 'page', line: 9 },
      { label: 'docs/style.md', kind: 'include', path: 'docs/style.md', status: 'ok', rules: 3 },
      {
        label: 'shapes/widget-core › REVIEW.md',
        kind: 'include',
        path: 'REVIEW.md',
        otherRepo: true,
        status: 'ok',
      },
      { label: 'shapes/gone › REVIEW.md', kind: 'include', otherRepo: true, status: 'cycle' },
      { label: 'web/REVIEW.md', kind: 'nested-review', skipped: 'not-touched' },
      { label: 'Image checks', kind: 'image-checks' },
    ],
    hasRules: true,
    reviewMd: 'virtual',
  })
  expect(notice.split('\n')).toEqual([
    '<details><summary>Rules used: REVIEW.md, docs/style.md + 3 more</summary>',
    '',
    '- `REVIEW.md` · virtual, edited in Holtkeeper · 2 rules',
    '- `docs/style.md` · included · 3 rules',
    '- `shapes/widget-core › REVIEW.md` · from another repository',
    '- `shapes/gone › REVIEW.md` · from another repository · skipped: cycle',
    '- `AGENTS.md` · context',
    '',
    '</details>',
  ])
})

test('rulesNotice shows no callout when the rules page has rules but the repository has no REVIEW.md', () => {
  const notice = rulesNotice({
    sources: [{ label: 'rules page', kind: 'page', rules: 1 }],
    hasRules: true,
    reviewMd: 'none',
    noRules: [{ label: 'Write rules in Holtkeeper', href: 'https://hk.example/w' }],
  })
  expect(notice).not.toContain('No review rules')
  expect(notice).toContain('`REVIEW.md` · virtual')
  expect(
    rulesNotice({
      sources: [{ label: 'REVIEW.md', kind: 'include', status: 'missing' }],
      hasRules: false,
      reviewMd: 'none',
    }),
  ).toContain('> ⚠️ **No review rules for this repository**')
})

test('imageFindingBody measures the image and says what the suggestion would make of it', () => {
  const body = imageFindingBody(
    [
      {
        path: 'assets/hero.png',
        rule: 'oversized',
        severity: 'error',
        message: 'too big',
        bytes: 1_800_000,
        width: 3000,
        height: 2000,
        format: 'png',
        limit: 500_000,
        kept: true,
      },
      {
        path: 'assets/hero.png',
        rule: 'legacy-format',
        severity: 'warning',
        message: 'old format',
        bytes: 1_800_000,
        width: 3000,
        height: 2000,
        format: 'png',
        suggestedFormat: 'webp',
        estimatedSaving: 1_200_000,
        kept: true,
      },
    ],
    { id: 'img-1', footer: '[Image settings](x)' },
  )
  const parts = body.split('\n\n')
  expect(parts[0]).toStartWith(
    '**Must fix** · **This PNG image is 1.8 MB at 3000×2000.** The limit is 500 kB.',
  )
  expect(parts[0]?.match(/\*\*This/g)).toHaveLength(1)
  expect(parts[1]).toBe(
    '| Size | Dimensions | Format |\n| --- | --- | --- |\n| 1.8 MB → ~600 kB | 3000×2000 | PNG → WebP |',
  )
  expect(body).toContain('[Image settings](x)')
  expect(commentFinding(body)).toEqual({
    category: 'performance',
    severity: 'major',
    findingId: 'img-1',
  })
})

test('offNote says why automatic review is off, how to ask and keeps its buttons replaceable', () => {
  const note = offNote({
    level: 'repository',
    reason: 'Generated widgets',
    bot: 'shape-bot',
    actions: '[Start](https://panel.test/act/x)',
  })
  expect(note).toStartWith(
    '**Automatic review is off for this repository.** Reason: Generated widgets. Anyone can start one:',
  )
  expect(note).toContain(ACTIONS_START)
  expect(note.endsWith(REVIEW_OFF_MARKER)).toBe(true)
  expect(isOffNote(note)).toBe(true)
  const plain = offNote({ level: 'personal', bot: 'shape-bot' })
  expect(plain).toContain('**Automatic review is off for your merge requests** (your preference).')
  expect(plain).toContain('write `@shape-bot review` in a comment')
  expect(plain).not.toContain(ACTIONS_START)
  const started = offNote({
    level: 'repository',
    actions: { kind: 'review', markdown: '**Review started at 10:00 UTC**' },
  })
  expect(started).toBe(
    `${ACTIONS_START}\n\n**Review started at 10:00 UTC**\n\n${ACTIONS_END}\n\n${REVIEW_OFF_MARKER}`,
  )
})

test('introButtons puts Edit REVIEW.md first: the rules page, or the forge editor when the page only includes REVIEW.md', () => {
  const intro = {
    editReview: {
      label: 'Edit REVIEW.md',
      href: 'https://panel.test/rules',
      editFileUrl: (path: string) => `https://forge.test/-/edit/main/${path}`,
    },
    buttons: [{ label: 'Repository settings', href: 'https://panel.test/repo' }],
  }
  const included = { label: 'REVIEW.md', kind: 'review' as const, path: 'REVIEW.md' }
  const page = { label: 'rules page', kind: 'page' as const }
  expect(
    introButtons(intro, { reviewMd: 'repo', hasRules: true, ruleSources: [included] }).map(
      (button) => button.href,
    ),
  ).toEqual(['https://forge.test/-/edit/main/REVIEW.md', 'https://panel.test/repo'])
  expect(
    introButtons(intro, { reviewMd: 'repo', hasRules: true, ruleSources: [page, included] })[0]
      ?.href,
  ).toBe('https://panel.test/rules')
  const style = { label: 'docs/style.md', kind: 'include' as const, path: 'docs/style.md' }
  expect(
    introButtons(intro, { reviewMd: 'repo', hasRules: true, ruleSources: [included, style] })[0]
      ?.href,
  ).toBe('https://panel.test/rules')
  expect(
    introButtons(intro, { reviewMd: 'virtual', hasRules: true, ruleSources: [page] })[0]?.href,
  ).toBe('https://panel.test/rules')
  expect(introButtons(intro, { reviewMd: 'none', hasRules: true, ruleSources: [] })[0]?.href).toBe(
    'https://panel.test/rules',
  )
  expect(
    introButtons(intro, { reviewMd: 'none', hasRules: false }).map((button) => button.label),
  ).toEqual(['Repository settings'])
  expect(introButtons(intro, { reviewMd: 'none' }).map((button) => button.label)).toEqual([
    'Repository settings',
  ])
  expect(introButtons(undefined, { reviewMd: 'repo' })).toEqual([])
})

test('introBlock and requestedFooter render only what the intro carries', () => {
  expect(introBlock(undefined)).toBe('')
  const block = introBlock({
    mcpPromo: {
      url: 'https://panel.test/agents',
      button: { label: 'Set up MCP', href: 'https://panel.test/agents', image: 'https://p/m.svg' },
    },
  })
  expect(block).toStartWith('> 💡 **Your coding agent can ask Holtkeeper too.**')
  expect(block).toEndWith('> [![Set up MCP](https://p/m.svg)](https://panel.test/agents)')
  expect(block).not.toContain('Shown because')
  const card = introBlock(
    {
      mcpPromo: {
        url: 'https://panel.test/agents',
        card: ({ head, stats: withStats }) => `https://p/card/${head}-${withStats}.svg`,
      },
    },
    undefined,
    undefined,
    undefined,
    'abc1234',
  )
  expect(card).toMatch(
    /^\[!\[Your coding agent can ask Holtkeeper too\. Set up MCP in 2 minutes\]\(https:\/\/p\/card\/abc1234-false\.svg\)\]\(https:\/\/panel\.test\/agents\)$/,
  )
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
  expect(counted).not.toContain('code.search')
  const few = introBlock({ mcpPromo: { url: 'https://panel.test/agents', tools } }, undefined, {
    package_api: 2,
    'code.search': 9,
  })
  expect(few).not.toContain('asked Holtkeeper')
  expect(requestedFooter({})).toBeUndefined()
  expect(requestedFooter({ requested: { bot: 'shape-bot' } })?.line).toContain(
    'mention `@shape-bot` again',
  )
  expect(
    requestedFooter({
      requested: {
        bot: 'shape-bot',
        chip: { label: 'Auto-review off here', href: 'https://p/s', image: 'https://p/chip.svg' },
      },
    })?.chip,
  ).toBe('[![Auto-review off here](https://p/chip.svg)](https://p/s)')
})
