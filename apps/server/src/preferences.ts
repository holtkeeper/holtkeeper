import type { RepoFilter, UserPreferences } from '@holtkeeper/api'
import { z } from 'zod'

/** Repository filters a person may pick. */
export const repoFilters = [
  'all',
  'activity-1m',
  'activity-3m',
  'activity-6m',
] as const satisfies readonly RepoFilter[]

/** The KV key of a principal's preferences document. */
export const preferencesKey = (principalId: string) => `prefs:${principalId}`

const storedSchema = z.object({
  repoFilter: z.enum(repoFilters).optional().catch(undefined),
  reviews: z.object({ automatic: z.boolean() }).optional().catch(undefined),
  mcpBannerHidden: z.literal(true).optional().catch(undefined),
})

/** What is stored for a principal; fields that do not parse are dropped. */
export type StoredPreferences = Omit<UserPreferences, 'reviews'> & {
  reviews?: { automatic: boolean }
}

/** A stored preferences document, read leniently: unknown or broken fields are left out. */
export function storedPreferences(value: unknown): StoredPreferences {
  const parsed = storedSchema.safeParse(value)
  if (!parsed.success) return {}
  const { repoFilter, reviews, mcpBannerHidden } = parsed.data
  return {
    ...(repoFilter && { repoFilter }),
    ...(reviews && { reviews }),
    ...(mcpBannerHidden && { mcpBannerHidden }),
  }
}
