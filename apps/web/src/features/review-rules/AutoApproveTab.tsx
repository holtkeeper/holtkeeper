import type { ApprovalDecision, ApprovalsView, RepoRef } from '@holtkeeper/api'
import {
  type ApprovalsConfig,
  type ReleaseCondition,
  RELEASE_CONDITIONS,
  SUGGESTED_HEADINGS,
  addHeading,
  addTemplate,
  approvalRules,
  blockingRulesProblems,
  rulesProblemText,
  rulesProblems,
} from '@holtkeeper/approvals'
import { Lock } from 'lucide-react'
import { useState } from 'react'

import { messageOf } from '../../api/client.ts'
import { useApprovals, useSaveApprovals, useSetApprovalsBanner } from '../../api/queries.ts'
import {
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  Notice,
  Panel,
  Placeholder,
  Segmented,
  Switch,
  Tag,
  TagInput,
  TextField,
  notify,
} from '../../ui/index.ts'

const conditionLabels: Record<ReleaseCondition, string> = {
  pipeline: 'The pipeline passed',
  reviewed: 'Every MR inside was reviewed by Holtkeeper',
  findings: 'No open findings in those MRs',
  vulnerabilities: 'No open critical vulnerabilities',
  paths: 'No blocked paths touched',
}

const outcomeTone = {
  approved: 'success',
  'would-approve': 'accent',
  declined: 'default',
  revoked: 'warning',
} as const

const outcomeLabel = {
  approved: 'Approved',
  'would-approve': 'Would approve',
  declined: 'Declined',
  revoked: 'Revoked',
} as const

const days = [
  { id: 'weekdays', label: 'Weekdays' },
  { id: 'all', label: 'Every day' },
] as const

const sameConfig = (a: ApprovalsConfig, b: ApprovalsConfig) =>
  JSON.stringify(a) === JSON.stringify(b)

