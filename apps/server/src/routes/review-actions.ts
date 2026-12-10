import { kvMessageStore, resolveMessages } from '@holtkeeper/messages'
import {
  type ReviewData,
  type ReviewMessageKey,
  type ReviewMessages,
  commentFinding,
  countByGroup,
  dismissedFindingBody,
  englishReviewMessages,
  findingTitle,
  formatDuration,
  imageFindingsOf,
  isOurNote,
  imageStatsCells,
  isSummaryNote,
  localBoxes,
  markerOf,
  mcpToolCalls,
  noRulesBody,
  replaceActions,
  reviewCommand,
  reviewDataSchema,
  reviewMessageCatalog,
  reviewRef,
  ruleOfComment,
  stepDetailText,
  stepStateWords,
  strikeFinding,
  timeAreaDetail,
  timeAreaRows,
} from '@holtkeeper/review'
import {
  type Action,
  type ReviewState,
  type StepState,
  type TimeBand,
  actionPage,
  bannerBadge,
  buttonBadge,
  cardBadge,
  chipBadge,
  countButtonBadge,
  countersBadge,
  hintButtonBadge,
  releaseBadge,
  splitBadge,
  statusBadge,
  stepsBadge,
  timeBadge,
  verifyAction,
} from '@holtkeeper/review-ui'
import type { Job } from '@holtkeeper/store'
import { Hono } from 'hono'

import { setBannerHidden } from '../approvals.ts'
import { revokeApproval, syncApprovalBanners } from '../auto-approve.ts'
import { type Env, type ServerDeps, publicUrlOf } from '../context.ts'
import {
  BOT_NAME,
  BUTTONS,
  CHIPS,
  LOCALE,
  STATE_OF_CODE,
  actionSecret,
  dismissedBlock,
  isChip,
  opaqueId,
  verifyBadgeTarget,
  verifyCardToken,
  verifyReviewBadgeToken,
} from '../review-actions.ts'
import { cancelReview, requestReview, resumeReview, serverReviewMessages } from '../review-gate.ts'
import { reviewAnalyzerOf } from '../review-mode.ts'
import { addProposal } from '../review-proposals.ts'
import { repoRefOf } from '../review-rules.ts'
import { mcpToolNames } from '../tools/registry.ts'

const COUNTS_FILE = /^(\d{1,4})-(\d{1,4})(?:-(\d{1,4}))?(?:-(\d{1,4}))?\.svg$/
const RULE_LINE = /^Rule: (.+)$/m
const RELEASE_FILE = /^(\d{1,4})-(\d{1,4})-(\d{1,4})\.svg$/
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
const TAG = /^[\w.\-/@+]{1,64}$/
const ACTOR = 'review-link'

type ButtonSpec = (typeof BUTTONS)[keyof typeof BUTTONS] & { hint?: ReviewMessageKey }

/** The texts of the page an action link opens, by action. */
const PAGE_TEXTS: Record<
  Action,
  {
    label: ReviewMessageKey
    done: ReviewMessageKey
    doneDetail?: ReviewMessageKey
    already: ReviewMessageKey
  }
> = {
  review: {
    label: 'button.startReview',
    done: 'action.review.done',
    doneDetail: 'action.review.doneDetail',
    already: 'action.review.already',
  },
  dismiss: {
    label: 'finding.dismiss',
    done: 'action.dismiss.done',
    doneDetail: 'action.dismiss.doneDetail',
    already: 'action.dismiss.already',
  },
  cancel: {
    label: 'button.noAutoReview',
    done: 'action.cancel.done',
    doneDetail: 'action.cancel.doneDetail',
    already: 'action.cancel.already',
  },
  stop: {
    label: 'button.cancelReview',
    done: 'action.stop.done',
    doneDetail: 'action.cancel.doneDetail',
    already: 'action.stop.already',
  },
  resume: {
    label: 'button.turnBackOn',
    done: 'action.resume.done',
    doneDetail: 'action.resume.doneDetail',
    already: 'action.resume.already',
  },
  unapprove: {
    label: 'button.revokeApproval',
    done: 'action.unapprove.done',
    already: 'action.unapprove.already',
  },
  'hide-banner': {
    label: 'button.hideBanner',
    done: 'action.hideBanner.done',
    doneDetail: 'action.hideBanner.doneDetail',
    already: 'action.hideBanner.already',
  },
}

const isButton = (name: string): name is keyof typeof BUTTONS => Object.hasOwn(BUTTONS, name)

