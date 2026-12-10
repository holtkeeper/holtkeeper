const words = (text: string) =>
  new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean),
  )

/** Shared words over the longer text's words, 0 to 1, ignoring case and punctuation. */
export function wordOverlap(a: string, b: string): number {
  const left = words(a)
  const right = words(b)
  const longer = Math.max(left.size, right.size)
  if (!longer) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared++
  return shared / longer
}

/** Share of the words of `part` that `whole` also has, 0 to 1, ignoring case and punctuation. */
export function wordCoverage(part: string, whole: string): number {
  const wanted = words(part)
  if (!wanted.size) return 0
  const have = words(whole)
  let shared = 0
  for (const word of wanted) if (have.has(word)) shared++
  return shared / wanted.size
}
