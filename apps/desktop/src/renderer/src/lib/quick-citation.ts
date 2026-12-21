import catalog from '../../../../../../packages/core/src/runtime/lawcatalog.json'

type LawTitle = { key: string; title: string; source: string }
type Span = { start: number; end: number }
export type CitationPart = Span & { kind: 'law' | 'section' | 'paragraph' | 'court' | 'since' | 'fassung'; label: string }

const laws: LawTitle[] = catalog.map(([key, title, , , source]) => ({ key, title, source }))
const fold = (text: string) => text.toLowerCase().replace(/\s+/g, ' ')
const keys = new Map(laws.map((law) => [fold(law.key), law]))
/** Spelling shown for a key that is not the catalogue's own, e.g. `EStG` for `EStG 1988`. */
const spelled = new Map<string, string>()
const aliases: Record<string, string> = { bvg: 'B-VG', mrk: 'EMRK' }
// Lawyers cite `§ 16 EStG` and `§ 2 StVO`; the catalogue keys carry the year of the Stammfassung.
for (const law of laws) {
  const base = /^(.+) (?:19|20)\d{2}$/.exec(law.key)?.[1]
  if (base && !keys.has(fold(base)) && laws.filter(other => other.key.startsWith(base + ' ')).length === 1) {
    aliases[fold(base)] = law.key
    spelled.set(fold(base), base)
  }
}
for (const [alias, key] of Object.entries(aliases)) {
  const law = keys.get(fold(key))
  if (law) keys.set(alias, law)
}
/** Ordinary words that are also abbreviations: recognized only as written in the catalogue. */
const caseSensitive = new Set(['arg', 'weg', 'no', 'mar', 'reach', 'dora'])
/** `§ 1 weg`: right after a marked provision such a word can only be the law. */
const afterProvision = /(?:§|paragraph|par\.|art(?:ikel)?\.?)\s*\d+[a-z]{0,2}(?:\s+(?:abs(?:atz)?\.?|z(?:iff(?:er)?)?\.?|lit(?:era)?\.?)\s*\d+[a-z]?)*\s+$/iu
/** `ABGB 200 Jahre`: a quantity, not a provision (unless marked with § or Art.). */
const unit = /^\s*(?:jahr(?:e|en)?|monat(?:e|en)?|tag(?:e|en)?|wochen?|stunden?|minuten?|euro|eur|€|%|prozent|mio\.?|million(?:en)?|mrd\.?|milliarden?|cent|km|kg|qm|m²|ha|personen|mal|stück|seiten?)(?![\p{L}\p{N}])/iu

const lawPattern = new RegExp(
  `(?<![\\p{L}\\p{N}/-])(?:${[...keys.keys()].sort((a, b) => b.length - a.length)
    .map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(' ', '\\s+')).join('|')})(?![\\p{L}\\p{N}/-])`,
  'giu'
)
const sectionPattern = /(?<![\p{L}\p{N}/§-])(?:(§§?|paragraph|par\.|art(?:ikel)?\.?|anl(?:age)?\.?)\s*)?(\d+(?:(?!ff(?![\p{L}\p{N}]))[a-z]{1,2}|\s[a-eg-y](?=$|[\s,;:)])(?!\s*\d))?)(?=ff\.?(?![\p{L}\p{N}/-])|(?![\p{L}\p{N}/-]))/giu
const subPattern = /(?<!\p{L})(?:abs(?:atz)?\.?|z(?:iff(?:er)?)?\.?|lit(?:era)?\.?|satz|nr\.)\s+\d+[a-z]?/giu
const articleLaws = new Set(['B-VG', 'EMRK', 'StGG', 'BVG-Kinderrechte', 'PersFrG', 'OHG-BVG'])

const courts = ['OGH', 'VfGH', 'VwGH', 'BVwG', 'LVwG']
const courtLabels = new Map(courts.map(court => [court.toLowerCase(), court]))
const courtPattern = new RegExp(`\\b(?:${courts.join('|')})\\b`, 'gi')

function range(match: RegExpMatchArray): Span {
  return { start: match.index!, end: match.index! + match[0].length }
}

