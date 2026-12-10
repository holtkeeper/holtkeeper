import type { RepositoryActivity } from '@holtkeeper/forge'
import { z } from 'zod'

const eventSchema = z.object({
  id: z.number(),
  action_name: z.string(),
  target_type: z.string().nullish(),
  author_id: z.number(),
  author_username: z.string(),
  created_at: z.string(),
  push_data: z
    .object({ commit_count: z.number().nullish(), ref_type: z.string().nullish() })
    .nullish(),
})

const noteTypes = new Set(['Note', 'DiffNote', 'DiscussionNote'])

const kindOf = (event: z.output<typeof eventSchema>): RepositoryActivity['kind'] | undefined => {
  const action = event.action_name
  if (action === 'pushed to' || action === 'pushed new')
    return event.push_data?.ref_type === 'branch' ? 'push' : undefined
  if (event.target_type === 'MergeRequest') {
    if (action === 'opened') return 'mergeRequest'
    if (action === 'approved' || action === 'accepted') return 'review'
  }
  if (action === 'commented on' && noteTypes.has(event.target_type ?? '')) return 'comment'
  return undefined
}

/**
 * One entry of GitLab's `GET /projects/:id/events` as a `RepositoryActivity`; `undefined` for
 * events that are not contributions (tag pushes, closings, joins, ...), pushes without commits and
 * shapes it does not know.
 */
export function toRepositoryActivity(raw: unknown): RepositoryActivity | undefined {
  const parsed = eventSchema.safeParse(raw)
  if (!parsed.success) return undefined
  const event = parsed.data
  const kind = kindOf(event)
  if (!kind) return undefined
  const count = kind === 'push' ? (event.push_data?.commit_count ?? 0) : 1
  const at = new Date(event.created_at)
  if (count <= 0 || Number.isNaN(at.getTime())) return undefined
  return {
    id: String(event.id),
    at: at.toISOString(),
    actor: { id: String(event.author_id), username: event.author_username },
    kind,
    count,
  }
}

/** The UTC day before `day` (`YYYY-MM-DD`): GitLab's `after` filter is exclusive. */
export function dayBefore(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}
