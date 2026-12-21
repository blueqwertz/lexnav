import { citation } from './quick-citation'

/** Ziffer, Litera, Satz and `idgF` refine the provision; the reader can only jump to the Absatz. */
const refinements = /(?<![\p{L}\p{N}])(?:z(?:iff(?:er)?)?\.?\s*\d+[a-z]?|lit(?:era)?\.?\s*[a-z]{1,2}|satz\s*\d+|nr\.?\s*\d+|i\.?\s?d\.?\s?g\.?\s?f\.?|(?<!a\.\s?)ff?\.?)(?![\p{L}\p{N}])/giu

function remainder(text: string, parsed: ReturnType<typeof citation>) {
  let rest = text
  for (const part of [...parsed.parts].sort((a, b) => b.start - a.start)) {
    rest = rest.slice(0, part.start) + ' ' + rest.slice(part.end)
  }
  return rest.replace(refinements, ' ')
}

/** `§ 12 a abgb.` → `§ 12a ABGB`: a bare citation in the spelling the rules know best. */
export function canonicalQuery(text: string) {
  const parsed = citation(text)
  const law = parsed.parts.find(part => part.kind === 'law')
  if (!parsed.law || !parsed.section || !law || /[\p{L}\p{N}§]/u.test(remainder(text, parsed))) return
  if (parsed.parts.some(part => part.kind !== 'law' && part.kind !== 'section')) return
  return `${parsed.section.label} ${law.label}`
}
