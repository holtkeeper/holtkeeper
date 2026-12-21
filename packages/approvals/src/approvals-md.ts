/** Name of the auto-approve file; a real one at the repository root wins over the virtual one. */
export const APPROVALS_MD = 'APPROVALS.md'

/** Paths that block auto-approve in a new repository, one glob each. */
export const DEFAULT_BLOCKED_PATHS: readonly string[] = [
  '**/CODEOWNERS',
  '.gitlab-ci.yml',
  '.gitlab/**',
  '**/*.env*',
]

/** What must hold before a release merge request is approved automatically. */
export const RELEASE_CONDITIONS = [
  'pipeline',
  'reviewed',
  'findings',
  'vulnerabilities',
  'paths',
] as const

/** One of `RELEASE_CONDITIONS`. */
export type ReleaseCondition = (typeof RELEASE_CONDITIONS)[number]

/** When release merge requests may be approved: days and a local time window. */
export interface WorkingHours {
  days: 'weekdays' | 'all'
  /** `HH:MM`, inclusive. */
  from: string
  /** `HH:MM`, exclusive. */
  to: string
  /** IANA time zone the window is read in. */
  timeZone: string
}

/** Everything an APPROVALS.md says. */
export interface ApprovalsConfig {
  release: {
    enabled: boolean
    conditions: ReleaseCondition[]
    hours?: WorkingHours
  }
  rules: {
    enabled: boolean
    /** Approve every merge request without running AI rule checks or requiring clean reviews. */
    approveAll?: boolean
    /** Markdown, one `##` section per rule; sections whose heading starts with "Never" forbid. */
    text: string
  }
  /** Globs of paths that block auto-approve when a merge request touches them. */
  blocked: string[]
}

/** A new repository's settings: everything off, every release condition, the default blocked paths. */
export const defaultApprovalsConfig = (): ApprovalsConfig => ({
  release: { enabled: false, conditions: [...RELEASE_CONDITIONS] },
  rules: { enabled: false, approveAll: false, text: '' },
  blocked: [...DEFAULT_BLOCKED_PATHS],
})

type Value = string | boolean | string[]

