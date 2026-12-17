// Filter chips of the start page: each chip is a query prefix the core understands.

export const START_FILTERS = [
  { id: 'alle', label: 'Alle', prefix: '' },
  { id: 'jud', label: 'Judikatur', prefix: 'jud ' },
  { id: 'bgbl', label: 'BGBl', prefix: 'bgbl ' },
  { id: 'findok', label: 'Findok', prefix: 'findok ' },
  { id: 'rv', label: 'Regierungsvorlagen', prefix: 'rv ' }
] as const

/**
 * The query to search for: `text` with `prefix` in front, unless it already starts with that
 * prefix (case-insensitive). Returns the trimmed text; empty input stays empty.
 */
export function withFilter(text: string, prefix: string): string {
  const t = text.trim()
  if (!prefix || !t) return t
  const head = prefix.trim().toLowerCase()
  const lower = t.toLowerCase()
  if (lower === head || lower.startsWith(head + ' ')) return t
  return prefix + t
}
