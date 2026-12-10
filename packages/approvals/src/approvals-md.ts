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
    /** Markdown, one `##` section per rule; sections whose heading starts with "Never" forbid. */
    text: string
  }
  /** Globs of paths that block auto-approve when a merge request touches them. */
  blocked: string[]
}

/** A new repository's settings: everything off, every release condition, the default blocked paths. */
export const defaultApprovalsConfig = (): ApprovalsConfig => ({
  release: { enabled: false, conditions: [...RELEASE_CONDITIONS] },
  rules: { enabled: false, text: '' },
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
    const heading = fence ? undefined : /^##\s+(.+?)\s*#*\s*$/.exec(line)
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
