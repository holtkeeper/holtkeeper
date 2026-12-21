import { rootPrincipal } from '@holtkeeper/access'
import {
  type CheckedCondition,
  type HardGuard,
  type WorkingHours,
  approvalRules,
  blockedHits,
  checkRelease,
  guardReason,
  hardGuard,
  hoursText,
  rulesProblemText,
  rulesProblems,
} from '@holtkeeper/approvals'
import type { GitForge, MergeRequest, RepoRef } from '@holtkeeper/forge'
import {
  APPROVAL_BANNER_MARKER,
  APPROVAL_MARKER,
  type ApprovalNoteCondition,
  type AutoApproveInput,
  type BannerState,
  type NoteButton,
  type ReleaseCheck,
  type ReviewAnalyzerDeps,
  type ReviewMessages,
  approvalBanner,
  approvalBannerState,
  approvalNote,
  bannerStateOf,
  matchApprovalRules,
  openFindingsOf,
  releaseStatusNote,
  revokedApprovalNote,
  upsertMarkedNote,
} from '@holtkeeper/review'
import { signAction } from '@holtkeeper/review-ui'
import type { ApprovalDecision, ApprovalOutcome } from '@holtkeeper/store'
import { webUrl } from '@holtkeeper/web-paths'

import {
  bannerHidden,
  bannerMergeRequests,
  effectiveApprovals,
  isConfigured,
  rememberBannerMergeRequest,
} from './approvals.ts'
import { appendAudit } from './audit.ts'
import { type ServerDeps, repoKey } from './context.ts'
import { readFindings } from './findings.ts'
import {
  actionLink,
  cardBannerUrl,
  publicUrlOfConfig,
  repoTabUrl,
  signingSecretOf,
  stateChip,
  staticButton,
} from './review-actions.ts'
import { serverReviewMessages } from './review-gate.ts'
import { isBotAuthor } from './review-intro.ts'
import { quietFor } from './review-mode.ts'

const ACTOR = { id: 'auto-approve', name: 'auto-approve', provider: 'system' }

type Deps = Pick<
  ServerDeps,
  'store' | 'config' | 'vault' | 'now' | 'analyses' | 'onBackground' | 'automaticAgentFor'
>

const forgeOf = (deps: Pick<ServerDeps, 'config'>, repo: RepoRef): GitForge | undefined => {
  try {
    return deps.config.forges[repo.forge]?.create()
  } catch {
    return undefined
  }
}

/**
 * Open critical vulnerabilities of `repo` from its newest audit (allowlisted ones left out);
 * `undefined` when the repository has no audit yet.
 */
export async function criticalVulnerabilitiesOf(
  deps: Pick<ServerDeps, 'store' | 'config' | 'analyses' | 'now'>,
  repo: RepoRef,
): Promise<number | undefined> {
  const audits = await deps.store.analyses.latestHeads({ repo, kind: 'audit' })
  if (!audits.length) return undefined
  const { groups } = await readFindings(
    {
      config: deps.config,
      store: deps.store,
      kinds: new Map(deps.analyses.map((kind) => [kind.kind, kind])),
      today: deps.now().toISOString().slice(0, 10),
    },
    rootPrincipal('system', 'auto-approve'),
    { repos: [repoKey(repo)] },
  )
  return groups.filter((group) => group.severity === 'critical' && group.status !== 'allowlisted')
    .length
}

/** The buttons of the approval note: Revoke approval (signed link) and Edit approval rules. */
async function approvalButtons(
  deps: Deps,
  repo: RepoRef,
  mergeRequest: number,
  messages: ReviewMessages,
  revoke: boolean,
): Promise<NoteButton[]> {
  const publicUrl = publicUrlOfConfig(deps)
  if (!publicUrl) return []
  const secret = revoke ? await signingSecretOf(deps) : undefined
  const edit = staticButton(
    publicUrl,
    'edit-approval-rules',
    repoTabUrl(publicUrl, repo, 'auto-approve'),
  )
  if (!secret) return [edit]
  const token = signAction(secret, {
    forge: repo.forge,
    repo: repo.path,
    mr: mergeRequest,
    action: 'unapprove',
    issuedAt: deps.now().getTime(),
  })
  return [staticButton(publicUrl, 'revoke-approval', webUrl(publicUrl, `/act/${token}`)), edit]
}

