import type { RepoRef } from '@holtkeeper/forge'

import {
  type Action,
  type Grant,
  type Principal,
  type Scope,
  type Target,
  actions,
} from './model.ts'
import { isExactPattern, literalDepth, patternMatches, patternWithin } from './paths.ts'

/** Actions a grant of the key action also allows. */
const implied: Partial<Record<Action, Action>> = { 'catalog:read': 'analyses:read' }

function allows(grant: Grant, action: Action): boolean {
  if (grant.actions.includes('*') || grant.actions.includes(action)) return true
  const parent = implied[action]
  return parent !== undefined && grant.actions.includes(parent)
}

/** Whether `scope` covers the repository. */
export function scopeCoversRepo(scope: Scope, repo: RepoRef): boolean {
  if (scope.all) return true
  return (scope.repos ?? []).some((pattern) => patternMatches(pattern, repo.forge, repo.path))
}

/**
 * Whether everything `inner` covers is also covered by `outer`. Path patterns are compared
 * segment by segment (`patternWithin`). Never answers too generously.
 */
export function scopeWithin(inner: Scope, outer: Scope): boolean {
  if (outer.all) return true
  if (inner.all) return false
  return (inner.repos ?? []).every((pattern) =>
    (outer.repos ?? []).some((candidate) => patternWithin(pattern, candidate)),
  )
}

/** The specificity of one path pattern: exact paths 3, globs 2 plus a tenth per pinned folder. */
const patternSpecificity = (pattern: string): number =>
  isExactPattern(pattern) ? 3 : 2 + Math.min(literalDepth(pattern), 9) / 10

/**
 * How narrowly a scope targets repositories, for picking the entry that applies when several cover
 * one: everything (0) < path globs (2, plus 0.1 per literal leading folder, so `acme/round/**`
 * outranks `acme/**`) < exact paths (3). Entries are OR-ed, so a scope ranks by its broadest
 * entry; an empty scope ranks 0.
 */
export function scopeSpecificity(scope: Scope): number {
  if (scope.all) return 0
  const ranks = (scope.repos ?? []).map(patternSpecificity)
  return ranks.length ? Math.min(...ranks) : 0
}

function grantCovers(grant: Grant, target: Target): boolean {
  if (target.kind === 'repo') return scopeCoversRepo(grant.scope, target.repo)
  if (target.kind === 'scope') return scopeWithin(target.scope, grant.scope)
  return grant.scope.all === true
}

/** Whether the principal may perform `action` on `target`. */
export const can = (principal: Principal, action: Action, target: Target): boolean =>
  principal.grants.some((grant) => allows(grant, action) && grantCovers(grant, target))

/**
 * Whether `grants` give nothing beyond what `parent` already has. Used to let people hand out
 * access — invites, API tokens — only within their own: an admin of `acme/**` can invite admins
 * of `acme/*\/game-frontend`, but not of everything.
 */
export function grantsWithin(grants: readonly Grant[], parent: readonly Grant[]): boolean {
  return grants.every((grant) => {
    const granted = grant.actions.includes('*') ? actions : grant.actions.filter((a) => a !== '*')
    return granted.every((action) =>
      parent.some(
        (candidate) => allows(candidate, action) && scopeWithin(grant.scope, candidate.scope),
      ),
    )
  })
}