const RUNNING_STATES: Record<string, ReviewState> = {
  prepare: 'preparing',
  review: 'reviewing',
  cross: 'reviewing',
  verify: 'verifying',
  post: 'posting',
}

const runningState = (job: Job): ReviewState =>
  RUNNING_STATES[job.progress?.steps.find((step) => step.status === 'running')?.id ?? ''] ??
  'reviewing'

const stateOf = (job: Job | undefined): ReviewState =>
  !job
    ? 'starting'
    : job.status === 'running'
      ? job.progress?.steps.length
        ? runningState(job)
        : 'starting'
      : job.status === 'succeeded'
        ? 'done'
        : job.status === 'canceled'
          ? 'canceled'
          : job.status === 'queued'
            ? 'queued'
            : 'failed'

const TIME_FILE = /^(\d{1,4})-(quick|medium|long|split)\.svg$/

const isBand = (value: string): value is TimeBand =>
  value === 'quick' || value === 'medium' || value === 'long' || value === 'split'

const STATIC_CACHE = 'public, max-age=86400'
/** Images drawn from stored translations, which may still be missing on the first request. */
const TRANSLATED_CACHE = 'public, max-age=3600'
const NO_CACHE = 'no-cache, no-store, must-revalidate'
const STEPS_FILE = /^((?:[drpfcs](?:-\d{1,3}of\d{1,3}|-\d{1,4}f)?){5})(?:~(\d{1,3}))?\.svg$/
const STEP_BOX = /([drpfcs])(?:-(\d{1,3})of(\d{1,3})|-(\d{1,4})f)?/g

const svg = (body: string, cache: string) =>
  new Response(body, {
    headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': cache },
  })

/**
 * Public routes the bot's merge request comments link to, outside `/api` and without sign-in.
 * Images: `GET /badge/button/<name>.svg` (static buttons, English),
 * `GET /badge/chip/<locale>/<name>.svg` (state and tag chips; `revoked/<HHMM>.svg` with the
 * time), `GET /badge/steps/<locale>/<boxes>[~<minutes>].svg` (the step panel in the review
 * language; the state is in the path), `GET /badge/card/<locale>/<mcp-compact|auto-approve>.svg`
 * (catalog-only cards), `GET /badge/card/<mcp|no-rules|split>/<token>.svg` (cards and the "Where
 * the time goes" bar drawn from the stored review the signed token names; no user text travels in
 * the URL), `GET /badge/image/<locale>/<bytes>-<after>/<w>x<h>-<tw>x<th>/<format>-<suggested>.svg`
 * (the cards of an image finding), `GET /badge/time/<minutes>-<band>.svg`,
 * `GET /badge/counts/<must>-<should>-<suggestions>-<images>.svg`,
 * `GET /badge/release/<version>/<mrs>-<tasks>-<reviewed>.svg`, `GET /badge/tag/<tag>.svg`,
 * `GET /badge/review/<token>.svg` (live status of the merge request's newest review, or of the
 * review of the commit the token names; never cached; Starting while the job has no progress yet)
 * and `GET /badge/suggestions/<token>.svg` (open REVIEW.md suggestions, never cached). Routes kept
 * for notes posted by older versions: `/badge/hint/<locale>/<name>.svg`,
 * `/badge/steps/<boxes>.svg`, `/badge/tag/<locale>/<branch>/<tag>.svg`. Button labels are always
 * English; chips, steps and cards speak the review language from stored translations. Actions: `GET /act/<token>` shows a page that posts
 * the token (GET never acts) and `POST /act` runs it, answering `{ result: 'done' | 'already' }`:
 * `dismiss` resolves the finding's thread, replaces its buttons with the dismissed note, strikes
 * it in the summary and adds a REVIEW.md suggestion, once per finding; `review` requests a review
 * (`requestReview`, capped per merge request); `cancel` (No auto-review for this MR) and `stop`
 * (Cancel review) turn automatic review off for the merge request and cancel its running review
 * (`cancelReview`); `resume` turns it back on (`resumeReview`); `unapprove` takes back the
 * auto-approval (`revokeApproval`); `hide-banner` hides the auto-approve banner of the repository.
 * Tokens are signed with the server's action secret.
 */
/** Must fix and Should fix findings a finished review posted, image findings of a first review included. */
const findingCount = (data: ReviewData) => {
  const counts = countByGroup([
    ...data.comments.filter((each) => each.posted),
    ...(data.previousHead ? [] : imageFindingsOf(data.assets)),
  ])
  return counts.mustFix + counts.shouldFix
}