const decisionOf = (
  deps: Deps,
  repo: RepoRef,
  mr: MergeRequest & { headSha: string },
  fields: Pick<ApprovalDecision, 'kind' | 'outcome' | 'reason'> &
    Partial<Pick<ApprovalDecision, 'rule' | 'conditions'>>,
): ApprovalDecision => ({
  id: crypto.randomUUID(),
  repo: repoKey(repo),
  mergeRequest: mr.id,
  title: mr.title,
  author: mr.author,
  webUrl: mr.webUrl,
  head: mr.headSha,
  at: deps.now().toISOString(),
  ...fields,
})

const audited = (deps: Deps, decision: ApprovalDecision, action: string) =>
  appendAudit(deps.store, {
    at: decision.at,
    actor: ACTOR,
    via: 'api',
    action,
    target: { type: 'merge-request', id: String(decision.mergeRequest), repo: decision.repo },
    outcome: 'ok',
    details: {
      kind: decision.kind,
      ...(decision.rule && { rule: decision.rule }),
      reason: decision.reason,
      head: decision.head,
    },
  })

const failedConditions = (conditions: readonly CheckedCondition[]) =>
  conditions
    .filter((condition) => !condition.ok)
    .map((condition) => condition.id)
    .join(', ')

const noteConditions = (
  input: Extract<AutoApproveInput, { kind: 'release' }>,
  conditions: readonly CheckedCondition[],
): ApprovalNoteCondition[] => {
  const findings = input.overview.mergeRequests.reduce((sum, item) => sum + item.openFindings, 0)
  return [
    { id: 'release', source: input.overview.source, target: input.overview.target },
    ...conditions.flatMap((condition): ApprovalNoteCondition[] =>
      condition.id === 'reviewed'
        ? [{ id: 'reviewed', count: input.overview.mergeRequests.length, findings }]
        : condition.id === 'findings' && conditions.some((each) => each.id === 'reviewed')
          ? []
          : [{ id: condition.id }],
    ),
  ]
}

function releaseChecks(input: {
  overview: Extract<AutoApproveInput, { kind: 'release' }>['overview']
  conditions: readonly CheckedCondition[]
  hours?: WorkingHours
  guard: HardGuard | undefined
  unchecked: readonly string[]
  openFindings: number
  blockedPaths: readonly string[]
}): ReleaseCheck[] {
  const { overview, conditions, hours, guard, unchecked, openFindings, blockedPaths } = input
  const reviewed = overview.mergeRequests.filter((item) => item.reviewed).length
  const total = overview.mergeRequests.length
  const checks: ReleaseCheck[] = [
    { id: 'release', source: overview.source, target: overview.target, status: 'ok' },
    ...conditions.map((condition): ReleaseCheck => {
      switch (condition.id) {
        case 'pipeline':
          return {
            id: 'pipeline',
            status:
              overview.pipeline === 'success'
                ? 'ok'
                : overview.pipeline === 'failed'
                  ? 'failed'
                  : 'pending',
          }
        case 'reviewed':
          return {
            id: 'reviewed',
            status: condition.ok ? 'ok' : 'failed',
            reviewed,
            count: total,
            findings: openFindings,
          }
        case 'findings':
          return {
            id: 'findings',
            status: condition.ok ? 'ok' : 'failed',
            count: openFindings,
          }
        case 'vulnerabilities':
          return {
            id: 'vulnerabilities',
            status: condition.ok ? 'ok' : 'failed',
            ...(overview.criticalVulnerabilities !== undefined && {
              count: overview.criticalVulnerabilities,
            }),
          }
        case 'paths':
          return {
            id: 'paths',
            status: condition.ok ? 'ok' : 'failed',
            paths: [...blockedPaths],
          }
        default:
          return {
            id: 'hours',
            status: condition.ok ? 'ok' : 'pending',
            hours: hours ? `${hoursText(hours)} ${hours.timeZone}` : '',
          }
      }
    }),
  ]
  if (guard === 'bot-author' || guard === 'approvals-file')
    checks.push({ id: 'guard', status: 'failed', guard })
  if (unchecked.length) checks.push({ id: 'unchecked', status: 'failed', parts: [...unchecked] })
  return checks
}

