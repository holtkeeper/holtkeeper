/** A linked button of a bot note: label, image (absent: a bold plain link) and target. */
export interface NoteButton {
  label: string
  href: string
  image?: string
}

/**
 * What separates neighbouring buttons in a row: a no-break space and a space, about 8 px in
 * GitLab's comment font; a long row wraps after it.
 */
export const BUTTON_SEPARATOR = '&nbsp; '

/** One button as markdown: the image inside a link, or a bold link without an image. */
export const buttonMarkdown = (button: NoteButton) =>
  button.image
    ? `[![${button.label}](${button.image})](${button.href})`
    : `**[${button.label}](${button.href})**`

/**
 * `buttons` side by side as one markdown paragraph, followed by the `below` lines (small print
 * such as `linkLine`) in the same paragraph after `<br>`, so they sit right under the buttons
 * instead of a paragraph margin away. Separate the row from other blocks with a blank line.
 * `''` when there is nothing to show.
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

/** The buttons as plain links in one `<sub>` line, for email, notifications and screen readers. */
export const linkLine = (buttons: readonly NoteButton[]) =>
  buttons.length
    ? `<sub>${buttons.map((button) => `[${button.label}](${button.href})`).join(' · ')}</sub>`
    : ''
