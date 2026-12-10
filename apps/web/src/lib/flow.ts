/** Ids of the nodes before and after `id` in `ids`, for stepping through nodes with J and K. */
export function neighbours(
  ids: readonly string[],
  id: string | undefined,
): { index: number; previous?: string; next?: string } {
  const index = id === undefined ? -1 : ids.indexOf(id)
  if (index < 0) return { index }
  const previous = ids[index - 1]
  const next = ids[index + 1]
  return {
    index,
    ...(previous !== undefined ? { previous } : {}),
    ...(next !== undefined ? { next } : {}),
  }
}