export interface CheckApprovalResult {
  status: 'approved' | 'already-approved' | 'revoked' | 'declined' | 'not-configured' | 'error'
  reason: string
  rule?: string
}

/**
 * Approves `mr` through the forge at its head, posts or edits the approval note and records the
 * decision; a refused approval is recorded as declined instead.
 */
async function approve(
  deps: Deps,
  forge: GitForge,
  input: Pick<AutoApproveInput, 'repo' | 'mergeRequest' | 'messages' | 'log'>,
  decision: Omit<ApprovalDecision, 'outcome'>,
  note: { conditions: ApprovalNoteCondition[]; virtual: boolean },
): Promise<CheckApprovalResult> {
  const { repo, mergeRequest: mr, messages } = input
  if (!forge.approveMergeRequest) {
    const reason = 'The forge cannot approve merge requests.'
    await deps.store.approvals.record({ ...decision, outcome: 'declined', reason })
    return { status: 'declined', reason, ...(decision.rule && { rule: decision.rule }) }
  }
  try {
    await forge.approveMergeRequest(repo.path, mr.id, { sha: mr.headSha })
  } catch (error) {
    const reason = `The forge refused the approval: ${error instanceof Error ? error.message : String(error)}`
    await deps.store.approvals.record({ ...decision, outcome: 'declined', reason })
    return { status: 'declined', reason, ...(decision.rule && { rule: decision.rule }) }
  }
  const approved: ApprovalDecision = { ...decision, outcome: 'approved' }
  await deps.store.approvals.record(approved)
  await audited(deps, approved, 'approvals.approve')
  const bot = deps.config.jobs.botUsernames?.[repo.forge]
  const fileUrl = approvalsFileUrl(deps, forge, repo, note.virtual)
  await upsertMarkedNote(
    forge,
    repo.path,
    mr.id,
    approvalNote({
      rule: decision.rule ?? '',
      virtual: note.virtual,
      ...(fileUrl && { fileUrl }),
      conditions: note.conditions,
      buttons: await approvalButtons(deps, repo, mr.id, messages, true),
      messages,
      ...(publicUrlOfConfig(deps) && {
        chip: stateChip(
          publicUrlOfConfig(deps) ?? '',
          'approved',
          fileUrl ?? repoTabUrl(publicUrlOfConfig(deps) ?? '', repo, 'auto-approve'),
          messages,
        ),
      }),
    }),
    APPROVAL_MARKER,
    bot,
  ).catch((error: unknown) =>
    input.log?.(
      `approval note not posted: ${error instanceof Error ? error.message : String(error)}`,
    ),
  )
  return {
    status: 'approved',
    reason: decision.reason,
    ...(decision.rule && { rule: decision.rule }),
  }
}

/** Where the APPROVALS.md of `repo` is read: the rules page for the virtual one, else the forge file. */
function approvalsFileUrl(
  deps: Deps,
  forge: GitForge,
  repo: RepoRef,
  virtual: boolean,
): string | undefined {
  const publicUrl = publicUrlOfConfig(deps)
  if (virtual) return publicUrl ? repoTabUrl(publicUrl, repo, 'auto-approve') : undefined
  return forge.fileWebUrl?.(repo.path, 'APPROVALS.md', 'HEAD')
}

/**
 * Posts the "Set up auto-approve" banner on a release merge request when it is due: the violet card
 * with Set up auto-approve drawn inside, linked to the Auto-approve tab, and, with a signing
 * secret, the signed Hide button. The merge request is remembered, so hiding the banner or setting
 * auto-approve up edits it (`syncApprovalBanners`).
 */
