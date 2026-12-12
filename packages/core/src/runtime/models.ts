// Plain data types shared by core and UI (port of ris_core/models.py). Field names are the
// Python ones (snake_case): they go to the renderer unchanged, as the bridge sent them.

export type Kind = 'norm' | 'law' | 'decision' | 'bgbl' | 'regv' | 'findok' | 'eu' | 'search'
export const KINDS: Kind[] = ['norm', 'law', 'decision', 'bgbl', 'regv', 'findok', 'eu', 'search']

export function isKind(v: unknown): v is Kind {
  return typeof v === 'string' && (KINDS as string[]).includes(v)
}

/** A precise request derived from the user's quick-search input. */
export interface Query {
  kind: Kind
  law: string | null
  section: string | null
  section_type: string
  court: string | null
  gz: string | null
  rs: string | null
  ecli: string | null
  bgbl_teil: string | null
  bgbl_nr: string | null
  bgbl_jahr: string | null
  gp: string | null
  doc_nr: string | null
  celex: string | null
  case: string | null
  badge: string | null
  text: string | null
  note: string
}

export const QUERY_FIELDS = ['kind', 'law', 'section', 'section_type', 'court', 'gz', 'rs', 'ecli', 'bgbl_teil', 'bgbl_nr',
  'bgbl_jahr', 'gp', 'doc_nr', 'celex', 'case', 'badge', 'text', 'note'] as const

export function Q(kind: Kind, f: Partial<Omit<Query, 'kind'>> = {}): Query {
  return {
    kind,
    law: f.law ?? null,
    section: f.section ?? null,
    section_type: f.section_type ?? 'Paragraph',
    court: f.court ?? null,
    gz: f.gz ?? null,
    rs: f.rs ?? null,
    ecli: f.ecli ?? null,
    bgbl_teil: f.bgbl_teil ?? null,
    bgbl_nr: f.bgbl_nr ?? null,
    bgbl_jahr: f.bgbl_jahr ?? null,
    gp: f.gp ?? null,
    doc_nr: f.doc_nr ?? null,
    celex: f.celex ?? null,
    case: f.case ?? null,
    badge: f.badge ?? null,
    text: f.text ?? null,
    note: f.note ?? ''
  }
}

export function queryLabel(q: Query): string {
  const k = q.kind
  if (k === 'norm') {
    const sym = q.section_type === 'Artikel' ? 'Art' : '§'
    return `${sym} ${q.section} ${q.law}`
  }
  if (k === 'law') return `${q.law} (Gesetz)`
  if (k === 'decision') return q.rs || q.gz || q.ecli || `Judikatur: ${q.text}`
  if (k === 'bgbl') return `BGBl. ${q.bgbl_teil} Nr. ${q.bgbl_nr}/${q.bgbl_jahr}`
  if (k === 'regv') {
    if (q.doc_nr) return `RV ${q.doc_nr} d.B. ${q.gp || ''}. GP`.replace(' . GP', '')
    return `RV: ${q.text}`
  }
  if (k === 'eu') {
    if (q.section) {
      const sym = q.section_type === 'Erwägungsgrund' ? 'ErwG' : 'Art'
      return `${sym} ${q.section} ${q.law || q.celex}`
    }
    if (q.case) return q.case + (q.badge === 'GA' ? ' (Schlussanträge)' : '')
    if (q.ecli) return q.ecli
    if (q.law) return q.law
    if (q.celex) return `CELEX ${q.celex}`
    return `EU: ${q.text}`
  }
  if (k === 'findok') {
    if (q.law) return `${q.law}` + (q.section ? ` Rz ${q.section}` : '')
    if (q.gz) return `Findok GZ ${q.gz}`
    return `Findok: ${q.text}`
  }
  return `Suche: ${q.text}`
}

/** One document reference from a search. */
export interface Hit {
  doc_id: string
  kind: Kind
  title: string
  subtitle: string
  xml_url: string | null
  html_url: string | null
  web_url: string | null
  gesetzesnummer: string | null
  abbr: string | null
  section: string | null
  section_num: string | null
  court_app: string | null
  gz: string | null
  date: string | null
  doc_type: string | null

  meta: Record<string, any>
}

export const HIT_FIELDS = ['doc_id', 'kind', 'title', 'subtitle', 'xml_url', 'html_url', 'web_url', 'gesetzesnummer', 'abbr',
  'section', 'section_num', 'court_app', 'gz', 'date', 'doc_type', 'meta'] as const

export function H(doc_id: string, kind: Kind, title: string, subtitle = '', f: Partial<Omit<Hit, 'doc_id' | 'kind' | 'title' | 'subtitle'>> = {}): Hit {
  return {
    doc_id,
    kind,
    title,
    subtitle,
    xml_url: f.xml_url ?? null,
    html_url: f.html_url ?? null,
    web_url: f.web_url ?? null,
    gesetzesnummer: f.gesetzesnummer ?? null,
    abbr: f.abbr ?? null,
    section: f.section ?? null,
    section_num: f.section_num ?? null,
    court_app: f.court_app ?? null,
    gz: f.gz ?? null,
    date: f.date ?? null,
    doc_type: f.doc_type ?? null,
    meta: f.meta ?? {}
  }
}

/** A renderable unit of a document. */
export interface Block {
  style: string
  text: string
  indent: number
}

export function B(style: string, text: string, indent = 0): Block {
  return { style, text, indent }
}

export interface Document {
  doc_id: string
  kind: Kind
  title: string
  blocks: Block[]
  hit: Hit | null
  heading: string | null
  meta: [string, string][]
  pdf_url: string | null
}

export function Doc(doc_id: string, kind: Kind, title: string, blocks: Block[], hit: Hit | null = null, heading: string | null = null,
  meta: [string, string][] = [], pdf_url: string | null = null): Document {
  return { doc_id, kind, title, blocks, hit, heading, meta, pdf_url }
}
