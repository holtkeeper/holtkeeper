import type { JiraBlock, JiraDoc, JiraInline, JiraLozengeTone } from '@holtkeeper/issues-jira'
import type {
  QaChange,
  QaChangeDetail,
  QaChangeSnapshot,
  QaDeltaDiffItem,
  QaDeltaSections,
  QaDependencyUpgrade,
  QaSummarySections,
  QaUnmergedBranch,
} from '@holtkeeper/qa'

import type { JiraQaMessages } from './messages.ts'

const verdictTones: Record<QaSummarySections['verdict'], JiraLozengeTone> = {
  must: 'danger',
  should: 'warning',
  optional: 'neutral',
}

const priorityTones: Record<'high' | 'medium' | 'low', JiraLozengeTone> = {
  high: 'danger',
  medium: 'warning',
  low: 'neutral',
}

const feedbackTones: Record<'addressed' | 'partial' | 'no-code-change', JiraLozengeTone> = {
  addressed: 'success',
  partial: 'warning',
  'no-code-change': 'danger',
}

function lineTotals(detail: QaChangeDetail | undefined): string {
  if (!detail?.files.length) return '—'
  const add = detail.files.reduce((sum, file) => sum + file.additions, 0)
  const del = detail.files.reduce((sum, file) => sum + file.deletions, 0)
  return `${detail.files.length}${detail.partial ? '+' : ''}f  +${add} / -${del}`
}

function changeStatusLozenge(kind: QaChange['kind'], messages: JiraQaMessages): JiraInline {
  if (kind === 'merge-request') {
    return { kind: 'lozenge', text: messages.t('statusMerged'), tone: 'success' }
  }
  if (kind === 'open-merge-request') {
    return { kind: 'lozenge', text: messages.t('statusOpenMr'), tone: 'warning' }
  }
  return { kind: 'lozenge', text: messages.t('statusDirect'), tone: 'danger' }
}

function changeLinkCell(change: QaChange): JiraInline[] {
  const label = `${change.id} ${change.mergeRequest?.title ?? change.title}`.trim()
  return change.url
    ? [{ kind: 'link', text: label, href: change.url }]
    : [{ kind: 'text', text: label }]
}

function warningPanel(
  changes: readonly QaChange[],
  unmergedBranches: readonly QaUnmergedBranch[],
  messages: JiraQaMessages,
): JiraBlock | undefined {
  const items: JiraInline[][] = []
  for (const change of changes) {
    if (change.kind === 'open-merge-request') {
      items.push([
        {
          kind: 'text',
          text: messages.t('openMrWarning', {
            id: change.id,
            repo: change.repo.path,
            branch: change.branch,
          }),
        },
      ])
    } else if (change.kind === 'commit' || change.kind === 'merge') {
      items.push([
        {
          kind: 'text',
          text: messages.t('directCommitWarning', {
            id: change.id,
            repo: change.repo.path,
            branch: change.branch,
          }),
        },
      ])
    }
  }
  for (const branch of unmergedBranches) {
    items.push([
      {
        kind: 'text',
        text: messages.t('unmergedBranchWarning', {
          branch: branch.branch,
          repo: branch.repo.path,
          sha: branch.sha.slice(0, 8),
        }),
      },
    ])
  }
  if (!items.length) return undefined
  return {
    kind: 'panel',
    tone: 'warning',
    title: messages.t('attentionTitle'),
    blocks: [{ kind: 'bullets', items }],
  }
}