async function postBanner(deps: Deps, forge: GitForge, input: AutoApproveInput): Promise<void> {
  const { repo, mergeRequest: mr, messages } = input
  if (await bannerHidden(deps, repo)) return
  const publicUrl = publicUrlOfConfig(deps)
  if (!publicUrl) return
  const setUp = repoTabUrl(publicUrl, repo, 'auto-approve')
  const secret = await signingSecretOf(deps)
  const hide = secret
    ? [
        staticButton(
          publicUrl,
          'hide-banner',
          actionLink({
            publicUrl,
            secret,
            repo,
            mergeRequest: mr.id,
            action: 'hide-banner',
            issuedAt: deps.now().getTime(),
          }),
        ),
      ]
    : []
  const bot = deps.config.jobs.botUsernames?.[repo.forge]
  const discussions = (await forge.listDiscussions?.(repo.path, mr.id).catch(() => [])) ?? []
  const existing = discussions
    .flatMap((discussion) => discussion.notes)
    .find(
      (note) =>
        note.body.includes(APPROVAL_BANNER_MARKER) && (bot === undefined || note.author === bot),
    )
  if (existing && bannerStateOf(existing.body)) return
  await upsertMarkedNote(
    forge,
    repo.path,
    mr.id,
    approvalBanner({
      buttons: hide,
      messages,
      card: cardBannerUrl(publicUrl, messages.locale, 'auto-approve'),
      cardUrl: setUp,
    }),
    APPROVAL_BANNER_MARKER,
    bot,
  )
  await rememberBannerMergeRequest(deps, repo, mr.id)
}

/**
 * Edits the "Set up auto-approve" banner of every release merge request of `repo` that got one
 * (and of `mergeRequest`, when given) to `state`: "Suggestion hidden" with Set up auto-approve, or
 * "Auto-approve on" with Edit approval rules. A banner already in that state stays; a set-up
 * banner is not turned back to hidden. Failures are ignored. Returns whether a banner already
 * showed `state`.
 */
export async function syncApprovalBanners(
  deps: Pick<ServerDeps, 'store' | 'config'> &
    Partial<Pick<ServerDeps, 'now' | 'automaticAgentFor' | 'onBackground'>>,
  repo: RepoRef,
  state: BannerState,
  mergeRequest?: number,
): Promise<boolean> {
  const forge = forgeOf(deps, repo)
  if (!forge?.listDiscussions || !forge.updateMergeRequestNote) return false
  const bot = deps.config.jobs.botUsernames?.[repo.forge]
  const publicUrl = publicUrlOfConfig(deps)
  const known = await bannerMergeRequests(deps, repo)
  const targets = [...new Set([...(mergeRequest ? [mergeRequest] : []), ...known])]
  let already = false
  for (const iid of targets) {
    const discussions = await forge.listDiscussions(repo.path, iid).catch(() => [])
    const banner = discussions
      .flatMap((discussion) => discussion.notes)
      .find(
        (note) =>
          note.body.includes(APPROVAL_BANNER_MARKER) && (bot === undefined || note.author === bot),
      )
    if (!banner || typeof banner.id !== 'number') continue
    const current = bannerStateOf(banner.body)
    if (current === state || (current === 'set-up' && state === 'hidden')) {
      if (iid === mergeRequest) already = true
      continue
    }
    const mr = await forge.getMergeRequest?.(repo.path, iid).catch(() => undefined)
    if (iid !== mergeRequest && mr?.state !== undefined && mr.state !== 'open') continue
    const messages = await serverReviewMessages(deps, repo, mr?.description ?? '')
    const rules = publicUrl ? repoTabUrl(publicUrl, repo, 'auto-approve') : undefined
    const body = approvalBannerState({
      state,
      messages,
      ...(publicUrl &&
        rules && {
          chip: stateChip(
            publicUrl,
            state === 'hidden' ? 'banner-hidden' : 'auto-approve-on',
            rules,
            messages,
          ),
          buttons: [
            staticButton(
              publicUrl,
              state === 'hidden' ? 'set-up-auto-approve' : 'edit-approval-rules',
              rules,
            ),
          ],
        }),
    })
    await forge.updateMergeRequestNote(repo.path, iid, banner.id, body).catch(() => undefined)
  }
  return already
}