/** The step panel a `/badge/steps/…` file name describes, drawn in `messages`' words. */
const stepsSvg = (file: string, messages: ReviewMessages) => {
  const match = STEPS_FILE.exec(file)
  if (!match?.[1]) return undefined
  const codes = [...match[1].matchAll(STEP_BOX)]
  const steps = codes.map((box) => ({
    id: '',
    label: '',
    status: STATE_OF_CODE[box[1] ?? ''] ?? 'pending',
    ...(box[2]
      ? { detail: `${box[2]} of ${box[3]} parts` }
      : box[4]
        ? { detail: `${box[4]} ${box[4] === '1' ? 'finding' : 'findings'}` }
        : {}),
  }))
  const boxes = localBoxes([], undefined, messages).map((box, index) => {
    const step = steps[index]
    const state: StepState = step?.status ?? 'pending'
    return {
      label: box.label,
      state,
      ...(step?.detail && { detail: stepDetailText(step.detail, messages) }),
    }
  })
  const left = match[2]
    ? messages.t('progress.left', { time: formatDuration(Number(match[2]), messages) })
    : undefined
  return stepsBadge({
    steps: boxes,
    ...(left && { left }),
    words: stepStateWords(messages),
    title: messages.t('steps.title'),
  })
}

/** A number in a badge path; `0` means unknown. */
const pathNumber = (value: string | undefined) => Number(value ?? 0) || undefined
/** A word in a badge path; `_` means unknown. */
const pathWord = (value: string | undefined) => (value && value !== '_' ? value : undefined)
const toneOf = (count: number, color: 'red' | 'amber' | 'violet' | 'green') =>
  count ? color : ('neutral' as const)

