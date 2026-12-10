import { lineOfSection, type RuleSourceRef } from '@holtkeeper/rules'

import type { RuleRef } from './schema.ts'

/** What `resolveRuleRef` needs to check a cited rule and point at it. */
export interface RuleRefContext {
  /** The sources of the review's rules, as `resolvePageRules` listed them. */
  sources: readonly RuleSourceRef[]
  /** Full text of a source, for finding the line of a section; `undefined` when unknown. */
  textOf?: (source: RuleSourceRef) => string | undefined
  /** Web URL of a real file source at `line`; `undefined` when the forge cannot link it. */
  fileUrl?: (source: RuleSourceRef, line?: number) => string | undefined
  /** Panel URL of the rules page a source is edited on, at the page `line` of the cited section. */
  rulesPageUrl?: (source: RuleSourceRef, line?: number) => string | undefined
}

const NOT_FILES = new Set(['page', 'defaults', 'image-checks', 'virtual'])

const isRealFile = (source: RuleSourceRef) =>
  source.path !== undefined &&
  !NOT_FILES.has(source.kind) &&
  !(source.kind === 'linked' && source.linkKind === 'virtual')

/**
 * The rule a finding cites, checked against the review's sources: `undefined` when `source` names
 * none of them (the model invented it) or the source was not read. The section's line comes from
 * the source text, the link from the forge for real files and from the rules page for page text
 * and Holtkeeper blocks.
 */
export function resolveRuleRef(
  rule: Pick<RuleRef, 'source' | 'section'> | undefined,
  context: RuleRefContext,
): RuleRef | undefined {
  if (!rule) return undefined
  const label = rule.source.trim()
  const source = context.sources.find((candidate) => candidate.label === label)
  if (!source || (source.status && source.status !== 'ok') || source.skipped) return undefined
  const section = rule.section?.trim() || undefined
  const text = section ? context.textOf?.(source) : undefined
  const line = text && section ? lineOfSection(text, section) : undefined
  const href = isRealFile(source)
    ? context.fileUrl?.(source, line)
    : source.kind === 'defaults' || source.kind === 'image-checks'
      ? context.rulesPageUrl?.(source)
      : context.rulesPageUrl?.(source, line)
  return {
    source: source.label,
    ...(section && { section }),
    ...(line && { line }),
    ...(href && /^https?:\/\//.test(href) && { href }),
  }
}

/** The `Rule: [REVIEW.md › Section](href)` line of a finding comment; `label` is the translated "Rule". */
export function ruleLine(rule: RuleRef, label = 'Rule'): string {
  const name = rule.section ? `${rule.source} › ${rule.section}` : rule.source
  const safe = name.replace(/[[\]]/g, '')
  return rule.href ? `${label}: [${safe}](${rule.href})` : `${label}: ${safe}`
}

/** The rule a posted finding comment cites on its `Rule:` line (`ruleLine`); `undefined` without one. */
export function ruleOfComment(body: string): { source: string; section?: string } | undefined {
  const match = /^Rule: (?:\[([^\]]+)\]\([^)]*\)|(.+))$/m.exec(body)
  const name = (match?.[1] ?? match?.[2])?.trim()
  if (!name) return undefined
  const [source = '', ...rest] = name.split(' › ')
  const section = rest.join(' › ').trim()
  return source.trim() ? { source: source.trim(), ...(section && { section }) } : undefined
}