/**
 * The review analyzer's `autoApprove`: reads the repository's APPROVALS.md (a real root file wins
 * over the virtual one), applies the built-in guards (bot author including Holtkeeper, a change to
 * the root APPROVALS.md, blocked paths, open findings), then the release conditions for release
 * merge requests or the plain-language rules (one AI check, unsure declines) for reviewed ones.
 * Approves through the forge only while the matching switch is on; otherwise records
 * `would-approve` for the dry run. Every decision is recorded; nothing is decided again for a
 * head whose approval was revoked. Unconfigured repositories get the "Set up auto-approve" banner on
 * release merge requests until a maintainer hides it, except in quiet repositories (reviewed only
 * when asked with nothing offered), where the banner is never posted.
 */
export function autoApproveFor(deps: Deps): NonNullable<ReviewAnalyzerDeps['autoApprove']> {
  return async (input) => {
    const { repo, mergeRequest: mr } = input
    const forge = forgeOf(deps, repo)
    if (!forge) return
    const approvals = await effectiveApprovals(deps, repo)
    if (approvals.unreadable) {
      input.log?.('auto-approve skipped: the repository APPROVALS.md could not be read')
      return
    }
    const { config } = approvals
    const rules = approvalRules(config.rules.text)
    const approveAll = Boolean(config.rules.approveAll)
    if (input.kind === 'review' && !rules.length && !config.rules.enabled && !approveAll) return
    const earlier = await deps.store.approvals.decisions({
      repo: repoKey(repo),
      mergeRequest: mr.id,
      limit: 1,
    })
    const last = earlier[0]
    if (last?.head === mr.headSha && (last.outcome === 'revoked' || last.outcome === 'approved'))
      return
    const bot = deps.config.jobs.botUsernames?.[repo.forge]
    const askedOnly = Boolean(await quietFor(deps, repo))
    const botAuthored = isBotAuthor(mr.author, bot)
    const virtual = approvals.source === 'virtual'
    const record = (
      fields: Pick<ApprovalDecision, 'kind' | 'reason'> & {
        outcome: Exclude<ApprovalOutcome, 'approved' | 'revoked'>
      } & Partial<Pick<ApprovalDecision, 'rule' | 'conditions'>>,
    ) => deps.store.approvals.record(decisionOf(deps, repo, mr, fields))

    if (input.kind === 'release') {
      const { overview } = input
      const blockedPaths = blockedHits(overview.paths, config.blocked)
      const bannerFacts =
        overview.mergeRequests.length > 0 &&
        overview.mergeRequests.every((item) => item.reviewed) &&
        overview.pipeline === 'success' &&
        blockedPaths.length === 0
      if (!isConfigured(approvals) && !askedOnly && bannerFacts)
        await postBanner(deps, forge, input).catch((error: unknown) =>
          input.log?.(
            `banner not posted: ${error instanceof Error ? error.message : String(error)}`,
          ),
        )
      if (isConfigured(approvals))
        await syncApprovalBanners(deps, repo, 'set-up', mr.id).catch((error: unknown) =>
          input.log?.(
            `banner not updated: ${error instanceof Error ? error.message : String(error)}`,
          ),
        )
      const openFindings = overview.mergeRequests.reduce((sum, item) => sum + item.openFindings, 0)
      const ticked = new Set(config.release.conditions)
      const guardFacts = {
        botAuthored,
        openFindings: ticked.has('findings') ? openFindings : 0,
        blockedPaths: ticked.has('paths') ? blockedPaths : [],
        paths: overview.paths,
      }
      const guard = hardGuard(guardFacts)
      const check = checkRelease(
        config.release,
        {
          pipelinePassed: overview.pipeline === 'success',
          mergeRequests: overview.mergeRequests.length,
          reviewed: overview.mergeRequests.filter((item) => item.reviewed).length,
          openFindings,
          criticalVulnerabilities: overview.criticalVulnerabilities,
          blockedPaths,
        },
        deps.now(),
      )
      const relevantUnchecked = (overview.unchecked ?? []).filter(
        (part) =>
          part === 'paths' ||
          (part === 'mergeRequests' && (ticked.has('reviewed') || ticked.has('findings'))) ||
          (part === 'findings' && ticked.has('findings')),
      )
      const rule = input.messages.t('approve.releaseRule')
      const base = { kind: 'release' as const, rule, conditions: check.conditions }
      const decline = async (reason: string) => {
        await record({ ...base, outcome: 'declined', reason })
        if (!config.release.enabled) return
        const checks = releaseChecks({
          overview,
          conditions: check.conditions,
          ...(config.release.hours && { hours: config.release.hours }),
          guard,
          unchecked: relevantUnchecked,
          openFindings,
          blockedPaths,
        })
        const state = checks.some((each) => each.status === 'failed') ? 'blocked' : 'waiting'
        const fileUrl = approvalsFileUrl(deps, forge, repo, virtual)
        await upsertMarkedNote(
          forge,
          repo.path,
          mr.id,
          releaseStatusNote({
            state,
            rule,
            virtual,
            ...(fileUrl && { fileUrl }),
            checks,
            buttons: await approvalButtons(deps, repo, mr.id, input.messages, false),
            messages: input.messages,
          }),
          APPROVAL_MARKER,
          bot,
        ).catch((error: unknown) =>
          input.log?.(
            `status note not posted: ${error instanceof Error ? error.message : String(error)}`,
          ),
        )
      }
      if (guard) return decline(guardReason(guard, guardFacts))
      if (relevantUnchecked.length)
        return decline(`Could not check: ${relevantUnchecked.join(', ')}.`)
      if (!check.ok) return decline(`Conditions not met: ${failedConditions(check.conditions)}.`)
      if (!config.release.enabled)
        return record({
          ...base,
          outcome: 'would-approve',
          reason: 'Every release condition holds.',
        })
      await approve(
        deps,
        forge,
        input,
        {
          ...decisionOf(deps, repo, mr, {
            ...base,
            outcome: 'approved',
            reason: 'Every release condition holds.',
          }),
        },
        { conditions: noteConditions(input, check.conditions), virtual },
      )
      return
    }

    await evaluateRuleApproval(deps, forge, approvals, {
      repo,
      mergeRequest: mr,
      messages: input.messages,
      review: { verdict: input.data.verdict, summary: input.data.summary },
      ...(input.agent && { agent: input.agent }),
      ...(input.dir && { dir: input.dir }),
      usage: input.usage,
      ...(input.log && { log: input.log }),
      ...(input.signal && { signal: input.signal }),
    })
  }
}