function dependencyBlocks(
  upgrades: readonly QaDependencyUpgrade[],
  messages: JiraQaMessages,
): JiraBlock[] {
  if (!upgrades.length) return []
  const blocks: JiraBlock[] = [
    { kind: 'heading', level: 4, text: messages.t('headingDependencies') },
    {
      kind: 'table',
      headers: [
        messages.t('tablePackage'),
        messages.t('tableVersions'),
        messages.t('tableKind'),
        messages.t('tableRepo'),
      ],
      rows: upgrades.map((u) => {
        const range =
          u.change === 'added'
            ? `+ ${u.to ?? 'new'}`
            : u.change === 'removed'
              ? `- ${u.from ?? 'removed'}`
              : `${u.from ?? '?'} -> ${u.to ?? '?'}`
        return [
          [{ kind: 'text', text: u.name, code: true }],
          [{ kind: 'text', text: range, code: true }],
          [
            {
              kind: 'lozenge',
              text:
                u.owner === 'organization' ? messages.t('ownerOrg') : messages.t('ownerThirdParty'),
              tone: u.owner === 'organization' ? 'info' : 'neutral',
            },
          ],
          [{ kind: 'text', text: u.repo.path, code: true }],
        ]
      }),
    },
  ]

  const details = upgrades.filter((u) => u.projectImpact || u.apiDiff || u.libraryChanges)
  if (details.length) {
    const inner: JiraBlock[] = details.flatMap((u) => {
      const summaryLines: JiraInline[][] = []
      if (u.libraryChanges) {
        const brief = u.libraryChanges
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 6)
          .join(' · ')
        if (brief) summaryLines.push([{ kind: 'text', text: brief.slice(0, 500) }])
      }
      if (u.projectImpact) {
        const brief = u.projectImpact
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .slice(0, 5)
          .join(' · ')
        if (brief) summaryLines.push([{ kind: 'text', text: brief.slice(0, 500) }])
      } else if (u.usedInProject) {
        summaryLines.push([{ kind: 'text', text: u.usedInProject.slice(0, 400) }])
      }
      return summaryLines.length
        ? [
            {
              kind: 'paragraph' as const,
              content: [
                {
                  kind: 'text' as const,
                  text: `${u.name} (${u.from ?? '?'} -> ${u.to ?? '?'}) in ${u.repo.path}`,
                  strong: true,
                },
              ],
            },
            { kind: 'bullets' as const, items: summaryLines },
          ]
        : []
    })
    if (inner.length) {
      blocks.push({
        kind: 'expand',
        title: messages.t('expandDepDetails', { count: details.length }),
        blocks: inner,
      })
    }
  }
  return blocks
}

function touchedFilesExpand(
  changes: readonly { change: QaChange; detail?: QaChangeDetail }[],
  messages: JiraQaMessages,
): JiraBlock | undefined {
  const lines: JiraInline[][] = []
  for (const { change, detail } of changes) {
    for (const file of (detail?.files ?? []).slice(0, 25)) {
      lines.push([
        { kind: 'text', text: `${change.repo.path}: `, muted: true },
        { kind: 'text', text: file.path, code: true },
        { kind: 'text', text: ` (+${file.additions}/-${file.deletions})`, muted: true },
      ])
      if (lines.length >= 80) break
    }
    if (lines.length >= 80) break
  }
  if (!lines.length) return undefined
  return {
    kind: 'expand',
    title: messages.t('expandFiles', { count: lines.length }),
    blocks: [{ kind: 'bullets', items: lines }],
  }
}