export function citation(text: string) {
  const matches = [...text.matchAll(lawPattern)].filter(match => {
    const key = fold(match[0])
    return !caseSensitive.has(key) || match[0].replace(/\s+/g, ' ') === (spelled.get(key) ?? keys.get(key)!.key) ||
      afterProvision.test(text.slice(0, match.index))
  }).map((match) => ({
    ...range(match), law: keys.get(fold(match[0]))!, label: spelled.get(fold(match[0]))
  }))
  const parts: CitationPart[] = matches.map(({ start, end, law, label }) => ({ start, end, kind: 'law', label: label ?? law.key }))
  const unique = matches.length === 1 ? matches[0] : undefined
  const subsections = [...text.matchAll(subPattern)].map(range)
  const date = /(?<![\p{L}\p{N}])(?:fassung(?:\s+(?:vom|zum|am))?|idf\.?|i\.\s?d\.\s?f\.?|stand(?:\s+(?:vom|zum|am))?)\s+(\d{4}-\d{2}-\d{2}|\d{1,2}\.\s?\d{1,2}\.\s?\d{4}|\d{4})(?![\p{L}\p{N}])/iu.exec(text)
  const german = date && /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})$/.exec(date[1])
  const fassung = german ? `${german[3]}-${german[2].padStart(2, '0')}-${german[1].padStart(2, '0')}` : date?.[1]
  const since = /(?<![\p{L}\p{N}])(?:seit|ab)\s+((?:19|20)\d{2})(?![\p{L}\p{N}.-])/iu.exec(text)
  const courtMatches = [...text.matchAll(courtPattern)]
  // `OGH … OGH` names one court; two different courts are no filter.
  const court = new Set(courtMatches.map(match => match[0].toLowerCase())).size === 1 ? courtMatches : []
  // `§ 879 (3) ABGB`: Absatz in parentheses right after the number.
  const parenthesized = [...text.matchAll(/(?<=\d[a-z]{0,2}\s?)\((\d+[a-z]?)\)/giu)]
  const filters = [date, since, ...parenthesized].flatMap(filter => filter ? [range(filter)] : [])
  const numbers = [...text.matchAll(sectionPattern)].filter(match => {
    const span = range(match)
    if (!match[1] && unit.test(text.slice(span.end))) return false
    return ![...matches, ...subsections, ...filters].some(other =>
      span.start < other.end && span.end > other.start)
  })
  const sections = unique && unique.law.source !== 'findok' ? numbers.filter((match) => {
    const span = range(match)
    if (match[1]) return true
    const between = span.end <= unique.start
      ? text.slice(span.end, unique.start)
      : text.slice(unique.end, span.start)
    return !between.replace(subPattern, '').trim()
  }) : []
  const sectionMatch = sections.find((match) => match[1]) ?? (sections.length === 1 ? sections[0] : undefined)
  const section = sectionMatch && unique ? {
    ...range(sectionMatch),
    kind: 'section' as const,
    label: `${sectionMatch[1] === '§§' ? '§§' : /^(?:§|par)/i.test(sectionMatch[1] ?? '') ? '§'
      : /^anl/i.test(sectionMatch[1] ?? '') ? 'Anlage'
        : sectionMatch[1] || unique.law.source === 'eu' || articleLaws.has(unique.law.key) ? 'Art.' : '§'} ${sectionMatch[2].replace(/\s+/g, '').toLowerCase()}`
  } : undefined
  if (section) {
    parts.push(section)
    if (unique?.law.source === 'ris') {
      for (const match of court) parts.push({ ...range(match), kind: 'court', label: courtLabels.get(match[0].toLowerCase())! })
      if (since) parts.push({ ...range(since), kind: 'since', label: `seit ${since[1]}` })
      if (date) parts.push({ ...range(date), kind: 'fassung', label: `Fassung ${german ? `${+german[1]}.${+german[2]}.${german[3]}` : fassung}` })
    }
  }
  const provisional = section ? [] : numbers.filter(match => {
    if (match[1]) return true
    if (matches.length || text.slice(0, match.index).trim()) return false
    const rest = fold(text.slice(range(match).end).replace(subPattern, '').trim())
    return !rest || /^abs(?:atz)?\.?$/i.test(rest) || [...keys.keys()].some(key => key.startsWith(rest))
  })
  for (const match of provisional) parts.push({ ...range(match), kind: 'section', label: match[0] })
  if (section || provisional.length) {
    for (const match of text.matchAll(/\babs(?:atz)?\.?\s+(\d+[a-z]?)\b/gi)) {
      parts.push({ ...range(match), kind: 'paragraph', label: `Abs. ${match[1]}` })
    }
    const anchorEnd = section?.end ?? (provisional.length ? range(provisional[0]).end : undefined)
    for (const match of parenthesized) {
      if (anchorEnd !== undefined && !text.slice(anchorEnd, match.index).trim()) {
        parts.push({ ...range(match), kind: 'paragraph', label: `Abs. ${match[1]}` })
      }
    }
  }
  return { law: unique?.law, fassung, section, parts: parts.sort((a, b) => a.start - b.start) }
}