function DryRun({ view }: { view: ApprovalsView }) {
  const { dryRun } = view
  return (
    <Panel
      variant="flush"
      title="Dry run"
      description={`What auto-approve decided over the last ${dryRun.days} days, switched on or not.`}
    >
      {dryRun.total ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            Would have approved <strong>{dryRun.approvable}</strong> of {dryRun.total} MRs.
          </p>
          <ul className="flex flex-col gap-1 text-sm">
            {dryRun.decisions.slice(0, 50).map((decision: ApprovalDecision) => (
              <li key={decision.id} className="flex flex-wrap items-center gap-2">
                <Tag tone={outcomeTone[decision.outcome]}>{outcomeLabel[decision.outcome]}</Tag>
                {decision.webUrl ? (
                  <a href={decision.webUrl} className="underline" target="_blank" rel="noreferrer">
                    !{decision.mergeRequest}
                  </a>
                ) : (
                  <span>!{decision.mergeRequest}</span>
                )}
                <span className="min-w-0 truncate">{decision.title}</span>
                <span className="text-xs text-muted">
                  {decision.rule ? `${decision.rule}: ` : ''}
                  {decision.reason}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <EmptyState
          title="No decisions yet"
          description="Release MRs and reviewed MRs show up here."
        />
      )}
    </Panel>
  )
}

/** Which rules the text holds, what in it is ignored, and headings to add with one click. */
function RulesCheck({
  rules,
  editable,
  onChange,
}: {
  rules: ApprovalsConfig['rules']
  editable: boolean
  onChange: (text: string) => void
}) {
  const found = approvalRules(rules.text)
  const problems = rulesProblems(rules.text).filter(
    (problem) => problem.id !== 'empty' || rules.enabled,
  )
  return (
    <div className="flex flex-col gap-2" aria-live="polite">
      {found.length ? (
        <p className="text-xs text-muted">
          Rules found: {found.map((rule) => rule.heading).join(', ')}
        </p>
      ) : null}
      {problems.length ? (
        <Notice
          tone={blockingRulesProblems(rules).length ? 'danger' : 'warning'}
          title="Check the rules"
        >
          <ul className="flex flex-col gap-1">
            {problems.map((problem, index) => (
              <li key={`${problem.id}-${index}`}>{rulesProblemText(problem)}</li>
            ))}
          </ul>
        </Notice>
      ) : null}
      {editable && problems.some((problem) => problem.id === 'no-heading') ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted">Add a heading:</span>
          {SUGGESTED_HEADINGS.map((heading) => (
            <Button
              key={heading}
              variant="secondary"
              size="sm"
              onPress={() => onChange(addHeading(rules.text, heading))}
            >
              ## {heading}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The hub's Auto-approve tab: the repository's APPROVALS.md as switches, conditions,
 * plain-language rules with templates and blocked paths, plus the 30-day dry run. Only people who
 * manage the repository change it; everyone else sees it read-only with a lock note. A real
 * APPROVALS.md at the repository root wins and is shown read-only.
 */
export function AutoApproveTab({ repo }: { repo: RepoRef }) {
  const view = useApprovals(repo)
  const save = useSaveApprovals(repo)
  const banner = useSetApprovalsBanner(repo)
  const [draft, setDraft] = useState<ApprovalsConfig | undefined>(undefined)
  if (view.isError) return <ErrorState error={view.error} />
  if (!view.data) return <Placeholder className="h-32" />
  const data = view.data
  const config = draft ?? data.config
  const editable = data.canManage && data.source !== 'repo'
  const change = (patch: (next: ApprovalsConfig) => void) => {
    const next = structuredClone(config)
    patch(next)
    setDraft(next)
  }
  const toggleCondition = (condition: ReleaseCondition, on: boolean) =>
    change((next) => {
      next.release.conditions = RELEASE_CONDITIONS.filter((each) =>
        each === condition ? on : next.release.conditions.includes(each),
      )
    })
  const dirty = draft !== undefined && !sameConfig(draft, data.config)
  const hours = config.release.hours
  return (
    <div className="flex flex-col gap-4">
      {!data.canManage ? (
        <Notice title="You can view this only">
          <span className="inline-flex items-center gap-1">
            <Lock className="size-3.5" aria-hidden />
            Only maintainers of this repository and super admins change auto-approve.
          </span>
        </Notice>
      ) : null}
      {data.source === 'repo' ? (
        <Notice title="APPROVALS.md in the repository wins">
          This repository has its own APPROVALS.md at the root of the default branch. Change it
          there; the settings below show what it says.
        </Notice>
      ) : null}
      <div className={`flex flex-col gap-4 ${editable ? '' : 'opacity-70'}`} inert={!editable}>
        <Panel
          variant="flush"
          title="Release MRs"
          description="Approve merge requests from develop, development or release/* into main, master or the default branch when every ticked condition holds."
        >
          <div className="flex flex-col gap-2">
            <Switch
              label="Approve release MRs"
              isSelected={config.release.enabled}
              onChange={(on) => change((next) => void (next.release.enabled = on))}
            />
            {RELEASE_CONDITIONS.map((condition) => (
              <Checkbox
                key={condition}
                label={conditionLabels[condition]}
                isSelected={config.release.conditions.includes(condition)}
                onChange={(on) => toggleCondition(condition, on)}
              />
            ))}
            <Checkbox
              label="Only during working hours"
              isSelected={Boolean(hours)}
              onChange={(on) =>
                change((next) => {
                  if (on)
                    next.release.hours = {
                      days: 'weekdays',
                      from: '09:00',
                      to: '17:00',
                      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
                    }
                  else delete next.release.hours
                })
              }
            />
            {hours ? (
              <div className="flex flex-wrap items-end gap-2 pl-6">
                <Segmented
                  aria-label="Days"
                  options={days}
                  value={hours.days}
                  onChange={(value) =>
                    change((next) => next.release.hours && (next.release.hours.days = value))
                  }
                />
                <TextField
                  label="From"
                  value={hours.from}
                  onChange={(value) =>
                    change((next) => next.release.hours && (next.release.hours.from = value))
                  }
                  className="w-24"
                />
                <TextField
                  label="To"
                  value={hours.to}
                  onChange={(value) =>
                    change((next) => next.release.hours && (next.release.hours.to = value))
                  }
                  className="w-24"
                />
                <TextField
                  label="Time zone"
                  value={hours.timeZone}
                  onChange={(value) =>
                    change((next) => next.release.hours && (next.release.hours.timeZone = value))
                  }
                  className="w-48"
                />
              </div>
            ) : null}
          </div>
        </Panel>
        <Panel
          variant="flush"
          title="Rules"
          description="Plain-language rules, one ## section each. After a review, the AI approves only a clear match; when unsure it does not approve. Sections whose heading starts with Never forbid."
        >
          <div className="flex flex-col gap-2">
            <Switch
              label="Approve by rules"
              isSelected={config.rules.enabled}
              onChange={(on) => change((next) => void (next.rules.enabled = on))}
            />
            <Checkbox
              label="Approve all merge requests without checking rules or review findings"
              isSelected={Boolean(config.rules.approveAll)}
              onChange={(on) =>
                change((next) => {
                  next.rules.approveAll = on
                  if (on) next.rules.enabled = true
                })
              }
            />
            {config.rules.approveAll ? (
              <Notice tone="warning" title="All checks skipped">
                Every non-draft merge request in this repository will be approved automatically on
                open, push, or review without running AI rule checks, blocked path checks, or
                waiting for clean reviews.
              </Notice>
            ) : (
              <>
                <div className="flex flex-wrap gap-1.5">
                  {data.templates.map((template) => (
                    <Button
                      key={template.id}
                      variant="secondary"
                      size="sm"
                      onPress={() =>
                        change(
                          (next) => void (next.rules.text = addTemplate(next.rules.text, template)),
                        )
                      }
                    >
                      + {template.title}
                    </Button>
                  ))}
                </div>
                <TextField
                  label="Rules"
                  value={config.rules.text}
                  onChange={(value) => change((next) => void (next.rules.text = value))}
                  multiline
                  rows={10}
                  mono
                  placeholder={'## Docs only\nApprove when the MR only changes Markdown files.'}
                />
                <RulesCheck
                  rules={config.rules}
                  editable={editable}
                  onChange={(text) => change((next) => void (next.rules.text = text))}
                />
              </>
            )}
          </div>
        </Panel>
        <Panel
          variant="flush"
          title="Blocked paths"
          description="Merge requests touching these paths are never approved automatically."
          actions={
            <Button
              variant="ghost"
              size="sm"
              onPress={() => change((next) => void (next.blocked = [...data.defaultBlocked]))}
            >
              Reset to defaults
            </Button>
          }
        >
          <TagInput
            label="Blocked path globs"
            hideLabel
            values={config.blocked}
            onChange={(values) => change((next) => void (next.blocked = values))}
            placeholder="**/CODEOWNERS"
          />
        </Panel>
        <p className="text-xs text-muted">
          Never approved, whatever the rules say: MRs by bots (Holtkeeper included), changes to
          APPROVALS.md, and a push after the approval, which takes it back and checks again. Open
          findings and blocked paths always block rule approvals, while for release MRs they follow
          the ticked conditions.
        </p>
        {editable ? (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              isDisabled={
                !dirty || save.isPending || blockingRulesProblems(config.rules).length > 0
              }
              onPress={() =>
                save.mutate(
                  { config, expectedVersion: data.virtual?.version ?? 0 },
                  {
                    onSuccess: () => {
                      setDraft(undefined)
                      notify.success('Saved')
                    },
                    onError: (error) => notify.error('Not saved', messageOf(error)),
                  },
                )
              }
            >
              Save
            </Button>
            <Button variant="ghost" isDisabled={!dirty} onPress={() => setDraft(undefined)}>
              Discard
            </Button>
          </div>
        ) : null}
      </div>
      {data.canManage ? (
        <Switch
          label="Hide the “Set up auto-approve” note on release MRs"
          isSelected={data.bannerHidden}
          isDisabled={banner.isPending}
          onChange={(hidden) =>
            banner.mutate(hidden, {
              onError: (error) => notify.error('Not saved', messageOf(error)),
            })
          }
        />
      ) : null}
      <DryRun view={data} />
    </div>
  )
}