/** Builds a Round 1 full QA comment `JiraDoc`. */
export function buildRoundOneComment(input: {
  sections: QaSummarySections
  changes: readonly { change: QaChange; detail?: QaChangeDetail }[]
  unmergedBranches: readonly QaUnmergedBranch[]
  dependencyUpgrades: readonly QaDependencyUpgrade[]
  messages: JiraQaMessages
  taskUrl?: string
}): JiraDoc {
  const { sections, changes, unmergedBranches, dependencyUpgrades, messages, taskUrl } = input
  const verdictLabel =
    sections.verdict === 'must'
      ? messages.t('verdictMust')
      : sections.verdict === 'should'
        ? messages.t('verdictShould')
        : messages.t('verdictOptional')
  const blocks: JiraBlock[] = [
    {
      kind: 'paragraph',
      content: [
        { kind: 'lozenge', text: verdictLabel, tone: verdictTones[sections.verdict] },
        { kind: 'text', text: `  ${sections.verdictReason}`, strong: true },
      ],
    },
  ]

  const warning = warningPanel(
    changes.map((item) => item.change),
    unmergedBranches,
    messages,
  )
  if (warning) blocks.push(warning)

  blocks.push({
    kind: 'paragraph',
    content: [{ kind: 'text', text: sections.overview }],
  })

  if (changes.length) {
    blocks.push({
      kind: 'table',
      headers: [
        messages.t('tableRepo'),
        messages.t('tableChange'),
        messages.t('tableStatus'),
        messages.t('tableScope'),
      ],
      rows: changes.map(({ change, detail }) => [
        [{ kind: 'text', text: change.repo.path, code: true }],
        changeLinkCell(change),
        [changeStatusLozenge(change.kind, messages)],
        [{ kind: 'text', text: lineTotals(detail), muted: true }],
      ]),
    })
  }

  blocks.push(...dependencyBlocks(dependencyUpgrades, messages))

  if (sections.changes.length) {
    blocks.push(
      { kind: 'heading', level: 4, text: messages.t('headingWhatChanged') },
      {
        kind: 'bullets',
        items: sections.changes.map((line) => [{ kind: 'text', text: line }]),
      },
    )
  }

  if (sections.risks.length) {
    blocks.push(
      { kind: 'heading', level: 4, text: messages.t('headingRisks') },
      {
        kind: 'bullets',
        items: sections.risks.map((line) => [{ kind: 'text', text: line }]),
      },
    )
  }

  const manualIdeas = sections.testing.flatMap((group) =>
    group.ideas.map((idea): JiraInline[] => [
      { kind: 'text', text: `${group.kind}: `, strong: true },
      { kind: 'text', text: idea },
    ]),
  )
  if (manualIdeas.length) {
    blocks.push(
      { kind: 'heading', level: 4, text: messages.t('headingManualFocus') },
      { kind: 'bullets', items: manualIdeas },
    )
  }

  if (sections.autotests.length) {
    blocks.push(
      { kind: 'heading', level: 4, text: messages.t('headingAutotests') },
      {
        kind: 'bullets',
        items: sections.autotests.map((test) => [
          { kind: 'lozenge', text: test.level.toUpperCase(), tone: 'info' },
          { kind: 'text', text: `  ${test.idea}` },
        ]),
      },
    )
  }

  if (sections.questions.length) {
    blocks.push(
      { kind: 'heading', level: 4, text: messages.t('headingQuestions') },
      {
        kind: 'bullets',
        items: sections.questions.map((q) => [{ kind: 'text', text: q }]),
      },
    )
  }

  if (sections.testCases.length) {
    const caseBlocks: JiraBlock[] = sections.testCases.flatMap((tc) => [
      {
        kind: 'paragraph' as const,
        content: [
          {
            kind: 'lozenge' as const,
            text: tc.priority.toUpperCase(),
            tone: priorityTones[tc.priority],
          },
          { kind: 'text' as const, text: `  ${tc.title}`, strong: true },
        ],
      },
      ...(tc.steps.length
        ? [
            {
              kind: 'ordered' as const,
              items: tc.steps.map((step) => [{ kind: 'text' as const, text: step }]),
            },
          ]
        : []),
      {
        kind: 'paragraph' as const,
        content: [
          {
            kind: 'text' as const,
            text: messages.t('expectedResult', { expected: tc.expected }),
            muted: true,
          },
        ],
      },
    ])
    blocks.push({
      kind: 'expand',
      title: messages.t('expandTestCases', { count: sections.testCases.length }),
      blocks: caseBlocks,
    })
  }

  const filesExpand = touchedFilesExpand(changes, messages)
  if (filesExpand) blocks.push(filesExpand)

  if (taskUrl) {
    blocks.push({
      kind: 'paragraph',
      content: [{ kind: 'link', text: messages.t('openInHoltkeeper'), href: taskUrl }],
    })
  }

  return { blocks }
}