async function evaluateRuleApproval(
  deps: Deps,
  forge: GitForge,
  approvals: Awaited<ReturnType<typeof effectiveApprovals>>,
  input: {
    repo: RepoRef
    mergeRequest: MergeRequest & { headSha: string }
    messages: ReviewMessages
    review?: { verdict: string; summary: string }
    agent?: NonNullable<Extract<AutoApproveInput, { kind: 'review' }>['agent']>
    dir?: string
    usage: { turns: number }
    log?: (line: string) => void
    signal?: AbortSignal
    requireReviewClean?: boolean
  },
): Promise<CheckApprovalResult> {
  const { repo, mergeRequest: mr } = input
  const { config } = approvals
  const rules = approvalRules(config.rules.text)
  const approveAll = Boolean(config.rules.approveAll)
  const bot = deps.config.jobs.botUsernames?.[repo.forge]
  const botAuthored = isBotAuthor(mr.author ?? '', bot)
  const virtual = approvals.source === 'virtual'
  const record = async (
    fields: Pick<ApprovalDecision, 'kind' | 'reason'> & {
      outcome: Exclude<ApprovalOutcome, 'approved' | 'revoked'>
    } & Partial<Pick<ApprovalDecision, 'rule' | 'conditions'>>,
  ): Promise<CheckApprovalResult> => {
    await deps.store.approvals.record(decisionOf(deps, repo, mr, fields))
    return {
      status: 'declined',
      reason: fields.reason,
      ...(fields.rule && { rule: fields.rule }),
    }
  }

  if (approveAll) {
    const reason = 'Approve all merge requests is enabled.'
    const rule = 'All merge requests'
    const base = { kind: 'rule' as const, rule }
    if (!config.rules.enabled) {
      await record({ ...base, outcome: 'would-approve', reason })
      return { status: 'declined', reason: 'Auto-approve by rules is turned off.', rule }
    }
    return approve(
      deps,
      forge,
      input,
      decisionOf(deps, repo, mr, { ...base, outcome: 'approved', reason }),
      { conditions: [{ id: 'rule', reason }], virtual },
    )
  }

  if (!rules.length)
    return record({
      kind: 'rule',
      outcome: 'declined',
      reason: `No rules found in APPROVALS.md. ${rulesProblems(config.rules.text).map(rulesProblemText).join(' ')}`,
    })
  const diff = await forge.getMergeRequestDiff?.(repo.path, mr.id).catch(() => undefined)
  const files = diff?.files ?? []
  const paths = [...new Set(files.flatMap((file) => [file.oldPath, file.newPath]).filter(Boolean))]
  const blockedPaths = blockedHits(paths, config.blocked)
  const openFindings = await openFindingsOf(forge, repo.path, mr.id, bot).catch(() => 1)
  const guardFacts = { botAuthored, openFindings, blockedPaths, paths }
  const guard = hardGuard(guardFacts)
  if (guard)
    return record({ kind: 'rule', outcome: 'declined', reason: guardReason(guard, guardFacts) })
  if (!diff)
    return record({ kind: 'rule', outcome: 'declined', reason: 'The diff could not be read.' })
  if (input.requireReviewClean !== false && input.review && input.review.verdict !== 'looks-good')
    return record({
      kind: 'rule',
      outcome: 'declined',
      reason: 'The review did not come back clean.',
    })
  const agent = input.agent ?? (await deps.automaticAgentFor?.(repo, 'agent:auto-approve'))
  if (!agent)
    return record({
      kind: 'rule',
      outcome: 'declined',
      reason: 'No AI provider to check the rules.',
    })
  const match = await matchApprovalRules({
    agent,
    rules,
    mergeRequest: { title: mr.title, description: mr.description },
    files,
    review: {
      verdict: input.review?.verdict ?? 'looks-good',
      summary: input.review?.summary ?? 'No open findings.',
      findings: openFindings,
    },
    usage: input.usage,
    ...(input.dir && { dir: input.dir }),
    ...(input.log && { log: input.log }),
    ...(input.signal && { signal: input.signal }),
  })
  const base = { kind: 'rule' as const, ...(match.rule && { rule: match.rule }) }
  if (!match.approve) return record({ ...base, outcome: 'declined', reason: match.reason })
  if (!config.rules.enabled) {
    await record({ ...base, outcome: 'would-approve', reason: match.reason })
    return { status: 'declined', reason: 'Auto-approve by rules is turned off.', ...base }
  }
  return approve(
    deps,
    forge,
    input,
    decisionOf(deps, repo, mr, { ...base, outcome: 'approved', reason: match.reason }),
    {
      conditions: [
        { id: 'reviewClean' },
        { id: 'notBot' },
        { id: 'paths' },
        { id: 'rule', reason: match.reason },
      ],
      virtual,
    },
  )
}

