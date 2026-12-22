import { ConfluenceInputError } from './errors.ts'
import { normalizeStorage } from './markers.ts'
import { extractHeadingList } from './storage-view.ts'
import { decodeEntities, isBalanced } from './xml.ts'

const stripTags = (html: string): string =>
  decodeEntities(html.replace(/<[^>]+>/gu, ' '))
    .replace(/\s+/gu, ' ')
    .trim()

const normalizeHeading = (text: string): string => text.replace(/\s+/gu, ' ').trim().toLowerCase()

export function replaceHeadingSectionInStorage(
  storageXhtml: string,
  heading: string,
  replacementStorage: string,
): { body: string; changed: boolean; matchedHeading: string } {
  if (!isBalanced(replacementStorage)) {
    throw new ConfluenceInputError('replacement content is not well-formed storage XHTML')
  }
  const needle = normalizeHeading(heading)
  if (!needle) throw new ConfluenceInputError('heading must not be empty')

  const headingRe = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/giu
  const matches = [...storageXhtml.matchAll(headingRe)].map((match) => ({
    level: Number(match[1]),
    title: stripTags(match[2]!),
    start: match.index,
    end: match.index + match[0].length,
  }))

  const targetIndex = matches.findIndex((item) => normalizeHeading(item.title) === needle)
  if (targetIndex === -1) {
    const available = extractHeadingList(storageXhtml)
      .map((item) => item.title)
      .slice(0, 20)
    throw new ConfluenceInputError(
      `Heading "${heading}" was not found.${available.length ? ` Available headings: ${available.join(', ')}` : ''}`,
    )
  }

  const target = matches[targetIndex]!
  const nextBoundary = matches.slice(targetIndex + 1).find((item) => item.level <= target.level)
  const startsWithHeading = /^\s*<h[1-6]\b/iu.test(replacementStorage)
  const sliceStart = startsWithHeading ? target.start : target.end
  const sliceEnd = nextBoundary ? nextBoundary.start : storageXhtml.length
  const current = storageXhtml.slice(sliceStart, sliceEnd)

  if (normalizeStorage(current) === normalizeStorage(replacementStorage)) {
    return { body: storageXhtml, changed: false, matchedHeading: target.title }
  }

  return {
    body: storageXhtml.slice(0, sliceStart) + replacementStorage + storageXhtml.slice(sliceEnd),
    changed: true,
    matchedHeading: target.title,
  }
}

export function appendToStorage(storageXhtml: string, additionStorage: string): string {
  if (!isBalanced(additionStorage)) {
    throw new ConfluenceInputError('content to append is not well-formed storage XHTML')
  }
  return `${storageXhtml}${storageXhtml && !storageXhtml.endsWith('\n') ? '\n' : ''}${additionStorage}`
}
