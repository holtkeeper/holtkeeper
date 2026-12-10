/** Review rules for files matching `glob`, from a REVIEW.md. */
export interface PathInstruction {
  glob: string
  text: string
}

const scopedGlob = (glob: string, folder: string | undefined) => {
  const plain = glob.replace(/^\/+/, '')
  return folder ? `${folder}/${plain}` : plain
}

const sectionLines = function* (text: string, heading: RegExp) {
  let inSection = false
  let fence = false
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence
    if (fence) continue
    const match = /^#{1,6}\s+(.*)$/.exec(line.trim())
    if (match) {
      inSection = heading.test(match[1] ?? '')
      continue
    }
    if (inSection) yield line
  }
}

/**
 * Rules listed under a `## Paths` (or `## Path instructions`) heading of a REVIEW.md, one per
 * bullet as `` - `glob`: rule ``; indented lines below a bullet continue its rule. A nested
 * REVIEW.md passes its `folder`, which prefixes every glob.
 */
export function pathInstructionsInReviewMd(text: string, folder?: string): PathInstruction[] {
  const rules: PathInstruction[] = []
  for (const line of sectionLines(text, /^paths?\b/i)) {
    const bullet = /^[-*]\s+`?([^`\s:]+)`?\s*:\s*(.*)$/.exec(line)
    const last = rules.at(-1)
    if (bullet?.[1])
      rules.push({ glob: scopedGlob(bullet[1], folder), text: bullet[2]?.trim() ?? '' })
    else if (last && /^\s+\S/.test(line)) last.text = `${last.text} ${line.trim()}`.trim()
  }
  return rules.filter((rule) => rule.text)
}

/**
 * Path globs listed under a `## Ignore` (or `## Skip`) heading of a REVIEW.md, one per bullet,
 * with or without backticks. A nested REVIEW.md passes its `folder`, which prefixes every glob.
 */
export function ignoredInReviewMd(text: string, folder?: string): string[] {
  const globs: string[] = []
  for (const line of sectionLines(text, /^(ignore|skip)\b/i)) {
    const bullet = /^\s*[-*]\s+`?([^`\s]+)`?/.exec(line)
    if (bullet?.[1]) globs.push(scopedGlob(bullet[1], folder))
  }
  return globs
}