/** Builds a Round 2+ chronological delta comment `JiraDoc`. */
export function buildDeltaComment(input: {
  round: number
  sections: QaDeltaSections
  items: readonly QaDeltaDiffItem[]
  removed: readonly QaChangeSnapshot[]
  unchangedCount: number
  unmergedBranches: readonly QaUnmergedBranch[]
  dependencyUpgrades: readonly QaDependencyUpgrade[]
  messages: JiraQaMessages
  taskUrl?: string
}): JiraDoc {
  const {
    round,
    sections,
    items,
    removed,
    unchangedCount,
    unmergedBranches,
    dependencyUpgrades,
    messages,
    taskUrl,
  } = input
  const blocks: JiraBlock[] = [
    {
      kind: 'paragraph',
      content: [
        {
          kind: 'lozenge',
          text: messages.t('roundDeltaBadge', { round }),
          tone: 'info',
        },
        { kind: 'text', text: `  ${sections.overview}` },
      ],
    },
  ]

  const warning = warningPanel(
    items.map((item) => item.change),
    unmergedBranches,
    messages,
  )
  if (warning) blocks.push(warning)

  const tableRows: JiraInline[][][] = [
    ...items.map((item): JiraInline[][] => {
      const badge: JiraInline =
        item.kind === 'added'
          ? { kind: 'lozenge', text: messages.t('statusNew'), tone: 'info' }
          : item.previousHead && item.previousHead !== item.change.head
            ? { kind: 'lozenge', text: messages.t('statusUpdated'), tone: 'warning' }
            : changeStatusLozenge(item.change.kind, messages)
      const scope =
        item.previousHead && item.previousHead !== item.change.head
          ? `${item.previousHead.slice(0, 7)}..${item.change.head.slice(0, 7)} (${lineTotals(item.detail)})`
          : lineTotals(item.detail)
      return [
        [{ kind: 'text', text: item.change.repo.path, code: true }],
        changeLinkCell(item.change),
        [badge, { kind: 'text', text: ' ' }, changeStatusLozenge(item.change.kind, messages)],
        [{ kind: 'text', text: scope, muted: true }],
      ]
    }),
    ...removed.map((old): JiraInline[][] => [
      [{ kind: 'text', text: old.repo.path, code: true }],
      old.url
        ? [{ kind: 'link', text: `${old.id} ${old.title}`, href: old.url }]
        : [{ kind: 'text', text: `${old.id} ${old.title}` }],
      [{ kind: 'lozenge', text: messages.t('statusRemoved'), tone: 'danger' }],
      [{ kind: 'text', text: old.head.slice(0, 8), muted: true }],
    ]),
  ]

  if (tableRows.length) {
    blocks.push({
      kind: 'table',
      headers: [
        messages.t('tableRepo'),
        messages.t('tableChange'),
        messages.t('tableStatus'),
        messages.t('tableScope'),
      ],
      rows: tableRows,
    })
  }

  if (unchangedCount > 0) {
    blocks.push({
      kind: 'paragraph',
      content: [
        {
          kind: 'text',
          text: messages.t('unchangedEarlier', { count: unchangedCount }),
          muted: true,
        },
      ],
    })
  }

  blocks.push(...dependencyBlocks(dependencyUpgrades, messages))

  if (sections.feedbackCoverage.length) {
    blocks.push(
      { kind: 'heading', level: 4, text: messages.t('headingFeedback') },
      {
        kind: 'bullets',
        items: sections.feedbackCoverage.map((fc) => {
          const label =
            fc.status === 'addressed'
              ? messages.t('feedbackAddressed')
              : fc.status === 'partial'
                ? messages.t('feedbackPartial')
                : messages.t('feedbackNoCode')
          return [
            { kind: 'lozenge', text: label, tone: feedbackTones[fc.status] },
            { kind: 'text', text: `  ${fc.feedback}`, strong: true },
            { kind: 'text', text: ` — ${fc.note}` },
          ]
        }),
      },
    )
  }

  if (sections.changes.length) {
    blocks.push(
      {
        kind: 'heading',
        level: 4,
        text: messages.t('headingDeltaChanged', { prev: Math.max(1, round - 1) }),
      },
      {
        kind: 'bullets',
        items: sections.changes.map((line) => [{ kind: 'text', text: line }]),
      },
    )
  }

  if (sections.retestFocus.length) {
    blocks.push(
      { kind: 'heading', level: 4, text: messages.t('headingRetestFocus') },
      {
        kind: 'bullets',
        items: sections.retestFocus.map((line) => [{ kind: 'text', text: line }]),
      },
    )
  }

  if (sections.autotests.length) {
    blocks.push(
      { kind: 'heading', level: 4, text: messages.t('headingAutotests') },
      {
        kind: 'bullets',
        items: sections.autotests.map((test) => [
          { kind: 'lozenge', text: test.level.toUpperCase(), tone: 'info' },
          { kind: 'text', text: `  ${test.idea}` },
        ]),
      },
    )
  }

  if (sections.risks.length) {
    blocks.push(
      { kind: 'heading', level: 4, text: messages.t('headingRisks') },
      {
        kind: 'bullets',
        items: sections.risks.map((line) => [{ kind: 'text', text: line }]),
      },
    )
  }

  if (sections.questions.length) {
    blocks.push(
      { kind: 'heading', level: 4, text: messages.t('headingQuestions') },
      {
        kind: 'bullets',
        items: sections.questions.map((q) => [{ kind: 'text', text: q }]),
      },
    )
  }

  const filesExpand = touchedFilesExpand(
    items.map((item) => ({ change: item.change, ...(item.detail ? { detail: item.detail } : {}) })),
    messages,
  )
  if (filesExpand) blocks.push(filesExpand)

  if (taskUrl) {
    blocks.push({
      kind: 'paragraph',
      content: [{ kind: 'link', text: messages.t('openInHoltkeeper'), href: taskUrl }],
    })
  }

  return { blocks }
}

/** Builds a minimal one-line note when `onNoChanges` is configured as `'short-note'`. */
export function buildNoChangesComment(key: string, messages: JiraQaMessages): JiraDoc {
  return {
    blocks: [
      {
        kind: 'paragraph',
        content: [
          {
            kind: 'text',
            text: messages.t('noChangesNote', { key }),
            muted: true,
          },
        ],
      },
    ],
  }
}
