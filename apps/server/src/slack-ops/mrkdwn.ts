const splitTableCells = (line: string): string[] => {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
  const cells: string[] = []
  let current = ''
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === '\\' && trimmed[i + 1] === '|') {
      current += '|'
      i += 1
      continue
    }
    if (ch === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells
}

const isTableRow = (line: string): boolean => /^\s*\|(.+)\|\s*$/u.test(line)

const isTableSeparator = (line: string): boolean => {
  const trimmed = line.trim()
  return /^\|[\s:|-]+\|$/u.test(trimmed) && trimmed.includes('-')
}

const convertTables = (text: string): string => {
  const lines = text.split('\n')
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const headerLine = lines[i] ?? ''
    const sepLine = lines[i + 1] ?? ''
    if (
      i + 2 < lines.length &&
      isTableRow(headerLine) &&
      isTableSeparator(sepLine) &&
      isTableRow(lines[i + 2] ?? '')
    ) {
      const headers = splitTableCells(headerLine)
      i += 2
      while (i < lines.length && isTableRow(lines[i] ?? '')) {
        const cells = splitTableCells(lines[i] ?? '')
        const lead = cells[0] ?? ''
        const formattedLead = lead.includes('`') || lead.startsWith('*') ? lead : `*${lead}*`
        const rest: string[] = []
        for (let col = 1; col < cells.length; col++) {
          const val = cells[col] ?? ''
          if (!val) continue
          const header = headers[col] ?? ''
          rest.push(header ? `${header}: ${val}` : val)
        }
        out.push(rest.length ? `• ${formattedLead} — ${rest.join(' · ')}` : `• ${formattedLead}`)
        i += 1
      }
      continue
    }
    out.push(headerLine)
    i += 1
  }
  return out.join('\n')
}

export function toSlackMrkdwn(input: string): string {
  const normalized = input.replaceAll('\r\n', '\n')
  const fences: string[] = []
  const withoutFences = normalized.replace(/```[\s\S]*?```/gu, (match) => {
    const token = `@@HKFENCE${fences.length}@@`
    fences.push(match)
    return token
  })

  const withoutTables = convertTables(withoutFences)

  const codes: string[] = []
  const withoutCodes = withoutTables.replace(/`[^`\n]+`/gu, (match) => {
    const token = `@@HKCODE${codes.length}@@`
    codes.push(match)
    return token
  })

  let formatted = withoutCodes
    .replace(/^\s*#{1,6}\s+(.+?)\s*$/gmu, '*$1*')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/gu, '<$2|$1>')
    .replace(/\*\*([^\n*]+?)\*\*/gu, '*$1*')
    .replace(/__([^\n_]+?)__/gu, '*$1*')

  formatted = formatted.replace(/@@HKCODE(\d+)@@/gu, (_, idx) => codes[Number(idx)] ?? '')
  formatted = formatted.replace(/@@HKFENCE(\d+)@@/gu, (_, idx) => fences[Number(idx)] ?? '')
  return formatted.replace(/\n{3,}/gu, '\n\n').trim()
}
