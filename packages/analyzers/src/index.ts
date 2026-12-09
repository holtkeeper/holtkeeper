import { type AnyAnalyzer, defineAnalyzer, dependencyPaths } from '@holtkeeper/analyzer'
import { apiSurfaceAnalyzer } from '@holtkeeper/api-surface'
import { branchesAnalyzer } from '@holtkeeper/branches'
import { analyzeDependencies, depgraphAnalysis } from '@holtkeeper/depgraph'
import { goSource } from '@holtkeeper/depgraph-go'
import { jsSources } from '@holtkeeper/depgraph-js'
import { i18nAnalyzer } from '@holtkeeper/i18n'
import { licensesAnalyzer } from '@holtkeeper/licenses'
import { secretsCheck } from '@holtkeeper/quality-secrets'
import { createReviewAnalyzer } from '@holtkeeper/review'
import { createRuleMinerAnalyzer } from '@holtkeeper/rule-miner'
import { stackAnalyzer } from '@holtkeeper/stack'
import { trackerAnalyzer } from '@holtkeeper/tracker'
import { upgradeCheckAnalyzer } from '@holtkeeper/upgrade-check'
import { usagesAnalyzer } from '@holtkeeper/usages'
import { z } from 'zod'

import { auditAnalyzer } from './audit.ts'

export {
  type AuditFindingMetric,
  type AuditMetrics,
  auditAnalysis,
  auditAnalyzer,
  auditFindingKey,
} from './audit.ts'

const checkoutOf = (dir: string | undefined) => {
  if (!dir) throw new Error('this analyzer needs a checkout')
  return dir
}

export const depgraphAnalyzer = defineAnalyzer({
  kind: 'depgraph',
  analysis: depgraphAnalysis,
  scope: 'repo',
  refresh: { on: 'change', minInterval: '1m', debounce: '2m', paths: dependencyPaths },
  needs: { checkout: true },
  // Readers use the newest graph only; older ones are history nobody shows.
  keepRecords: 3,
  options: z.object({}),
  async run({ dir, ref, runner, log }) {
    const data = await analyzeDependencies({
      dir: checkoutOf(dir),
      sources: [...jsSources(), goSource({ runner })],
      ...(log ? { log } : {}),
    })
    return { data, ...(ref ? { ref } : {}) }
  },
})

/** Quality checks the review analyzer may run on changed lines. */
export const reviewChecks = () => ({
  secrets: secretsCheck(),
})

/** Every analyzer Holtkeeper ships, in the order help texts list them. */
export const builtinAnalyzers: AnyAnalyzer[] = [
  depgraphAnalyzer,
  apiSurfaceAnalyzer,
  usagesAnalyzer,
  licensesAnalyzer,
  stackAnalyzer,
  branchesAnalyzer,
  i18nAnalyzer,
  createReviewAnalyzer({ checks: reviewChecks() }),
  createRuleMinerAnalyzer(),
  trackerAnalyzer,
  auditAnalyzer,
  upgradeCheckAnalyzer,
]
