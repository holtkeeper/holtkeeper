/** Lowercase words of `text`: letters, digits and underscores; everything else separates. */
export const searchWords = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []
