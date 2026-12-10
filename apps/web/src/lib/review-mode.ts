import { recordOf } from './policy-draft.ts'

/** A stored `mergeRequests.review` value as the editors show it. */
export interface ReviewModeForm {
  mode: 'automatic' | 'requested'
  offer: boolean
  reason: string
}

/**
 * Reads a stored `mergeRequests.review` value the way the server does: `requested` keeps its
 * offer (default on), a legacy `silent` reads as `requested` without an offer, anything else is
 * `automatic`.
 */
export function readReviewMode(value: unknown): ReviewModeForm {
  const record = recordOf(value)
  const reason = typeof record.reason === 'string' ? record.reason : ''
  if (record.mode === 'silent') return { mode: 'requested', offer: false, reason }
  if (record.mode === 'requested')
    return { mode: 'requested', offer: record.offer !== false, reason }
  return { mode: 'automatic', offer: true, reason }
}
