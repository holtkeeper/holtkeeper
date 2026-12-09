import type { RepoTarget } from '@holtkeeper/access'
import {
  type CommitConventionsSetting,
  commitConventionsKey,
  commitConventionsSchema,
} from '@holtkeeper/commit-conventions'
import { resolveRepoTests, resolveSetting } from '@holtkeeper/settings'
import type { SettingEntry } from '@holtkeeper/store'
import type { RuleAgent } from '@holtkeeper/store'

import type { RulePolicy } from './resolve.ts'

const list = (items: readonly string[] | undefined) =>
  items?.length ? items.map((item) => `\`${item}\``).join(', ') : undefined

/** The `commits.conventions` setting as plain facts, one per line; empty when nothing is set. */
export function commitPolicyFacts(setting: CommitConventionsSetting): string {
  const commit = setting.commit
  const branch = setting.branch
  const facts = [
    commit?.template && `Commit message template: \`${commit.template}\`.`,
    commit?.conventional && 'Commit messages follow Conventional Commits.',
    list(commit?.types) && `Allowed commit types: ${list(commit?.types)}.`,
    list(commit?.scopes) &&
      `Allowed commit scopes: ${list(commit?.scopes)}${commit?.scopeRequired ? ' (required)' : ''}.`,
    commit?.ticket &&
      `Commit messages ${commit.ticket.required ? 'must' : 'may'} name a ticket matching \`${commit.ticket.pattern}\`${commit.ticket.placement ? ` (${commit.ticket.placement})` : ''}.`,
    commit?.maxLength && `Commit titles have at most ${commit.maxLength} characters.`,
    commit?.subjectCase && `Commit subjects start in ${commit.subjectCase} case.`,
    commit?.noTrailingPeriod && 'Commit titles do not end with a period.',
    commit?.body && `Commit message body: ${commit.body}.`,
    commit?.pattern && `Commit messages must match \`${commit.pattern}\`.`,
    commit?.forbidden && `Commit messages must not match \`${commit.forbidden}\`.`,
    branch?.template && `Branch name template: \`${branch.template}\`.`,
    list(branch?.prefixes) && `Branch prefixes: ${list(branch?.prefixes)}.`,
    branch?.case && `Branch names are ${branch.case} case.`,
    branch?.ticket &&
      `Branch names ${branch.ticket.required ? 'must' : 'may'} name a ticket matching \`${branch.ticket.pattern}\`.`,
    branch?.pattern && `Branch names must match \`${branch.pattern}\`.`,
  ].filter((fact): fact is string => typeof fact === 'string' && fact.length > 0)
  const notes = setting.notes?.trim()
  return [...facts.map((fact) => `- ${fact}`), ...(notes ? [notes] : [])].join('\n')
}

const noTestsPolicyFact = (reason?: string) =>
  `- This repository has no tests by design${reason ? ` (${reason})` : ''}: do not add test files, test frameworks or test scripts, do not run tests, and do not ask for tests in reviews.`

/**
 * Policies of `repo` from settings that `agent` reads, rendered as plain facts: a line when
 * `repo.tests` says it has no tests by design (every agent), commit conventions (release notes,
 * tasks and chat).
 */
export function policiesFor(
  entries: readonly SettingEntry[],
  repo: RepoTarget,
  agent: RuleAgent,
): RulePolicy[] {
  const parsed = commitConventionsSchema.safeParse(
    resolveSetting(entries, commitConventionsKey, repo)?.value,
  )
  const commits = parsed.success ? commitPolicyFacts(parsed.data) : ''
  const tests = resolveRepoTests(entries, repo)
  const history = agent === 'release' || agent === 'task' || agent === 'chat'
  return [
    ...(tests.expected ? [] : [{ title: 'Tests', text: noTestsPolicyFact(tests.reason) }]),
    ...(history && commits ? [{ title: 'Commit conventions', text: commits }] : []),
  ]
}
