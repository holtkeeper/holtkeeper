import type { z } from 'zod'

/** `value` read with `schema`, or `undefined` when it is missing or no longer fits. */
export const readStored = <T>(schema: z.ZodType<T>, value: unknown): T | undefined => {
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