const unquote = (value: string) => {
  const trimmed = value.trim()
  const quoted = /^(['"])(.*)\1$/.exec(trimmed)
  return quoted ? (quoted[2] ?? '') : trimmed
}

const scalar = (raw: string): Value => {
  const value = raw.trim()
  if (/^(true|on|yes)$/i.test(value)) return true
  if (/^(false|off|no)$/i.test(value)) return false
  const inline = /^\[(.*)\]$/.exec(value)
  if (inline)
    return (inline[1] ?? '')
      .split(',')
      .map(unquote)
      .filter((item) => item.length > 0)
  return unquote(value)
}

function frontmatter(text: string): { data: Record<string, Value>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) return { data: {}, body: text.trim() }
  const data: Record<string, Value> = {}
  let listKey: string | undefined
  for (const line of (match[1] ?? '').split(/\r?\n/)) {
    const item = /^\s*-\s+(.*)$/.exec(line)
    if (item && listKey) {
      const list = data[listKey]
      data[listKey] = [...(Array.isArray(list) ? list : []), unquote(item[1] ?? '')]
      continue
    }
    const pair = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (!pair?.[1]) continue
    const raw = pair[2] ?? ''
    listKey = raw.trim() === '' ? pair[1] : undefined
    data[pair[1]] = raw.trim() === '' ? [] : scalar(raw)
  }
  return { data, body: text.slice(match[0].length).trim() }
}

const HOURS = /^(weekdays|every day|all)\s+(\d{1,2}:\d{2})\s*[-–]\s*(\d{1,2}:\d{2})$/i

const pad = (time: string) => time.padStart(5, '0')

/** `weekdays 09:00-17:00` as `WorkingHours` in `timeZone`; `undefined` for anything else. */
export function parseHours(value: string, timeZone = 'UTC'): WorkingHours | undefined {
  const match = HOURS.exec(value.trim())
  if (!match?.[1] || !match[2] || !match[3]) return undefined
  return {
    days: match[1].toLowerCase() === 'weekdays' ? 'weekdays' : 'all',
    from: pad(match[2]),
    to: pad(match[3]),
    timeZone,
  }
}

/** `WorkingHours` as APPROVALS.md writes them, e.g. `weekdays 09:00-17:00`. */
export const hoursText = (hours: WorkingHours) =>
  `${hours.days === 'weekdays' ? 'weekdays' : 'every day'} ${hours.from}-${hours.to}`

const isCondition = (value: string): value is ReleaseCondition =>
  (RELEASE_CONDITIONS as readonly string[]).includes(value)

const list = (value: Value | undefined): string[] | undefined =>
  value === undefined || typeof value === 'boolean'
    ? undefined
    : (Array.isArray(value) ? value : value.split(',')).map((item) => item.trim()).filter(Boolean)

/**
 * Reads an APPROVALS.md: frontmatter keys `release` (`true`/`on`/`yes` or `false`/`off`/`no`), `release-conditions`, `release-hours`
 * (`weekdays 09:00-17:00`), `timezone`, `rules` and `blocked` (one glob per item), and the body as
 * the rules. Missing keys keep `defaultApprovalsConfig`; an empty `blocked` list blocks no path.
 * Unknown conditions and keys are ignored. Never throws.
 */
export function parseApprovalsMd(text: string): ApprovalsConfig {
  const { data, body } = frontmatter(text)
  const config = defaultApprovalsConfig()
  if (typeof data['release'] === 'boolean') config.release.enabled = data['release']
  const conditions = list(data['release-conditions'])
  if (conditions) config.release.conditions = conditions.filter(isCondition)
  const zone = typeof data['timezone'] === 'string' ? data['timezone'] : 'UTC'
  const hours =
    typeof data['release-hours'] === 'string' ? parseHours(data['release-hours'], zone) : undefined
  if (hours) config.release.hours = hours
  if (typeof data['rules'] === 'boolean') config.rules.enabled = data['rules']
  if (typeof data['approve-all'] === 'boolean') config.rules.approveAll = data['approve-all']
  config.rules.text = body
  const blocked = list(data['blocked'])
  if (blocked) config.blocked = blocked
  return config
}

const quoted = (glob: string) => (/^[*[{!&|>%@`'"#]/.test(glob) ? JSON.stringify(glob) : glob)

/** `config` as an APPROVALS.md that `parseApprovalsMd` reads back unchanged. */
export function renderApprovalsMd(config: ApprovalsConfig): string {
  const lines = [
    '---',
    `release: ${config.release.enabled}`,
    `release-conditions: [${config.release.conditions.join(', ')}]`,
    ...(config.release.hours
      ? [
          `release-hours: ${hoursText(config.release.hours)}`,
          `timezone: ${config.release.hours.timeZone}`,
        ]
      : []),
    `rules: ${config.rules.enabled}`,
    ...(config.rules.approveAll ? ['approve-all: true'] : []),
    ...(config.blocked.length
      ? ['blocked:', ...config.blocked.map((glob) => `  - ${quoted(glob)}`)]
      : ['blocked: []']),
    '---',
  ]
  const body = config.rules.text.trim()
  return `${lines.join('\n')}\n${body ? `\n${body}\n` : ''}`
}

/** One plain-language rule of an APPROVALS.md. */
export interface ApprovalRule {
  heading: string
  text: string
  /** The heading starts with "Never": a match forbids approval. */
  never: boolean
}

const SECTION = /^##\s+(.+?)\s*#*\s*$/

/** The `##` sections of the rules text that say something, in order, outside code fences. */
export function approvalRules(text: string): ApprovalRule[] {
  const rules: ApprovalRule[] = []
  let fence = false
  let current: { heading: string; lines: string[] } | undefined
  const close = () => {
    const body = current?.lines.join('\n').trim()
    if (current && body)
      rules.push({ heading: current.heading, text: body, never: /^never\b/i.test(current.heading) })
  }
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const heading = fence ? undefined : SECTION.exec(line)
    if (heading?.[1]) {
      close()
      current = { heading: heading[1], lines: [] }
    } else if (!fence && /^#\s/.test(line)) {
      close()
      current = undefined
    } else current?.lines.push(line)
  }
  close()
  return rules
}

/** Why part of a rules text has no effect. */
export type RulesProblem =
  | { id: 'empty' }
  /** `text` stands outside every `##` section, so it is not a rule. */
  | { id: 'no-heading'; text: string }
  /** The section `heading` has no text, so it is not a rule. */
  | { id: 'empty-section'; heading: string }
  /** Only "Never" sections: nothing can be approved. */
  | { id: 'only-never' }

/**
 * What in a rules text auto-approve would ignore or never act on, in reading order; empty when
 * every part of it is a rule and at least one allows approval. A `#` title and the text under it
 * count as an introduction once the text has a rule.
 */
export function rulesProblems(text: string): RulesProblem[] {
  if (!text.trim()) return [{ id: 'empty' }]
  const rules = approvalRules(text)
  const problems: RulesProblem[] = []
  let fence = false
  let titled = false
  let heading: string | undefined
  let lines: string[] = []
  const close = () => {
    const body = lines.join('\n').trim()
    if (heading !== undefined && !body) problems.push({ id: 'empty-section', heading })
    if (heading === undefined && body && !(titled && rules.length))
      problems.push({ id: 'no-heading', text: body })
    lines = []
  }
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    const section = fence ? undefined : SECTION.exec(line)?.[1]
    if (section) {
      close()
      heading = section
    } else if (!fence && /^#\s/.test(line)) {
      close()
      heading = undefined
      titled = true
    } else lines.push(line)
  }
  close()
  if (!rules.length && !problems.length) return [{ id: 'empty' }]
  if (rules.length && rules.every((rule) => rule.never)) problems.push({ id: 'only-never' })
  return problems
}

/** One sentence on what is wrong and how to fix it. */
export function rulesProblemText(problem: RulesProblem): string {
  switch (problem.id) {
    case 'empty':
      return 'There are no rules yet, so nothing is approved by rules.'
    case 'no-heading': {
      const line = problem.text.split('\n')[0]?.trim() ?? ''
      const start = line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line
      return `“${start}” has no ## heading above it, so it is ignored. Add a heading line such as “## Docs only”.`
    }
    case 'empty-section':
      return `“## ${problem.heading}” has no text under it, so it is ignored. Say below it what to approve.`
    default:
      return 'Every section starts with Never, so nothing can be approved. Add a section that allows something.'
  }
}

/**
 * The problems that keep `rules` from being saved: with the switch on, text that would be silently
 * ignored or no rule at all. With the switch off nothing blocks.
 */
export const blockingRulesProblems = (rules: ApprovalsConfig['rules']): RulesProblem[] =>
  rules.enabled && !rules.approveAll
    ? rulesProblems(rules.text).filter((problem) => problem.id !== 'only-never')
    : []

/** Headings to offer for a rule written without one. */
export const SUGGESTED_HEADINGS: readonly string[] = [
  'All merge requests',
  'Small changes',
  'Dependency updates',
  'Docs only',
  'Never',
]

/** `text` with `## heading` put above its first text that stands outside every `##` section. */
export function addHeading(text: string, heading: string): string {
  const lines = text.split('\n')
  const first = lines.findIndex((line) => line.trim() && !/^#\s/.test(line))
  if (first < 0 || SECTION.test(lines[first] ?? '')) return text
  return [...lines.slice(0, first), `## ${heading}`, ...lines.slice(first)].join('\n')
}

/** A ready rule people add with one click. */
export interface ApprovalTemplate {
  id: 'small' | 'dependencies' | 'docs' | 'translations'
  title: string
  /** The `##` section the template adds. */
  text: string
}

/** The rule templates of the Auto-approve tab. */
export const APPROVAL_TEMPLATES: readonly ApprovalTemplate[] = [
  {
    id: 'small',
    title: 'Small changes without logic',
    text: '## Small changes without logic\nApprove when the MR touches at most 2 files and changes no\nbehaviour: copy, translations, comments, docs, styles.',
  },
  {
    id: 'dependencies',
    title: 'Dependency updates',
    text: '## Dependency updates\nApprove when the MR only changes dependency versions\n(manifest and lockfile), no major version jumps, and no new\nknown vulnerabilities.',
  },
  {
    id: 'docs',
    title: 'Docs only',
    text: '## Docs only\nApprove when the MR only changes documentation: Markdown files,\ndocs folders and code comments, no code or configuration.',
  },
  {
    id: 'translations',
    title: 'Translations only',
    text: '## Translations only\nApprove when the MR only changes translation files (locale\nJSON, YAML or PO files) and adds or rewords strings, without\nremoving keys other code still uses.',
  },
]

/** `text` with `template` appended as its own section, unless a section of that heading exists. */
export function addTemplate(text: string, template: ApprovalTemplate): string {
  const heading = template.text
    .split('\n')[0]
    ?.replace(/^##\s+/, '')
    .trim()
    .toLowerCase()
  if (approvalRules(text).some((rule) => rule.heading.trim().toLowerCase() === heading)) return text
  const base = text.trimEnd()
  return base ? `${base}\n\n${template.text}\n` : `${template.text}\n`
}
