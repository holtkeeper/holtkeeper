import type { Job } from '@holtkeeper/forge'

import { matchesAnyGlob } from './inspector.ts'

const ENV_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ['prod', 'production'],
  ['preprod', 'pre-prod', 'preproduction'],
  ['stage', 'staging'],
  ['dev', 'development'],
  ['cert', 'certification'],
  ['perf', 'performance'],
  ['qa', 'uat', 'test', 'testing'],
]

export const normalizeEnvToken = (value: string | undefined): string =>
  (value ?? '').trim().toLowerCase().replaceAll('-', '')

const envGroupOf = (env: string): readonly string[] | undefined => {
  const raw = env.trim().toLowerCase()
  const compact = normalizeEnvToken(raw)
  return ENV_ALIAS_GROUPS.find(
    (group) => group.includes(raw) || group.some((item) => normalizeEnvToken(item) === compact),
  )
}

const envAliasesOf = (env: string): Set<string> => {
  const raw = env.trim().toLowerCase()
  const group = envGroupOf(raw)
  return group ? new Set(group) : new Set([raw])
}

const AUXILIARY_NON_DEPLOY_TOKEN_RE =
  /^(?:slack|changelog|notify|notification|notifications|announce|cleanup|clean|purge|invalidate|invalidation|cloudflare|cdn|cache|test|tests|e2e|lint|typecheck|audit|scan|stats|webpack|build|compile|bundle|storybook|sentry|sourcemap|sourcemaps)$/iu

const DEPLOY_VERB_TOKEN_RE = /^(?:deploy|deployment|rollout|promote)$/iu

const DEPLOY_STRIP_TOKEN_RE =
  /^(?:deploy|deployment|rollout|promote|to|env|environment|manual|auto|run|trigger|start)$/iu

const tokenizeWords = (value: string): string[] =>
  value
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(Boolean)

const isAuxiliaryNonDeployJob = (job: Pick<Job, 'name' | 'stage'>): boolean => {
  const withoutMatrix = job.name.replace(/\s*\[.*\]\s*$/u, '')
  const nameTokens = tokenizeWords(withoutMatrix)
  if (nameTokens.some((t) => AUXILIARY_NON_DEPLOY_TOKEN_RE.test(t))) return true
  const stageTokens = tokenizeWords(job.stage)
  if (
    stageTokens.length > 0 &&
    !stageTokens.some((t) => DEPLOY_VERB_TOKEN_RE.test(t)) &&
    stageTokens.some((t) => AUXILIARY_NON_DEPLOY_TOKEN_RE.test(t))
  ) {
    return true
  }
  return false
}

const hasDeployVerb = (job: Pick<Job, 'name' | 'stage'>): boolean =>
  tokenizeWords(job.name).some((t) => DEPLOY_VERB_TOKEN_RE.test(t)) ||
  tokenizeWords(job.stage).some((t) => DEPLOY_VERB_TOKEN_RE.test(t))

const extractJobEnvParts = (jobName: string): string[] => {
  const withoutMatrix = jobName
    .replace(/\s*\[.*\]\s*$/u, '')
    .trim()
    .toLowerCase()
  const colonOrSlashParts = withoutMatrix
    .split(/[:/\s_]+/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !DEPLOY_STRIP_TOKEN_RE.test(part))
  if (colonOrSlashParts.length === 1) {
    const single = colonOrSlashParts[0]!
    const hyphenParts = single.split('-').filter(Boolean)
    if (hyphenParts.length > 1 && DEPLOY_STRIP_TOKEN_RE.test(hyphenParts[0]!)) {
      return [hyphenParts.slice(1).join('-')]
    }
    if (hyphenParts.length > 1 && DEPLOY_STRIP_TOKEN_RE.test(hyphenParts.at(-1)!)) {
      return [hyphenParts.slice(0, -1).join('-')]
    }
    return [single]
  }
  return colonOrSlashParts
}

const matchesOtherKnownEnvironment = (
  tokens: ReadonlySet<string>,
  targetGroup: readonly string[] | undefined,
): boolean => {
  for (const group of ENV_ALIAS_GROUPS) {
    if (group === targetGroup) continue
    if (group.some((alias) => tokens.has(normalizeEnvToken(alias)))) return true
  }
  return false
}

