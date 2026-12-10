/** A command a person typed: its name and the words after it. */
export interface CommandLine {
  name: string
  /** Words after the name; double-quoted words keep their spaces, without the quotes. */
  args: string[]
}

/** Splits text into words; `"..."` keeps spaces, `\"` is a quote inside it. */
export function splitWords(text: string): string[] {
  const words: string[] = []
  let current = ''
  let quoted = false
  let started = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index] ?? ''
    if (quoted && char === '\\' && text[index + 1] === '"') {
      current += '"'
      index++
    } else if (char === '"') {
      quoted = !quoted
      started = true
    } else if (!quoted && /\s/.test(char)) {
      if (started) words.push(current)
      current = ''
      started = false
    } else {
      current += char
      started = true
    }
  }
  if (started) words.push(current)
  return words
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The `/<prefix> <name> [args]` command of a message, from its first line that has one; with
 * `mention`, a line starting with `@<mention> <name> [args]` counts too (the handle matched
 * without case); with `bare`, also a message that starts with the name itself (a direct message
 * to the bot, a button). Names are lowercase words with `-` and `_`.
 */
export function parseCommandLine(
  text: string,
  options: { prefix?: string; mention?: string; bare?: boolean } = {},
): CommandLine | undefined {
  const prefix = options.prefix ?? 'holtkeeper'
  const marker = new RegExp(`^\\s*/${prefix}\\s+([a-z][\\w-]*)(.*)$`)
  const mention = options.mention
    ? new RegExp(`^\\s*@${escapeRegExp(options.mention)}\\s+([a-z][\\w-]*)(.*)$`, 'i')
    : undefined
  for (const line of text.split('\n')) {
    const match = marker.exec(line)
    if (match?.[1]) return { name: match[1], args: splitWords(match[2] ?? '') }
    const mentioned = mention?.exec(line)
    if (mentioned?.[1])
      return { name: mentioned[1].toLowerCase(), args: splitWords(mentioned[2] ?? '') }
  }
  if (!options.bare) return undefined
  const match = /^\s*\/?([a-z][\w-]*)(.*)$/s.exec(text)
  if (!match?.[1]) return undefined
  return { name: match[1], args: splitWords((match[2] ?? '').split('\n')[0] ?? '') }
}

/**
 * Options from command arguments: `key=value` pairs by name, `--flag` as `true`, the rest by
 * position onto `names`; when there are more positional arguments than names, the last name gets
 * the rest as a list. Positional arguments without a name are dropped.
 */
export function commandOptions(
  args: readonly string[],
  names: readonly string[] = [],
): Record<string, unknown> {
  const options: Record<string, unknown> = {}
  const positional: string[] = []
  for (const arg of args) {
    const separator = arg.indexOf('=')
    if (/^--[a-z][\w-]*$/i.test(arg)) options[arg.slice(2)] = true
    else if (separator > 0) options[arg.slice(0, separator)] = arg.slice(separator + 1)
    else positional.push(arg)
  }
  names.forEach((name, index) => {
    const isLast = index === names.length - 1
    const values = isLast ? positional.slice(index) : positional.slice(index, index + 1)
    if (values.length === 0) return
    options[name] = isLast && values.length > 1 ? values : values[0]
  })
  return options
}

/**
 * Whether `text` mentions `@username` outside code (fenced blocks and inline code spans) and
 * quoted lines (`> ...`): case-insensitive, and `@username-other` or `@username.dev` are other
 * accounts, not a mention.
 */
export function mentionsBot(text: string, username: string): boolean {
  const visible = text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .split('\n')
    .filter((line) => !/^\s*>/.test(line))
    .join('\n')
  const pattern = new RegExp(`(^|[^\\w@.-])@${escapeRegExp(username)}(?![\\w-]|\\.[\\w])`, 'i')
  return pattern.test(visible)
}
