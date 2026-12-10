/** An image as markdown, `![alt](url)`. */
export const imageMarkdown = (alt: string, url: string) => `![${alt}](${url})`

/** The image at `url` linked to `href`, or the bare image without a target. */
export const linkedImage = (alt: string, url: string, href?: string) =>
  href ? `[${imageMarkdown(alt, url)}](${href})` : imageMarkdown(alt, url)

/**
 * `url` with a `v` query parameter that names `state` (any text describing what the image
 * shows), so an edited note whose image may look different uses a new URL and the browser does
 * not reuse the copy it drew before. The same `state` always gives the same URL.
 */
export function versionedUrl(url: string, state: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < state.length; index += 1) {
    hash ^= state.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${url}${url.includes('?') ? '&' : '?'}v=${(hash >>> 0).toString(36)}`
}

/**
 * A linked button of a bot note: label, image (absent: a bold plain link) and target, and the
 * hint that explains it, which `hintedButton` puts under the button as plain text.
 */
export interface NoteButton {
  label: string
  href: string
  image?: string
  hint?: string
}

/**
 * What separates neighbouring buttons in a row: a no-break space and a space, about 8 px in
 * GitLab's comment font; a long row wraps after it.
 */
export const BUTTON_SEPARATOR = '&nbsp; '

/** One button as markdown: the image inside a link, or a bold link without an image. */
export const buttonMarkdown = (button: NoteButton) =>
  button.image
    ? linkedImage(button.label, button.image, button.href)
    : `**[${button.label}](${button.href})**`

/**
 * `buttons` side by side as one markdown paragraph, followed by the `below` lines (small print) in
 * the same paragraph after `<br>`, so they sit right under the buttons instead of a paragraph
 * margin away. Separate the row from other blocks with a blank line. The image's alt text inside
 * each link already gives email clients and screen readers a clickable label, so no plain-link
 * copy of the row is needed. `''` when there is nothing to show.
 */
export function buttonRow(
  buttons: readonly NoteButton[],
  below: string | readonly string[] = [],
): string {
  const lines = (typeof below === 'string' ? [below] : below).map((line) => line.trim())
  return [buttons.map(buttonMarkdown).join(BUTTON_SEPARATOR), ...lines]
    .filter(Boolean)
    .join('<br>\n')
}

/**
 * One button with its hint on its own line right under it, as small plain text outside the
 * button's link: GitLab cannot center text next to an inline image, and only the button itself
 * should start its action. Without a hint, just the button.
 */
export const hintedButton = (button: NoteButton) =>
  buttonRow([button], button.hint ? [`<sub>${button.hint}</sub>`] : [])
