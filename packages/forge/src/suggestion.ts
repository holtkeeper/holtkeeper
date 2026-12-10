/**
 * Where a review comment's `suggestion` goes inside its `body`: adapters that render suggestions
 * as part of the text put the block in place of this marker, so it can sit right under the
 * finding instead of after the buttons; without the marker the block follows the body.
 */
export const SUGGESTION_SLOT = '<!-- holtkeeper:suggestion -->'