export const notableJobMatchesEnvironment = (
  jobName: string,
  targetEnvironment?: string,
): boolean => {
  if (!targetEnvironment) return true
  const withoutMatrix = jobName.replace(/\s*\[.*\]\s*$/u, '').toLowerCase()
  const rawSegments = withoutMatrix.split(/[:/\s_]+/u).filter(Boolean)
  const targetRaw = targetEnvironment.trim().toLowerCase()
  const aliases = envAliasesOf(targetRaw)
  const targetGroup = envGroupOf(targetRaw)

  if (rawSegments.some((seg) => aliases.has(seg))) return true
  if (targetRaw.includes('-')) {
    return withoutMatrix.includes(targetRaw)
  }

  const tokens = new Set(tokenizeWords(withoutMatrix))
  for (const seg of rawSegments) {
    if (seg.includes('-')) {
      const first = seg.split('-')[0] ?? ''
      if (aliases.has(first) && !aliases.has(seg)) {
        return false
      }
    }
  }
  const matchesTarget = targetGroup
    ? targetGroup.some((alias) => tokens.has(normalizeEnvToken(alias)))
    : tokens.has(normalizeEnvToken(targetRaw))
  if (matchesTarget) return true
  if (matchesOtherKnownEnvironment(tokens, targetGroup)) return false
  return true
}

export function selectTargetDeployJobs<T extends Job>(
  rawJobs: readonly T[],
  options: {
    targetEnvironment?: string | undefined
    jobName?: string | undefined
    configuredEnvJob?: string | undefined
  },
): T[] {
  const ordered = [...rawJobs].toSorted((a, b) => a.id - b.id)
  if (!ordered.length) return []

  const explicit = options.jobName?.trim()
  if (explicit) {
    const lowerExplicit = explicit.toLowerCase()
    const hasGlob = explicit.includes('*') || explicit.includes('?')
    const exact = ordered.filter((j) => j.name.toLowerCase() === lowerExplicit)
    if (exact.length > 0) return exact
    if (hasGlob) {
      const globMatched = ordered.filter((j) => matchesAnyGlob(j.name, [explicit]))
      const nonAux = globMatched.filter((j) => !isAuxiliaryNonDeployJob(j))
      if (nonAux.length > 0) return nonAux
      if (globMatched.length > 0) return globMatched
    }
  }

  const configured = options.configuredEnvJob?.trim()
  if (configured && configured.toLowerCase() !== options.targetEnvironment?.trim().toLowerCase()) {
    const lowerConfigured = configured.toLowerCase()
    const exactConfigured = ordered.filter((j) => j.name.toLowerCase() === lowerConfigured)
    if (exactConfigured.length > 0) return exactConfigured
  }

  const envRaw = (options.targetEnvironment ?? explicit)?.trim()
  if (!envRaw) return []

  const aliases = envAliasesOf(envRaw)
  const targetGroup = envGroupOf(envRaw)
  const nonAux = ordered.filter((j) => !isAuxiliaryNonDeployJob(j))

  const exactDeploy: T[] = []
  const exactBareEnv: T[] = []
  const qualifiedDeploy: T[] = []

  for (const job of nonAux) {
    const envParts = extractJobEnvParts(job.name)
    const slug = envParts.join('-')
    const deployVerb = hasDeployVerb(job)
    const lowerName = job.name.trim().toLowerCase()

    if (aliases.has(slug)) {
      if (deployVerb) {
        exactDeploy.push(job)
      } else if (aliases.has(lowerName)) {
        exactBareEnv.push(job)
      } else if (job.status === 'manual') {
        qualifiedDeploy.push(job)
      }
      continue
    }

    const tokens = new Set(tokenizeWords(job.name))
    if (matchesOtherKnownEnvironment(tokens, targetGroup)) continue
    const matchesQualified = envParts.some((part) => aliases.has(part))
    if (matchesQualified && (deployVerb || job.status === 'manual')) {
      qualifiedDeploy.push(job)
    }
  }

  if (exactDeploy.length > 0) return exactDeploy
  if (exactBareEnv.length > 0) return exactBareEnv
  if (qualifiedDeploy.length > 0) return qualifiedDeploy
  return []
}
