import { z } from 'zod'

import { actions } from './model.ts'

/** Validates a path pattern: a non-empty glob, optionally `forge:`-prefixed. */
export const pathPatternSchema = z.string().trim().min(1)

/** Validates a `Scope` from config, API input or storage. */
export const scopeSchema = z.object({
  all: z.boolean().optional(),
  repos: z.array(pathPatternSchema).optional(),
})

/** Validates a `Grant`. */
export const grantSchema = z.object({
  scope: scopeSchema,
  actions: z.array(z.enum([...actions, '*'])).min(1),
})
