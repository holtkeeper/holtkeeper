import type { Agent } from '@holtkeeper/agent'
import {
  type MessageStore,
  type Messages,
  SOURCE_LOCALE,
  agentTranslator,
  defineCatalog,
  kvMessageStore,
  normalizeLocale,
  resolveMessages,
  sourceMessages,
} from '@holtkeeper/messages'
import type { KvStore } from '@holtkeeper/store'

export const jiraQaMessageCatalog = defineCatalog({
  id: 'jira-qa',
  title: 'Jira QA comments',
  terms: ['Holtkeeper', 'QA', 'MR', 'merge request', 'API', 'e2e', 'regression', 'smoke'],
  messages: {
    verdictMust: { text: 'TEST IT', note: 'Status badge when user-facing behavior changed' },
    verdictShould: {
      text: 'WORTH TESTING',
      note: 'Status badge when indirect impact is worth checking',
    },
    verdictOptional: { text: 'OPTIONAL', note: 'Status badge when no visible effect is expected' },
    roundDeltaBadge: {
      text: 'ROUND {round} DELTA',
      note: 'Status badge on a follow-up re-test comment after returning from development',
    },
    attentionTitle: {
      text: 'Attention before testing',
      note: 'Title of the warning panel for open MRs, unreviewed commits or unmerged branches',
    },
    openMrWarning: {
      text: 'Open merge request {id} in {repo} is not merged into {branch} yet.',
      note: 'Warning bullet when a merge request is still open',
    },
    directCommitWarning: {
      text: 'Direct change {id} in {repo} landed on {branch} without merge request review.',
      note: 'Warning bullet for unreviewed direct pushes',
    },
    unmergedBranchWarning: {
      text: 'Branch {branch} in {repo} ({sha}) has unmerged commits and no merge request.',
      note: 'Warning bullet for a branch matching the ticket key without an MR',
    },
    tableRepo: { text: 'Repository', note: 'Table header for repository path' },
    tableChange: { text: 'Change', note: 'Table header for merge request or commit' },
    tableStatus: { text: 'Status', note: 'Table header for change status' },
    tableScope: { text: 'Scope', note: 'Table header for changed files and lines' },
    statusMerged: { text: 'Merged', note: 'Status label of a merged MR' },
    statusOpenMr: { text: 'Open MR', note: 'Status label of an unmerged open MR' },
    statusDirect: { text: 'No review', note: 'Status label of a direct commit or local merge' },
    statusNew: { text: 'New', note: 'Delta badge for a newly added change' },
    statusUpdated: { text: 'Updated', note: 'Delta badge for an MR with new commits' },
    statusRemoved: { text: 'Removed', note: 'Delta badge for a closed or force-pushed change' },
    headingWhatChanged: { text: 'What changed', note: 'Section heading for behavior changes' },
    headingDeltaChanged: {
      text: 'What changed since Round {prev}',
      note: 'Section heading for changes since the previous testing pass',
    },
    headingDependencies: {
      text: 'Dependency upgrades',
      note: 'Section heading for upgraded packages and library changes',
    },
    tablePackage: { text: 'Package', note: 'Table header for package name' },
    tableVersions: { text: 'Version change', note: 'Table header for version range' },
    tableKind: { text: 'Origin', note: 'Table header for organization vs third-party package' },
    ownerOrg: { text: 'Internal', note: 'Label for an internal organization package' },
    ownerThirdParty: { text: 'Third-party', note: 'Label for an external registry library' },
    headingFeedback: {
      text: 'QA remarks from previous pass',
      note: 'Section heading correlating QA Jira comments with new commits',
    },
    feedbackAddressed: { text: 'ADDRESSED', note: 'Lozenge when code changes cover a QA remark' },
    feedbackPartial: {
      text: 'PARTIAL',
      note: 'Lozenge when code changes partly touch a QA remark',
    },
    feedbackNoCode: {
      text: 'NO CODE DIFF',
      note: 'Lozenge when no code change touches a QA remark',
    },
    headingRisks: {
      text: 'What may break & collateral impact',
      note: 'Section heading for regression risks and side effects',
    },
    headingManualFocus: {
      text: 'Manual testing focus',
      note: 'Section heading for manual testing recommendations',
    },
    headingRetestFocus: {
      text: 'Re-test checklist',
      note: 'Section heading for Round 2+ re-verification items',
    },
    headingAutotests: {
      text: 'Test automation recommendations',
      note: 'Section heading for e2e, API, integration and unit test ideas',
    },
    headingQuestions: {
      text: 'Open questions for developers',
      note: 'Section heading for ambiguities found in the diff',
    },
    expandTestCases: {
      text: 'Step-by-step manual test cases ({count})',
      note: 'Title of collapsible expand block holding detailed test cases',
    },
    expectedResult: {
      text: 'Expected: {expected}',
      note: 'Expected outcome line under a test case',
    },
    expandFiles: {
      text: 'Touched files across repositories ({count})',
      note: 'Title of collapsible expand block listing changed file paths',
    },
    expandDepDetails: {
      text: 'Library API & usage details ({count})',
      note: 'Title of collapsible expand block showing library API diffs and call-site impact',
    },
    unchangedEarlier: {
      text: '{count} earlier change(s) from previous testing passes remain unchanged.',
      note: 'Note below delta table mentioning untouched changes from earlier rounds',
    },
    noChangesNote: {
      text: 'No repository changes matching {key} were found for this testing transition.',
      note: 'Short comment when onNoChanges is set to short-note',
    },
    openInHoltkeeper: {
      text: 'Open full QA view in Holtkeeper',
      note: 'Footer link pointing to Holtkeeper Releases -> QA task page',
    },
  },
})

export type JiraQaMessages = Messages<keyof (typeof jiraQaMessageCatalog)['messages']>

const englishJiraQaMessages: JiraQaMessages = sourceMessages(jiraQaMessageCatalog)

/** Resolves localized Jira QA comment labels in `language`, caching AI translations in `kv`. */
export async function resolveJiraQaMessages(options: {
  kv?: KvStore
  agent?: Agent
  language?: string
}): Promise<JiraQaMessages> {
  const locale = normalizeLocale(options.language) ?? SOURCE_LOCALE
  if (locale === SOURCE_LOCALE || !options.kv) return englishJiraQaMessages
  const store: MessageStore = kvMessageStore(options.kv)
  try {
    return await resolveMessages({
      catalog: jiraQaMessageCatalog,
      locale,
      store,
      ...(options.agent ? { translator: agentTranslator({ agent: options.agent }) } : {}),
    })
  } catch {
    return englishJiraQaMessages
  }
}