/**
 * Checks whether `mergeRequest` of `repo` can be approved right now under the repository's
 * APPROVALS.md rules (used by `/holtkeeper approve`, after dismissing a finding, and on MR
 * open/update when `approveAll` is on).
 */
export async function checkMergeRequestApproval(
  deps: Deps,
  repo: RepoRef,
  mergeRequest: number,
  options: { allowRevoked?: boolean; onlyApproveAll?: boolean } = {},
): Promise<CheckApprovalResult> {
  const forge = forgeOf(deps, repo)
  if (!forge?.getMergeRequest)
    return { status: 'error', reason: 'The forge is not available for this repository.' }
  const approvals = await effectiveApprovals(deps, repo)
  if (approvals.unreadable)
    return { status: 'error', reason: 'The repository APPROVALS.md could not be read.' }
  const { config } = approvals
  const approveAll = Boolean(config.rules.approveAll)
  if (options.onlyApproveAll && (!config.rules.enabled || !approveAll))
    return { status: 'not-configured', reason: 'Approve all is not enabled.' }
  const rules = approvalRules(config.rules.text)
  if (!config.rules.enabled)
    return { status: 'not-configured', reason: 'Auto-approve by rules is turned off.' }
  if (!approveAll && !rules.length)
    return {
      status: 'not-configured',
      reason: `No rules found in APPROVALS.md. ${rulesProblems(config.rules.text).map(rulesProblemText).join(' ')}`,
    }
  const mr = await forge.getMergeRequest(repo.path, mergeRequest).catch(() => undefined)
  if (!mr || !mr.headSha)
    return { status: 'error', reason: 'Could not load the merge request or its head commit.' }
  if (mr.draft) return { status: 'declined', reason: 'Draft merge requests are not approved.' }
  if (mr.state && mr.state !== 'open')
    return { status: 'declined', reason: `Merge request is ${mr.state}.` }
  const earlier = await deps.store.approvals.decisions({
    repo: repoKey(repo),
    mergeRequest: mr.id,
    limit: 1,
  })
  const last = earlier[0]
  if (last?.head === mr.headSha) {
    if (last.outcome === 'approved')
      return {
        status: 'already-approved',
        reason: 'This commit was already approved by Holtkeeper.',
        ...(last.rule && { rule: last.rule }),
      }
    if (last.outcome === 'revoked' && !options.allowRevoked)
      return { status: 'revoked', reason: 'Approval for this commit was revoked.' }
  }
  const messages = await serverReviewMessages(deps, repo, mr.description ?? '')
  return evaluateRuleApproval(deps, forge, approvals, {
    repo,
    mergeRequest: { ...mr, headSha: mr.headSha },
    messages,
    usage: { turns: 0 },
    requireReviewClean: false,
  })
}