export function reviewActionRoutes(deps: ServerDeps) {
  const { store, config, now } = deps
  const app = new Hono<Env>()
  const secretOf = actionSecret(deps)
  const { t } = englishReviewMessages

  app.get('/badge/dismiss.svg', () =>
    svg(buttonBadge({ label: t('finding.dismiss'), icon: 'dismiss' }), STATIC_CACHE),
  )

  app.get('/badge/button/:file', (c) => {
    const name = c.req.param('file').replace(/\.svg$/, '')
    if (!isButton(name)) return c.text('not found', 404)
    const { label, icon, tone } = BUTTONS[name]
    return svg(buttonBadge({ label: t(label), icon, tone }), STATIC_CACHE)
  })

  /** Stored review texts in `locale`, English while its translation is missing. */
  const messagesIn = (locale: string): Promise<ReviewMessages> =>
    locale === 'en' || !store.kv
      ? Promise.resolve(englishReviewMessages)
      : resolveMessages({ catalog: reviewMessageCatalog, locale, store: kvMessageStore(store.kv) })

  const hintButton = async (locale: string, name: string, bot?: string) => {
    if (!LOCALE.test(locale) || !isButton(name)) return undefined
    const spec: ButtonSpec = BUTTONS[name]
    if (!spec.hint) return undefined
    const messages = await messagesIn(locale)
    const hint = messages.t(spec.hint, { command: reviewCommand(bot) })
    return svg(
      hintButtonBadge({ label: t(spec.label), icon: spec.icon, tone: spec.tone, hint }),
      TRANSLATED_CACHE,
    )
  }

  app.get('/badge/hint/:locale/:file', async (c) => {
    const drawn = await hintButton(c.req.param('locale'), c.req.param('file').replace(/\.svg$/, ''))
    return drawn ?? c.text('not found', 404)
  })

  app.get('/badge/hint/:locale/:name/:file', async (c) => {
    const bot = c.req.param('file').replace(/\.svg$/, '')
    if (c.req.param('name') !== 'start-review' || !BOT_NAME.test(bot))
      return c.text('not found', 404)
    const drawn = await hintButton(c.req.param('locale'), 'start-review', bot)
    return drawn ?? c.text('not found', 404)
  })

  app.get('/badge/steps/:file', (c) => {
    const drawn = stepsSvg(c.req.param('file'), englishReviewMessages)
    return drawn ? svg(drawn, STATIC_CACHE) : c.text('not found', 404)
  })

  app.get('/badge/steps/:locale/:file', async (c) => {
    const locale = c.req.param('locale')
    if (!LOCALE.test(locale)) return c.text('not found', 404)
    const drawn = stepsSvg(c.req.param('file'), await messagesIn(locale))
    return drawn ? svg(drawn, TRANSLATED_CACHE) : c.text('not found', 404)
  })

  const chip = async (locale: string, name: string, time?: string) => {
    if (!LOCALE.test(locale) || !isChip(name)) return undefined
    if ((name === 'revoked') !== (time !== undefined)) return undefined
    if (time !== undefined && !/^(?:[01]\d|2[0-3])[0-5]\d$/.test(time)) return undefined
    const spec = CHIPS[name]
    const messages = await messagesIn(locale)
    const label = messages.t(spec.label, {
      time: time ? `${time.slice(0, 2)}:${time.slice(2)} UTC` : '',
    })
    return svg(chipBadge({ label, tone: spec.tone }), TRANSLATED_CACHE)
  }

  app.get('/badge/chip/:locale/:file', async (c) => {
    const drawn = await chip(c.req.param('locale'), c.req.param('file').replace(/\.svg$/, ''))
    return drawn ?? c.text('not found', 404)
  })

  app.get('/badge/chip/:locale/:name/:file', async (c) => {
    const drawn = await chip(
      c.req.param('locale'),
      c.req.param('name'),
      c.req.param('file').replace(/\.svg$/, ''),
    )
    return drawn ?? c.text('not found', 404)
  })

  app.get('/badge/image/:locale/:sizes/:dims/:file', async (c) => {
    const locale = c.req.param('locale')
    const sizes = /^(\d{1,10})-(\d{1,10})$/.exec(c.req.param('sizes'))
    const dims = /^(\d{1,5})x(\d{1,5})-(\d{1,5})x(\d{1,5})$/.exec(c.req.param('dims'))
    const formats = /^([a-z0-9]{1,8}|_)-([a-z0-9]{1,8}|_)\.svg$/.exec(c.req.param('file'))
    if (!LOCALE.test(locale) || !sizes || !dims || !formats) return c.text('not found', 404)
    const messages = await messagesIn(locale)
    const bytes = pathNumber(sizes[1]) ?? 0
    const after = pathNumber(sizes[2])
    const width = pathNumber(dims[1])
    const height = pathNumber(dims[2])
    const targetWidth = pathNumber(dims[3])
    const targetHeight = pathNumber(dims[4])
    const suggested = pathWord(formats[2])
    const cells = imageStatsCells(
      {
        bytes,
        ...(after && { after }),
        ...(width && height && { width, height }),
        ...(targetWidth && targetHeight && { targetWidth, targetHeight }),
        format: pathWord(formats[1]) ?? 'image',
        ...(suggested && { suggested }),
      },
      messages,
    )
    return svg(
      countersBadge({
        counters: cells.map((cell) => ({ label: cell.label, count: cell.value, tone: 'neutral' })),
        width: 520,
      }),
      TRANSLATED_CACHE,
    )
  })

  /** The newest stored review of the merge request a card token names, when it reviewed `head`. */
  const reviewOf = async (
    repo: { forge: string; path: string },
    mergeRequest: number,
    head: string,
  ) => {
    const heads = await store.analyses.heads({ repo, kind: 'review', limit: 100 })
    for (const each of heads
      .filter((record) => record.ref === reviewRef(mergeRequest))
      .slice(0, 5)) {
      // oxlint-disable-next-line no-await-in-loop -- the newest few records of one merge request
      const record = await store.analyses.get(each.id)
      const data = reviewDataSchema.safeParse(record?.data)
      if (data.success && data.data.head === head) return data.data
    }
    return undefined
  }

  app.get('/badge/card/:kind/:file', async (c) => {
    const kind = c.req.param('kind')
    const file = c.req.param('file').replace(/\.svg$/, '')
    if (kind !== 'mcp' && kind !== 'no-rules' && kind !== 'split') {
      if (!LOCALE.test(kind)) return c.text('not found', 404)
      const messages = await messagesIn(kind)
      if (file === 'mcp-compact')
        return svg(
          bannerBadge({
            tone: 'violet',
            icon: 'link',
            text: messages.t('mcp.compact'),
            action: `${t('button.connectMcp')} ›`,
          }),
          TRANSLATED_CACHE,
        )
      if (file === 'auto-approve')
        return svg(
          cardBadge({
            tone: 'violet',
            icon: 'shield-check',
            lead: messages.t('banner.autoApproveLead'),
            body: messages.t('banner.autoApprove'),
            button: { label: t('button.setUpAutoApprove'), icon: 'settings' },
          }),
          TRANSLATED_CACHE,
        )
      return c.text('not found', 404)
    }
    const secret = await secretOf()
    const target = secret ? verifyCardToken(secret, file) : undefined
    const repo = target && repoRefOf(target.repo)
    if (!target || !repo) return c.text('not found', 404)
    const messages = await messagesIn(target.locale)
    const data = await reviewOf(repo, target.mergeRequest, target.head)
    const cache = data ? TRANSLATED_CACHE : NO_CACHE
    if (kind === 'split') {
      const rows = data?.human ? timeAreaRows(data.human, data.brief, messages) : []
      if (!rows.length) return c.text('not found', 404)
      return svg(
        splitBadge({
          rows: rows.map((row) => ({
            name: row.name,
            minutes: row.minutes,
            detail: timeAreaDetail(row, messages),
          })),
        }),
        cache,
      )
    }
    if (kind === 'no-rules')
      return svg(
        cardBadge({
          tone: 'amber',
          icon: 'warning',
          title: true,
          lead: messages.t('rules.noneTitle'),
          body: noRulesBody(data?.ruleSources ?? [], messages),
          button: { label: t('button.writeReview'), icon: 'plus' },
        }),
        cache,
      )
    const used = mcpToolCalls(mcpToolNames(), data?.usage?.toolCalls)
    const total = used.reduce((sum, item) => sum + item.count, 0)
    const example = data?.brief?.mcpExample?.replace(/\s+/g, ' ').trim()
    const action = `${t('button.setupMcp')} ›`
    const tools = used.map(({ tool, count }) => `\`${tool}\` ×${count}`).join(' · ')
    return svg(
      used.length
        ? bannerBadge({
            tone: 'violet',
            icon: 'sparkle',
            text: messages.t('mcp.statsTitle', { count: total }),
            strong: true,
            note: example ? messages.t('mcp.example', { example }) : tools,
            action,
          })
        : bannerBadge({
            tone: 'violet',
            icon: 'sparkle',
            text: messages.t('mcp.promoLead'),
            action,
          }),
      cache,
    )
  })

  app.get('/badge/release/:version/:file', (c) => {
    const version = c.req.param('version')
    const match = RELEASE_FILE.exec(c.req.param('file'))
    if (!match || !VERSION.test(version)) return c.text('not found', 404)
    const mergeRequests = Number(match[1])
    const tasks = Number(match[2])
    const reviewed = Number(match[3])
    const ok = mergeRequests > 0 && reviewed === mergeRequests
    return svg(
      releaseBadge({
        label: t('release.badge.label'),
        version,
        counts: t('release.badge.counts', { mergeRequests, tasks }),
        status: ok
          ? t('release.badge.allReviewed')
          : t('release.badge.someReviewed', { reviewed, total: mergeRequests }),
        ok,
      }),
      STATIC_CACHE,
    )
  })

  app.get('/badge/tag/:locale/:branch/:file', async (c) => {
    const tag = decodeURIComponent(c.req.param('file').replace(/\.svg$/, ''))
    const locale = c.req.param('locale')
    const branch = Buffer.from(c.req.param('branch'), 'base64url').toString()
    if (!TAG.test(tag) || !LOCALE.test(locale) || !TAG.test(branch)) return c.text('not found', 404)
    const messages = await messagesIn(locale)
    return svg(
      hintButtonBadge({
        label: t('release.createTag', { tag }),
        icon: 'tag',
        hint: messages.t('release.createTagHint', { branch }),
      }),
      TRANSLATED_CACHE,
    )
  })

  app.get('/badge/tag/:file', (c) => {
    const tag = c.req.param('file').replace(/\.svg$/, '')
    if (!TAG.test(tag)) return c.text('not found', 404)
    return svg(buttonBadge({ label: t('release.createTag', { tag }), icon: 'tag' }), STATIC_CACHE)
  })

  app.get('/badge/counts/:file', (c) => {
    const match = COUNTS_FILE.exec(c.req.param('file'))
    if (!match) return c.text('not found', 404)
    const current = match[4] !== undefined
    const mustFix = Number(match[1])
    const shouldFix = Number(match[2])
    const suggestions = current ? Number(match[3]) : 0
    const images = current ? Number(match[4]) : Number(match[3] ?? 0)
    const counters = [
      { label: t('label.mustFix'), count: mustFix, tone: toneOf(mustFix, 'red') },
      { label: t('label.shouldFix'), count: shouldFix, tone: toneOf(shouldFix, 'amber') },
      ...(suggestions || !images
        ? [
            {
              label: t('label.suggestions'),
              count: suggestions,
              tone: toneOf(suggestions, 'violet'),
            },
          ]
        : []),
      ...(images
        ? [{ label: t('label.imagesChecked'), count: images, tone: toneOf(images, 'green') }]
        : []),
    ]
    return svg(countersBadge({ counters }), STATIC_CACHE)
  })

  app.get('/badge/time/:file', (c) => {
    const match = TIME_FILE.exec(c.req.param('file'))
    const band = match?.[2]
    if (!match || !band || !isBand(band)) return c.text('not found', 404)
    return svg(timeBadge({ minutes: Number(match[1]), band }), STATIC_CACHE)
  })

  app.get('/badge/review/:file', async (c) => {
    const secret = await secretOf()
    const token = c.req.param('file').replace(/\.svg$/, '')
    const target = secret ? verifyReviewBadgeToken(secret, token) : undefined
    const repo = target && repoRefOf(target.repo)
    if (!target || !repo) return c.text('not found', 404)
    const jobs = await store.jobs.list({ repo, analyzer: reviewAnalyzerOf(config), limit: 100 })
    const ofMergeRequest = jobs.filter(
      (each) => each.options.mergeRequest === target.mergeRequest && each.options.replies !== true,
    )
    const head = target.head
    const job = head
      ? (ofMergeRequest.find((each) => each.status === 'succeeded' && each.ref === head) ??
        ofMergeRequest.find((each) => each.ref === head))
      : ofMergeRequest[0]
    const stored = head && !job ? await reviewOf(repo, target.mergeRequest, head) : undefined
    if (stored)
      return svg(
        statusBadge({
          state: 'done',
          agentsRunning: 0,
          agentsTotal: stored.agents ?? 0,
          elapsedMs: stored.durationMs ?? 0,
          findings: findingCount(stored),
          ...(stored.assetsChecked && { images: stored.assetsChecked }),
        }),
        NO_CACHE,
      )
    const started = job?.startedAt ? Date.parse(job.startedAt) : undefined
    const ended = job?.finishedAt ? Date.parse(job.finishedAt) : now().getTime()
    const record = job?.analysisId ? await store.analyses.get(job.analysisId) : undefined
    const data = reviewDataSchema.safeParse(record?.data)
    const running = job?.status === 'running'
    const findings = running
      ? (job.progress?.findings ?? 0)
      : data.success
        ? findingCount(data.data)
        : 0
    const agents = running
      ? job.progress?.agents
      : data.success && data.data.agents
        ? { running: 0, total: data.data.agents }
        : undefined
    const images = !running && data.success ? (data.data.assetsChecked ?? 0) : 0
    return svg(
      statusBadge({
        state: stateOf(job),
        agentsRunning: agents?.running ?? 0,
        agentsTotal: agents?.total ?? 0,
        elapsedMs: started === undefined ? 0 : Math.max(0, ended - started),
        findings,
        ...(images && { images }),
      }),
      NO_CACHE,
    )
  })

  app.get('/badge/suggestions/:file', async (c) => {
    const secret = await secretOf()
    const token = c.req.param('file').replace(/\.svg$/, '')
    const target = secret ? verifyBadgeTarget(secret, token) : undefined
    if (!target) return c.text('not found', 404)
    const open = await store.reviewRules.proposals({
      repo: target.repo,
      status: ['open'],
      limit: 1000,
    })
    const file = target.source
      ? open.filter((proposal) =>
          proposal.evidence.some(
            (each) => each.rule !== undefined && opaqueId(each.rule.source) === target.source,
          ),
        ).length
      : undefined
    const label = t('finding.viewSuggestions')
    return svg(
      countButtonBadge({
        label,
        count: open.length,
        countLabel:
          file !== undefined && file !== open.length
            ? t('finding.waitingFor', { count: open.length, matching: file, file: 'REVIEW.md' })
            : t('finding.waiting', { count: open.length }),
      }),
      NO_CACHE,
    )
  })

  /** The note a used action link returns to: the finding's comment, else the off note. */
  const returnNote = async (
    action: string,
    repo: { forge: string; path: string },
    mergeRequest: number,
    finding: string | undefined,
  ): Promise<number | undefined> => {
    if (action === 'dismiss') {
      const forge = config.forges[repo.forge]?.create()
      if (!finding || !forge?.listDiscussions) return undefined
      const discussions = await forge.listDiscussions(repo.path, mergeRequest).catch(() => [])
      const first = discussions
        .map((discussion) => discussion.notes[0])
        .find((each) => each !== undefined && markerOf(each.body) === finding)
      return typeof first?.id === 'number' ? first.id : undefined
    }
    const gate = await store.reviewGates.get(repo, mergeRequest)
    return gate?.noteId ? Number(gate.noteId) : undefined
  }

  /** Strikes the finding titled `title` in the merge request's summary notes. */
  const strikeInSummary = async (
    repo: { forge: string; path: string },
    mergeRequest: number,
    title: string,
    discussions: readonly {
      notes: readonly { id: number | string; body: string; author?: string; system?: boolean }[]
    }[],
  ) => {
    const forge = config.forges[repo.forge]?.create()
    if (!forge?.updateMergeRequestNote) return
    const bot = config.jobs.botUsernames?.[repo.forge]
    for (const note of discussions.flatMap((discussion) => discussion.notes)) {
      if (typeof note.id !== 'number' || !isSummaryNote(note.body)) continue
      if (bot && note.author !== bot) continue
      const body = strikeFinding(note.body, title)
      if (body !== note.body)
        // oxlint-disable-next-line no-await-in-loop -- one summary or two
        await forge
          .updateMergeRequestNote(repo.path, mergeRequest, note.id, body)
          .catch(() => undefined)
    }
  }

  /**
   * Hides the auto-approve banner of `repo` and edits it on merge request `mergeRequest` and every
   * other release merge request that shows it.
   */
  const hideBanner = async (repo: { forge: string; path: string }, mergeRequest: number) => {
    await setBannerHidden(deps, repo, true)
    const already = await syncApprovalBanners(deps, repo, 'hidden', mergeRequest)
    await store.audit?.append({
      at: now().toISOString(),
      actor: { id: ACTOR, name: ACTOR, provider: 'link' },
      via: 'api',
      action: 'approvals.banner',
      target: {
        type: 'repo',
        id: `${repo.forge}:${repo.path}`,
        repo: `${repo.forge}:${repo.path}`,
      },
      outcome: 'ok',
    })
    return already
  }

  app.get('/act/:token', async (c) => {
    const secret = await secretOf()
    const token = c.req.param('token')
    const verified = secret ? verifyAction(secret, token, now().getTime()) : undefined
    if (!verified?.ok) return c.text('This link is invalid or has expired.', 400)
    const { payload } = verified
    const forge = config.forges[payload.forge]?.create()
    const mergeRequest = await forge
      ?.getMergeRequest?.(payload.repo, payload.mr)
      .catch(() => undefined)
    const returnUrl = mergeRequest?.webUrl ?? publicUrlOf(deps, c)
    const repo = { forge: payload.forge, path: payload.repo }
    const note =
      payload.note ?? (await returnNote(payload.action, repo, payload.mr, payload.finding))
    const messages = await serverReviewMessages(deps, repo, mergeRequest?.description ?? '')
    c.header('cache-control', 'no-store')
    c.header('x-robots-tag', 'noindex')
    const texts = PAGE_TEXTS[payload.action]
    const { t: tr } = messages
    return c.html(
      actionPage({
        token,
        postUrl: '/act',
        returnUrl,
        ...(note !== undefined && Number.isInteger(note) && { note }),
        label: t(texts.label),
        pending: tr('action.pending'),
        done: {
          title: tr(texts.done),
          ...(texts.doneDetail && { detail: tr(texts.doneDetail) }),
        },
        already: { title: tr(texts.already) },
        failed: { title: tr('action.failed'), detail: tr('action.failedDetail') },
        hint: tr('action.hint'),
        backLabel: tr('action.back'),
        lang: messages.locale,
      }),
    )
  })

  app.post('/act', async (c) => {
    const secret = await secretOf()
    const form = await c.req.parseBody().catch(() => undefined)
    const token = typeof form?.['token'] === 'string' ? form['token'] : ''
    const verified = secret ? verifyAction(secret, token, now().getTime()) : undefined
    if (!verified?.ok) return c.json({ error: 'invalid or expired link' }, 400)
    const { payload } = verified
    if (payload.action !== 'dismiss') {
      const target = repoRefOf(`${payload.forge}:${payload.repo}`)
      if (!target || !(target.forge in config.forges))
        return c.json({ error: 'unknown repository' }, 404)
      if (payload.action === 'cancel' || payload.action === 'stop') {
        const done = await cancelReview(deps, target, payload.mr)
        const already =
          payload.action === 'stop' ? done.canceled.length === 0 && done.already : done.already
        return c.json({
          result: already ? 'already' : 'done',
          status: done.already ? 'already off' : 'canceled',
          jobs: done.canceled,
        })
      }
      if (payload.action === 'resume') {
        const done = await resumeReview(deps, target, payload.mr)
        return c.json({ result: done.already ? 'already' : 'done' })
      }
      if (payload.action === 'hide-banner') {
        const already = await hideBanner(target, payload.mr)
        return c.json({ result: already ? 'already' : 'done' })
      }
      if (payload.action === 'unapprove') {
        const revoked = await revokeApproval(deps, target, payload.mr, 'link', {
          approvedBy: payload.issuedAt,
        })
        return c.json({
          result: revoked ? 'done' : 'already',
          status: revoked ? 'revoked' : 'not approved',
        })
      }
      const outcome = await requestReview(deps, target, payload.mr, { via: 'button', by: 'link' })
      if (outcome.status === 'capped')
        return c.json({ error: 'too many requested reviews today' }, 429)
      if (outcome.status === 'refused') return c.json({ error: outcome.reason }, 409)
      return c.json({
        result: outcome.status === 'already' ? 'already' : 'done',
        status: outcome.status,
        ...(outcome.status === 'queued' && { jobs: outcome.jobs }),
      })
    }
    if (!payload.finding) return c.json({ error: 'unsupported action' }, 400)
    const repo = repoRefOf(`${payload.forge}:${payload.repo}`)
    const forge = repo && config.forges[repo.forge]?.create()
    if (!repo || !forge?.listDiscussions) return c.json({ error: 'unknown repository' }, 404)
    const discussions = await forge.listDiscussions(repo.path, payload.mr)
    const thread = discussions.find(
      (discussion) => markerOf(discussion.notes[0]?.body ?? '') === payload.finding,
    )
    const note = thread?.notes[0]
    if (!thread || !note) return c.json({ error: 'finding not found' }, 404)
    const key = `review-dismiss:${payload.forge}:${payload.repo}!${payload.mr}#${payload.finding}`
    const first = await store.reviewSignals.claim(key, now().toISOString())
    if (!first) return c.json({ result: 'already', status: 'already dismissed' })
    try {
      if (!thread.resolved) await forge.resolveDiscussion?.(repo.path, payload.mr, thread.id, true)
      const mergeRequest = await forge
        .getMergeRequest?.(repo.path, payload.mr)
        .catch(() => undefined)
      const publicUrl = config.server?.publicUrl?.replace(/\/+$/, '')
      if (publicUrl && secret && typeof note.id === 'number') {
        const messages = await serverReviewMessages(deps, repo, mergeRequest?.description ?? '')
        const rule = RULE_LINE.exec(note.body)?.[1]?.trim()
        const source = ruleOfComment(note.body)?.source
        const block = dismissedBlock({
          publicUrl,
          secret,
          repo,
          messages,
          ...(rule && { rule }),
          ...(source && { source }),
        })
        await forge.updateMergeRequestNote?.(
          repo.path,
          payload.mr,
          note.id,
          commentFinding(note.body)
            ? dismissedFindingBody(note.body, block)
            : replaceActions(note.body, block),
        )
      }
      const title = findingTitle(note.body)
      const found = commentFinding(note.body)
      if (title) await strikeInSummary(repo, payload.mr, title, discussions)
      const bot = config.jobs.botUsernames?.[repo.forge]
      const replies = thread.notes
        .slice(1)
        .filter((each) => !each.system && !isOurNote(each, bot))
        .map((each) => each.body.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
      const excerpt = replies.join(' / ').slice(0, 500)
      const at = now().toISOString()
      const rule = ruleOfComment(note.body)
      if (title)
        await addProposal(deps, repo, {
          origin: 'dismissal',
          text: `Do not flag${found ? ` in ${found.category} findings` : ''}: ${title}`,
          ...(found && { category: found.category }),
          evidence: {
            mergeRequest: payload.mr,
            ...(mergeRequest?.webUrl && { noteUrl: `${mergeRequest.webUrl}#note_${note.id}` }),
            findingTitle: title,
            ...(found && { category: found.category }),
            ...(thread.position && { path: thread.position.path }),
            ...(excerpt && { excerpt }),
            ...(rule && { rule }),
            at,
          },
        })
      await store.audit?.append({
        at,
        actor: { id: ACTOR, name: ACTOR, provider: 'link' },
        via: 'api',
        action: 'review.finding.dismiss',
        target: {
          type: 'merge-request',
          id: String(payload.mr),
          repo: `${repo.forge}:${repo.path}`,
        },
        outcome: 'ok',
        details: { finding: payload.finding },
      })
    } catch (error) {
      await store.reviewSignals.release(key)
      throw error
    }
    return c.json({ result: 'done', status: 'dismissed' })
  })

  return app
}