/** `HH:MM UTC` of `date`. */
const clockOf = (date: Date) => `${date.toISOString().slice(11, 16)} UTC`

/**
 * Takes back Holtkeeper's approval of merge request `mergeRequest` when its newest decision is an
 * approval, at another head than `only.head` and made no later than `only.approvedBy` (epoch
 * milliseconds; a link issued for an earlier approval cannot take back a newer one): unapproves through the forge, replaces the
 * approval note and records `revoked`. Returns whether it revoked.
 */
export async function revokeApproval(
  deps: Deps,
  repo: RepoRef,
  mergeRequest: number,
  why: 'push' | 'link',
  only: { head?: string; approvedBy?: number } = {},
): Promise<boolean> {
  const [last] = await deps.store.approvals.decisions({
    repo: repoKey(repo),
    mergeRequest,
    limit: 1,
  })
  if (last?.outcome !== 'approved') return false
  if (only.head !== undefined && last.head === only.head) return false
  if (only.approvedBy !== undefined && Date.parse(last.at) > only.approvedBy) return false
  const forge = forgeOf(deps, repo)
  if (!forge?.unapproveMergeRequest) return false
  await forge.unapproveMergeRequest(repo.path, mergeRequest)
  const revoked: ApprovalDecision = {
    ...last,
    id: crypto.randomUUID(),
    outcome: 'revoked',
    reason:
      why === 'push'
        ? 'New commits arrived after the approval.'
        : 'Revoked from the link in the approval note.',
    at: deps.now().toISOString(),
  }
  await deps.store.approvals.record(revoked)
  await audited(deps, revoked, 'approvals.revoke')
  const mr = await forge.getMergeRequest?.(repo.path, mergeRequest).catch(() => undefined)
  const messages = await serverReviewMessages(deps, repo, mr?.description ?? '')
  await upsertMarkedNote(
    forge,
    repo.path,
    mergeRequest,
    revokedApprovalNote({
      why,
      time: clockOf(deps.now()),
      buttons: await approvalButtons(deps, repo, mergeRequest, messages, false),
      messages,
      ...(publicUrlOfConfig(deps) && {
        chip: stateChip(
          publicUrlOfConfig(deps) ?? '',
          'revoked',
          repoTabUrl(publicUrlOfConfig(deps) ?? '', repo, 'auto-approve'),
          messages,
          deps.now().toISOString().slice(11, 16).replace(':', ''),
        ),
      }),
    }),
    APPROVAL_MARKER,
    deps.config.jobs.botUsernames?.[repo.forge],
  ).catch(() => undefined)
  return true
}
