// Amendments of a § (BGBl), its versions (Fassungen), diffs, case law citing it, watchlist.
// Port of ris_core/history.py.

import { type RisClient, RisError, normXmlUrl, parseBrkons } from './api.ts'
import { SequenceMatcher } from './difflib.ts'
import { B, Doc, H, type Block, type Document, type Hit, isKind } from './models.ts'
import type { Store } from './store.ts'
import { lawBlocks } from './xmlparse.ts'
import { findall, gatherSettled, int, isSpace, match, now, py, sortedBy, strip, today } from './pyre.ts'

const HISTORY_MAX_AGE = 24 * 3600
const JUD_MAX_AGE = 24 * 3600
const WATCH_INTERVAL = 6 * 3600

export interface NavLike {
  store: Store
  ris: RisClient
  xml(docId: string, url: string): Promise<string>
}

// ---------------------------------------------------------------------- Kundmachungsorgan
const ORGAN = '(BGBl\\.?|JGS|RGBl\\.?|StGBl\\.?|dRGBl\\.?|GBlÖ|GBl\\.?\\s*Ö\\.?|LGBl\\.?)'
const RE_REF = py(ORGAN + '\\s*(I{1,3}|[123])?\\s*(?:Nr\\.?|S\\.)?\\s*(\\d+)\\s*/\\s*(\\d{4})', 'i')
const RE_LAST = py('zuletzt\\s+geändert\\s+durch\\s+(.+)$', 'is')

export interface GRef {
  organ: string
  teil: string
  nr: string
  jahr: string
}

export function refLabel(r: GRef): string {
  return `${r.organ}${r.teil ? ` ${r.teil}` : ''} Nr. ${r.nr}/${r.jahr}`
}

export function refQuery(r: GRef): string | null {
  if (!r.organ.toLowerCase().startsWith('bgbl')) return null
  return `bgbl${r.teil ? ` ${r.teil.toLowerCase()}` : ''} ${r.nr}/${r.jahr}`
}

export function refCite(r: GRef): string {
  return `${r.organ.replace(/\.+$/, '')}${r.teil ? ` ${r.teil}` : ''} ${r.jahr}/${r.nr}`
}

export interface Kundmachung {
  stamm: GRef | null
  last: GRef | null
  raw: string
}

function ref(m: RegExpExecArray): GRef {
  let organ = m[1].replaceAll(' ', '')
  if (!organ.endsWith('.') && ['bgbl', 'rgbl', 'stgbl', 'drgbl', 'lgbl'].includes(organ.toLowerCase())) organ += '.'
  organ = ({ 'bgbl.': 'BGBl.', 'rgbl.': 'RGBl.', 'stgbl.': 'StGBl.', 'drgbl.': 'dRGBl.', jgs: 'JGS', 'lgbl.': 'LGBl.' } as Record<string, string>)[organ.toLowerCase()] ?? organ
  let teil = (m[2] || '').toUpperCase()
  teil = ({ '1': 'I', '2': 'II', '3': 'III' } as Record<string, string>)[teil] ?? teil
  return { organ, teil, nr: String(int(m[3])), jahr: m[4] }
}

export function parseKundmachung(text: string | null | undefined): Kundmachung | null {
  text = strip((text || '').replace(/\s+/gu, ' '))
  if (!text) return null
  let last: GRef | null = null
  let head = text
  const lm = py(RE_LAST.source, 'is').exec(text)
  if (lm) {
    head = text.slice(0, lm.index)
    const refs = [...lm[1].matchAll(new RegExp(RE_REF.source, 'giu'))]
    if (refs.length) last = ref(refs[refs.length - 1] as RegExpExecArray)
  }
  const sm = new RegExp(RE_REF.source, 'iu').exec(head)
  const stamm = sm ? ref(sm) : null
  if (stamm === null && last === null) return null
  return { stamm, last, raw: text }
}

export function german(iso: string | null | undefined): string {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null
  if (m) return `${m[3]}.${m[2]}.${m[1]}`
  return iso || ''
}

export function changeLine(k: Kundmachung, inForce: string | null | undefined): string {
  const when = inForce ? ` (in Kraft ${(inForce || '').includes('-') ? german(inForce) : inForce})` : ''
  if (k.last) return `geändert durch ${refLabel(k.last)}${when}`
  if (k.stamm) return `Stammfassung ${refLabel(k.stamm)}${when}`
  return k.raw
}

function normMeta(doc: Document): [string, string | null] {
  const meta = (doc.hit ? doc.hit.meta : {}) || {}
  const kund = meta.Kundmachung || meta.kundmachung || ''
  const inForce = meta['In Kraft seit'] || (doc.hit ? doc.hit.date : null)
  return [kund, inForce ?? null]
}

export function serRef(r: GRef | null): Record<string, unknown> | null {
  if (r === null) return null
  return { organ: r.organ, teil: r.teil, nr: r.nr, jahr: r.jahr, label: refLabel(r), query: refQuery(r), cite: refCite(r) }
}

export function normInfo(doc: Document): Record<string, unknown> {
  const [kund, inForce] = normMeta(doc)
  const k = parseKundmachung(kund)
  const meta = (doc.hit ? doc.hit.meta : {}) || {}
  return {
    kundmachung: kund, in_force: inForce, out_of_force: meta['Außer Kraft'] ?? null, beachte: meta.Beachte ?? null,
    stamm: k ? serRef(k.stamm) : null, last: k ? serRef(k.last) : null, text: k ? changeLine(k, inForce) : null
  }
}

export function changedOf(doc: Document): Record<string, unknown> | null {
  if (!doc.hit || doc.kind !== 'norm') return null
  const [kund, inForce] = normMeta(doc)
  const k = parseKundmachung(kund)
  if (!k) return null
  return { stamm: serRef(k.stamm), last: serRef(k.last), in_force: inForce ? german(inForce) : '', text: changeLine(k, inForce) }
}

export function citation(doc: Document): string {
  const h = doc.hit
  if (h && doc.kind === 'norm' && h.section) {
    const base = strip(`${h.section} ${h.abbr || ''}`)
    const k = parseKundmachung(normMeta(doc)[0])
    if (k && k.last) return `${base} idF ${refCite(k.last)}`
    return base
  }
  if (h && doc.kind === 'decision' && h.gz) {
    const court = h.meta.gericht || (h.title ? h.title.split(' ')[0] : '')
    const date = h.date ? german(h.date) : ''
    const rs = h.doc_type === 'Rechtssatz' && h.meta.rechtssaetze?.length ? ` (${h.meta.rechtssaetze[0]})` : ''
    return strip(`${court} ${date}, ${h.gz}${rs}`.replaceAll('  ', ' '), ' ,')
  }
  return doc.title
}

export function changeHits(doc: Document): Hit[] {
  const out: Hit[] = []
  if (doc.kind !== 'norm' || !doc.hit) return out
  const [kund, inForce] = normMeta(doc)
  const k = parseKundmachung(kund)
  const when = inForce ? `in Kraft ${german(inForce)}` : ''
  if (k && k.last && refQuery(k.last)) {
    const q = refQuery(k.last)!
    out.push(H(`q:${q}`, 'bgbl', `geändert durch ${refLabel(k.last)}`, [when, 'letzte Änderung dieses §'].filter(Boolean).join(' · '), { meta: { query: q, badge: 'BGBl' } }))
  } else if (k && k.stamm) {
    const q = refQuery(k.stamm)
    out.push(H(`q:${q || refLabel(k.stamm)}`, 'bgbl', `Stammfassung ${refLabel(k.stamm)}`, [when, 'seither unverändert'].filter(Boolean).join(' · '),
      { meta: q ? { query: q, badge: 'BGBl' } : { badge: 'BGBl' } }))
  }
  out.push(H(`hist:${doc.doc_id}`, 'norm', 'Fassungen dieses §', 'alle Fassungen mit Änderungs-BGBl · aufklappen', { meta: { history: doc.doc_id, badge: 'Fassung' } }))
  return out
}

// ---------------------------------------------------------------------- versions
export interface NormVersion {
  doc_id: string
  section: string
  valid_from: string
  valid_to: string | null
  kundmachung: string
  change: Record<string, unknown> | null
  xml_url: string | null
  web_url: string | null
  current: boolean
  never: boolean
  future: boolean
  hit: Record<string, unknown>
}

export function versionSpan(v: NormVersion): string {
  if (v.future && !v.valid_to) return `ab ${german(v.valid_from)}`
  if (!v.valid_to) return v.current ? `${german(v.valid_from)} – heute` : `ab ${german(v.valid_from)}`
  return `${german(v.valid_from)} – ${german(v.valid_to)}`
}

export function versionLabel(v: NormVersion): string {
  const by = (v.change?.label as string) || v.kundmachung
  const what = v.kundmachung.includes('zuletzt geändert') ? 'geändert durch' : 'Stammfassung'
  const tag = v.never ? '  (nie in Kraft)' : v.future ? '  (künftig)' : v.current ? '  (geltend)' : ''
  return `${versionSpan(v)}  ${what} ${by}${tag}`
}

export function versionsFromHits(hits: Hit[], section: string, _currentDoc?: string | null, todayIso?: string): NormVersion[] {
  let out: NormVersion[] = []
  for (const h of hits) {
    if (strip(h.section || '') !== strip(section)) continue
    const kund = h.meta.kundmachung ?? ''
    const k = parseKundmachung(kund)
    const r = k ? k.last || k.stamm : null
    const to = h.meta.ausser_kraft ?? null
    const hit = {
      doc_id: h.doc_id, kind: 'norm', title: h.title, subtitle: h.subtitle, xml_url: h.xml_url, web_url: h.web_url, gesetzesnummer: h.gesetzesnummer,
      abbr: h.abbr, section: h.section, section_num: h.section_num, date: h.date, meta: { kundmachung: kund, 'In Kraft seit': h.date, 'Außer Kraft': to }
    }
    out.push({
      doc_id: h.doc_id, section: h.section || section, valid_from: h.date || '', valid_to: to, kundmachung: kund, change: serRef(r), xml_url: h.xml_url,
      web_url: h.web_url, current: false, never: !!(to && h.date && to < h.date), future: false, hit
    })
  }
  out = sortedBy(out, (v) => [v.valid_from, v.valid_to || '9999', v.doc_id])
  const nowIso = todayIso || today()
  for (const v of out) {
    v.future = v.valid_from > nowIso
    v.current = !v.never && v.valid_from <= nowIso && (!v.valid_to || v.valid_to >= nowIso)
  }
  return out
}

export async function normHistory(nav: NavLike, doc: Document, refresh = false): Promise<NormVersion[]> {
  const h = doc.hit
  if (!h || !h.gesetzesnummer || !h.section) return []
  const key = `hist:${h.gesetzesnummer}:${h.section}`

  let data: any[] | null = refresh ? null : nav.store.cacheGetJson(key, HISTORY_MAX_AGE)
  if (data === null) {
    const num = match(py('\\d*'), h.section_num || h.section.replace(/\D/gu, '') || '')![0] || (h.section_num || '')
    const typ = h.section.startsWith('Art') ? 'Artikel' : h.section.startsWith('Anl') ? 'Anlage' : 'Paragraph'
    const hits = await nav.ris.normVersions(h.gesetzesnummer, num, typ)
    data = hits.map((x) => ({
      doc_id: x.doc_id, section: x.section, date: x.date, xml_url: x.xml_url, web_url: x.web_url, title: x.title, abbr: x.abbr,
      gesetzesnummer: x.gesetzesnummer, section_num: x.section_num, kundmachung: x.meta.kundmachung ?? null, ausser_kraft: x.meta.ausser_kraft ?? null
    }))
    nav.store.cachePutJson(key, data)
  }
  const hits = data.map((d) => H(d.doc_id, 'norm', d.title || '', d.section || '', {
    xml_url: d.xml_url, web_url: d.web_url, gesetzesnummer: d.gesetzesnummer, abbr: d.abbr, section: d.section, section_num: d.section_num, date: d.date,
    meta: { kundmachung: d.kundmachung || '', ausser_kraft: d.ausser_kraft ?? null }
  }))
  return versionsFromHits(hits, h.section, doc.doc_id)
}

/** One version of a § (XML of that Fassung). */
export async function versionDocument(nav: NavLike, hit: Hit): Promise<Document> {
  const url = hit.xml_url || normXmlUrl(hit.doc_id)
  const xml = await nav.xml(hit.doc_id, url)
  const [blocks, meta, heading] = lawBlocks(xml)
  hit.meta = { ...(hit.meta || {}), ...meta }
  const to = hit.meta['Außer Kraft'] || hit.meta.ausser_kraft
  const span = `${german(hit.date)} – ${to ? german(to) : 'heute'}`
  return Doc(hit.doc_id, 'norm', strip(`${hit.section} ${hit.abbr || ''}`) + ` · Fassung ${span}`, blocks, hit, heading, [['Fassung', span]])
}

export async function documentById(nav: NavLike, docId: string): Promise<Document> {
  const xml = await nav.xml(docId, normXmlUrl(docId))
  const [blocks, meta, heading] = lawBlocks(xml)
  return Doc(docId, 'norm', docId, blocks, H(docId, 'norm', '', '', { meta }), heading)
}

// ---------------------------------------------------------------------- diff
const TOKEN = py('\\(\\w{1,4}\\)|\\s+|\\w+|[^\\w\\s]')
const WORD = py('\\w+')
const SEP = '\u0000'

function tokens(texts: string[]): string[] {
  const out: string[] = []
  texts.forEach((t, k) => {
    if (k) out.push(SEP)
    out.push(...findall(TOKEN, t))
  })
  return out
}

const cpLen = (s: string) => [...s].length

function opcodes(ta: string[], tb: string[]): [string, number, number, number, number][] {
  const ops = new SequenceMatcher(ta, tb).getOpcodes().map((o) => [...o]) as [string, number, number, number, number][]
  const size = (o: [string, number, number, number, number]) => Math.max(cpLen(strip(ta.slice(o[1], o[2]).join(''))), cpLen(strip(tb.slice(o[3], o[4]).join(''))))
  let changed = true
  while (changed) {
    changed = false
    for (let k = 1; k < ops.length - 1; k++) {
      const prev = ops[k - 1]
      const eq = ops[k]
      const nxt = ops[k + 1]
      if (eq[0] !== 'equal' || prev[0] === 'equal' || nxt[0] === 'equal') continue
      const toks = ta.slice(eq[1], eq[2])
      if (toks.includes(SEP)) continue
      const text = strip(toks.join(''))
      if (WORD.test(text) && 2 * cpLen(text) >= Math.min(size(prev), size(nxt))) continue
      ops.splice(k - 1, 3, ['replace', prev[1], nxt[2], prev[3], nxt[4]])
      changed = true
      break
    }
  }
  return ops
}

function wlist(text: string): string[] {
  return findall(WORD, text.toLowerCase())
}

function matched(x: string[], y: string[]): number {
  if (!x.length || !y.length) return 0
  return new SequenceMatcher(x, y).getMatchingBlocks().reduce((n, b) => n + b[2], 0)
}

function related(m: number, x: number, y: number): boolean {
  if (x === 0 || y === 0) return x === y
  return m >= 0.5 * Math.min(x, y) && m >= 0.2 * Math.max(x, y)
}

const MERGE_MAX = 3

function groupRange(old: string[], neu: string[]): [number[], number[]][] {
  const n = old.length
  const m = neu.length
  const wo = old.map(wlist)
  const wn = neu.map(wlist)
  const cache = new Map<string, number>()
  const gain = (i: number, k: number, j: number, l: number): number => {
    const key = `${i},${k},${j},${l}`
    const c = cache.get(key)
    if (c !== undefined) return c
    const xs = wo.slice(i, i + k)
    const ys = wn.slice(j, j + l)
    const x = xs.flat()
    const y = ys.flat()
    const g = matched(x, y)
    let ok = related(g, x.length, y.length)
    if (ok && (k > 1 || l > 1)) {
      const single = k > 1 ? y : x
      ok = (k > 1 ? xs : ys).every((p) => p.length > 0 && matched(p, single) >= 0.5 * p.length)
    }
    const v = ok ? g : -1
    cache.set(key, v)
    return v
  }
  const best: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  const moves: [number, number][] = [[1, 1]]
  for (let k = 2; k <= MERGE_MAX; k++) moves.push([k, 1])
  for (let l = 2; l <= MERGE_MAX; l++) moves.push([1, l])
  for (let i = n; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      if (i === n && j === m) continue
      let b = Math.max(i < n ? best[i + 1][j] : -1, j < m ? best[i][j + 1] : -1)
      for (const [k, l] of moves) {
        if (i + k <= n && j + l <= m) {
          const g = gain(i, k, j, l)
          if (g >= 0) b = Math.max(b, g + best[i + k][j + l])
        }
      }
      best[i][j] = b
    }
  }
  const out: [number[], number[]][] = []
  let i = 0
  let j = 0
  const range = (a: number, b: number) => Array.from({ length: b - a }, (_, x) => a + x)
  while (i < n || j < m) {
    let moved = false
    for (const [k, l] of moves) {
      if (i + k <= n && j + l <= m) {
        const g = gain(i, k, j, l)
        if (g >= 0 && best[i][j] === g + best[i + k][j + l]) {
          out.push([range(i, i + k), range(j, j + l)])
          i += k
          j += l
          moved = true
          break
        }
      }
    }
    if (!moved) {
      if (i < n && best[i][j] === best[i + 1][j]) {
        out.push([[i], []])
        i++
      } else {
        out.push([[], [j]])
        j++
      }
    }
  }
  return out
}

/** Paragraph alignment old → new as groups (old indices, new indices). */
export function alignGroups(a: Block[], b: Block[]): [number[], number[]][] {
  const key = (blk: Block) => blk.text.split(/\s+/u).filter(Boolean).join(' ')
  const ka = a.map(key)
  const kb = b.map(key)
  const out: [number[], number[]][] = []
  for (const [tag, i1, i2, j1, j2] of new SequenceMatcher(ka, kb).getOpcodes()) {
    if (tag === 'equal') {
      for (let k = 0; k < i2 - i1; k++) out.push([[i1 + k], [j1 + k]])
      continue
    }
    for (const [xs, ys] of groupRange(ka.slice(i1, i2), kb.slice(j1, j2))) out.push([xs.map((x) => i1 + x), ys.map((y) => j1 + y)])
  }
  return out
}

function count(text: string): number {
  return findall(WORD, text).length
}

interface Seg {
  op: string
  text: string
}

export interface Diff {
  blocks: { style: string; segs: Seg[] }[]
  added: number
  removed: number
  a: string
  b: string
  a_title: string
  b_title: string
}

/** Markup a → b: paragraphs aligned like the side-by-side view, a word diff inside each group. */
export function diffDocs(a: Document, b: Document): Diff {
  const blocks: Diff['blocks'] = []
  let added = 0
  let removed = 0
  for (const [xs, ys] of alignGroups(a.blocks, b.blocks)) {
    if (!ys.length) {
      for (const i of xs) {
        const blk = a.blocks[i]
        blocks.push({ style: blk.style, segs: [{ op: '-', text: blk.text }] })
        removed += count(blk.text)
      }
      continue
    }
    if (!xs.length) {
      for (const j of ys) {
        const blk = b.blocks[j]
        blocks.push({ style: blk.style, segs: [{ op: '+', text: blk.text }] })
        added += count(blk.text)
      }
      continue
    }
    const ta = tokens(xs.map((i) => a.blocks[i].text))
    const tb = tokens(ys.map((j) => b.blocks[j].text))
    const styles = ys.map((j) => b.blocks[j].style)
    let si = 0
    let cur: Seg[] = []
    const push = (op: string, text: string) => {
      if (cur.length && cur[cur.length - 1].op === op) cur[cur.length - 1].text += text
      else cur.push({ op, text })
    }
    const flush = () => {
      blocks.push({ style: styles[si++], segs: cur })
      cur = []
    }
    for (const [tag, i1, i2, j1, j2] of opcodes(ta, tb)) {
      if (tag === 'equal') {
        for (const t of tb.slice(j1, j2)) {
          if (t === SEP) flush()
          else push('=', t)
        }
        continue
      }
      const gone = ta.slice(i1, i2).map((t) => (t === SEP ? ' ' : t)).join('')
      if (strip(gone)) {
        push('-', gone)
        removed += count(gone)
      }
      for (const t of tb.slice(j1, j2)) {
        if (t === SEP) flush()
        else {
          push('+', t)
          added += count(t)
        }
      }
    }
    flush()
  }
  return { blocks, added, removed, a: a.doc_id, b: b.doc_id, a_title: a.title, b_title: b.title }
}

interface Mark {
  start: number
  end: number
  op: string
}

function pairMarks(old: string, neu: string): [Mark[], Mark[]] {
  const ta = findall(TOKEN, old)
  const tb = findall(TOKEN, neu)
  const pa = [0]
  const pb = [0]
  for (const t of ta) pa.push(pa[pa.length - 1] + t.length)
  for (const t of tb) pb.push(pb[pb.length - 1] + t.length)
  const ml: Mark[] = []
  const mr: Mark[] = []
  for (const [tag, i1, i2, j1, j2] of opcodes(ta, tb)) {
    if (tag === 'equal') continue
    if (i2 > i1 && strip(ta.slice(i1, i2).join(''))) ml.push({ start: pa[i1], end: pa[i2], op: '-' })
    if (j2 > j1 && strip(tb.slice(j1, j2).join(''))) mr.push({ start: pb[j1], end: pb[j2], op: '+' })
  }
  const trim = (ms: Mark[], text: string): Mark[] => {
    const out: Mark[] = []
    for (const m of ms) {
      let s = m.start
      let e = m.end
      while (s < e && isSpace(text[s])) s++
      while (e > s && isSpace(text[e - 1])) e--
      if (s < e) out.push({ ...m, start: s, end: e })
    }
    return out
  }
  return [trim(ml, old), trim(mr, neu)]
}

function joined(blocks: Block[], idx: number[]): Block {
  if (idx.length === 1) return blocks[idx[0]]
  const first = blocks[idx[0]]
  return B(first.style, idx.map((i) => blocks[i].text).join('\n'), first.indent)
}

interface SideRow {
  op: string
  old: Block | null
  new: Block | null
  old_marks: Mark[]
  new_marks: Mark[]
}

export function sideBySide(a: Document, b: Document): { rows: SideRow[]; a: string; b: string } {
  const rows: SideRow[] = []
  for (const [xs, ys] of alignGroups(a.blocks, b.blocks)) {
    if (!xs.length || !ys.length) {
      for (const i of xs) {
        const ob = a.blocks[i]
        rows.push({ op: '-', old: ob, new: null, old_marks: strip(ob.text) ? [{ start: 0, end: ob.text.length, op: '-' }] : [], new_marks: [] })
      }
      for (const j of ys) {
        const nb = b.blocks[j]
        rows.push({ op: '+', old: null, new: nb, old_marks: [], new_marks: strip(nb.text) ? [{ start: 0, end: nb.text.length, op: '+' }] : [] })
      }
      continue
    }
    const ob = joined(a.blocks, xs)
    const nb = joined(b.blocks, ys)
    const [ml, mr] = ob.text === nb.text ? [[], []] : pairMarks(ob.text, nb.text)
    rows.push({ op: !ml.length && !mr.length ? '=' : '~', old: ob, new: nb, old_marks: ml, new_marks: mr })
  }
  return { rows, a: a.doc_id, b: b.doc_id }
}

export function sideDocuments(s: ReturnType<typeof sideBySide>, title: string, hit: Hit | null): [Document, Document, (Mark & { block: number; side: string })[]] {
  const left: Block[] = []
  const right: Block[] = []
  const marks: (Mark & { block: number; side: string })[] = []
  s.rows.forEach((r, bi) => {
    left.push(r.old ? B(r.old.style, r.old.text, r.old.indent) : B('gap', ''))
    right.push(r.new ? B(r.new.style, r.new.text, r.new.indent) : B('gap', ''))
    for (const m of r.old_marks) marks.push({ ...m, block: bi, side: 'old' })
    for (const m of r.new_marks) marks.push({ ...m, block: bi, side: 'new' })
  })
  return [Doc(`cmp:${s.a}:${s.b}`, 'norm', title, right, hit), Doc(`cmp-old:${s.a}:${s.b}`, 'norm', title, left, hit), marks]
}

export function diffDocument(d: Diff, title: string, hit: Hit | null): [Document, { block: number; start: number; end: number; op: string }[]] {
  const blocks: Block[] = []
  const marks: { block: number; start: number; end: number; op: string }[] = []
  d.blocks.forEach((blk, bi) => {
    let text = ''
    for (const s of blk.segs) {
      if (s.op !== '=') marks.push({ block: bi, start: text.length, end: text.length + s.text.length, op: s.op })
      text += s.text
    }
    blocks.push(B(blk.style, text))
  })
  return [Doc(`diff:${d.a}:${d.b}`, 'norm', title, blocks, hit), marks]
}

// ---------------------------------------------------------------------- Judikatur zum §
const JUD_APPS = ['Justiz', 'Vwgh', 'Vfgh', 'Bvwg']

export function normQuery(doc: Document): string | null {
  const h = doc.hit
  if (!h || !h.section || !h.abbr) return null
  const m = /^(§|Art\.?|Artikel)\s*(\S+)/u.exec(h.section)
  if (!m) return null
  return `${h.abbr} ${m[1] === '§' ? '§' : 'Art'}${m[2]}`
}

export function hitToCache(h: Hit): Record<string, unknown> {
  const meta: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(h.meta)) if (typeof v === 'string' || Array.isArray(v)) meta[k] = v
  return {
    doc_id: h.doc_id, kind: h.kind, title: h.title, subtitle: h.subtitle, xml_url: h.xml_url, html_url: h.html_url, web_url: h.web_url,
    court_app: h.court_app, gz: h.gz, date: h.date, doc_type: h.doc_type, meta
  }
}


export function hitFromCache(d: any): Hit {
  return H(d.doc_id, isKind(d.kind) ? d.kind : 'decision', d.title ?? '', d.subtitle ?? '', {
    xml_url: d.xml_url, html_url: d.html_url, web_url: d.web_url, court_app: d.court_app, gz: d.gz, date: d.date, doc_type: d.doc_type, meta: d.meta || {}
  })
}

export async function judikatur(nav: NavLike, doc: Document, refresh = false, emit?: (v: unknown) => void): Promise<Hit[]> {
  const norm = normQuery(doc)
  if (!norm) return []
  const key = `jud2:${norm}`
  const cached = refresh ? null : nav.store.cacheGetJson<unknown[]>(key, JUD_MAX_AGE)
  if (cached !== null) return cached.map(hitFromCache)
  let out: Hit[] = []
  await Promise.all(JUD_APPS.map(async (app) => {
    let hits: Hit[]
    try {
      hits = await nav.ris.judikatur(app, { norm, rechtssaetze: true, size: 100 })
    } catch (e) {
      if (e instanceof RisError) return
      throw e
    }
    out.push(...hits)
    if (emit) {
      hits = sortedBy(hits, (h) => h.date || '', true)
      emit({ app, hits: hits.map((h) => ({ ...hitToCache(h), badge_label: h.doc_type === 'Rechtssatz' ? 'RS' : 'Entsch.' })) })
    }
  }))
  out = sortedBy(out, (h) => h.date || '', true)
  nav.store.cachePutJson(key, out.map(hitToCache))
  return out
}

// ---------------------------------------------------------------------- watchlist
export function watchAddNorm(store: Store, doc: Document): Record<string, unknown> {
  const h = doc.hit
  if (!h || !h.gesetzesnummer || !h.section) throw new ValueErr('Nur Bestimmungen eines Gesetzes lassen sich beobachten')
  const [kund] = normMeta(doc)
  store.watchDb()
  const label = strip(`${h.section} ${h.abbr || ''}`)
  const typ = h.section.startsWith('Art') ? 'Artikel' : 'Paragraph'
  store.run("INSERT OR IGNORE INTO watch (kind, gesetzesnummer, section, doc_id, label, typ, seen, seen_doc, current, current_doc, created) VALUES ('norm',?,?,?,?,?,?,?,?,?,?)",
    h.gesetzesnummer, h.section, doc.doc_id, label, typ, kund, doc.doc_id, kund, doc.doc_id, now())
  return { watching: true, label, list: watchList(store) }
}

export function watchAddLaw(store: Store, law: { gesetzesnummer: string; label: string }, session: { complete: boolean; entries: { doc_id: string }[] }): Record<string, unknown> {
  store.watchDb()
  const ids = session.complete ? session.entries.map((e) => e.doc_id).sort() : []
  store.run("INSERT OR IGNORE INTO watch (kind, gesetzesnummer, section, doc_id, label, seen, seen_doc, current, current_doc, created) VALUES ('law',?,'',NULL,?,?,NULL,?,NULL,?)",
    law.gesetzesnummer, law.label, pyJsonList(ids), pyJsonList(ids), now())
  return { watching: true, label: law.label, list: watchList(store) }
}

function pyJsonList(ids: string[]): string {
  return '[' + ids.map((x) => JSON.stringify(x)).join(', ') + ']'
}

export function watchFind(store: Store, kind: string, gnr: string, section: string | null): number | null {
  const r = store.watchDb().one('SELECT id FROM watch WHERE kind=? AND gesetzesnummer=? AND section=?', kind, gnr, section || '')
  return r ? r.id : null
}

export function watchRemove(store: Store, wid: number): void {
  store.watchDb().run('DELETE FROM watch WHERE id=?', wid)
}

export function watchSeen(store: Store, wid: number): void {
  store.watchDb().run('UPDATE watch SET seen=COALESCE(current, seen), seen_doc=COALESCE(current_doc, seen_doc), changed=0, detail=NULL WHERE id=?', wid)
}

export function watchList(store: Store): Record<string, unknown>[] {
  const rows = store.watchDb().all('SELECT * FROM watch ORDER BY changed DESC, label')
  return rows.map((r) => {
    const d: Record<string, unknown> = { ...r }
    d.old_doc_id = r.seen_doc
    d.new_doc_id = r.current_doc
    d.changed = !!r.changed
    if (r.kind === 'law') {
      d.seen = `${JSON.parse(r.seen || '[]').length} Bestimmungen`
      d.current = `${JSON.parse(r.current || '[]').length} Bestimmungen`
    }
    return d
  })
}

export async function watchCheck(nav: NavLike, emit?: (v: unknown) => void, force = false): Promise<Record<string, unknown>> {
  const store = nav.store
  const rows = store.watchDb().all('SELECT * FROM watch')
  const t = now()
  let checked = 0
  await gatherSettled(rows.map(async (r) => {
    if (!force && r.checked && t - r.checked < WATCH_INTERVAL) return
    try {
      let cur: string
      let curDoc: string | null
      let detail: string
      let changed: boolean
      if (r.kind === 'norm') {
        let num = (r.section || '').replace(/^\D*/u, '')
        num = match(py('\\d*'), num)![0] || num
        const [, hits] = await nav.ris.norms(r.gesetzesnummer, num, num, r.typ || 'Paragraph')
        const hit = hits.find((h) => (h.section || '') === r.section)
        if (!hit) {
          cur = 'aufgehoben/nicht mehr geltend'
          curDoc = null
          detail = 'nicht mehr in der geltenden Fassung'
        } else {
          cur = hit.meta.kundmachung ?? ''
          curDoc = hit.doc_id
          const k = parseKundmachung(cur)
          detail = k ? changeLine(k, hit.date) : cur
        }
        changed = curDoc !== r.seen_doc
      } else {
        const hits = await nav.ris.lawToc(r.gesetzesnummer)
        const ids = hits.map((h) => h.doc_id).sort()
        let seen = new Set<string>(JSON.parse(r.seen || '[]'))
        if (!seen.size) {
          seen = new Set(ids)
          store.run('UPDATE watch SET seen=? WHERE id=?', pyJsonList(ids), r.id)
        }
        const neu = hits.filter((h) => !seen.has(h.doc_id))
        const idSet = new Set(ids)
        changed = neu.length > 0 || [...seen].some((x) => !idSet.has(x))
        const names = neu.slice(0, 6).map((h) => h.section || h.doc_id).join(', ') + (neu.length > 6 ? ' …' : '')
        detail = neu.length ? `${neu.length} Bestimmung(en) neu gefasst: ${names}` : changed ? 'Bestimmungen weggefallen' : ''
        cur = pyJsonList(ids)
        curDoc = null
      }
      store.run('UPDATE watch SET current=?, current_doc=?, detail=?, changed=?, checked=? WHERE id=?', cur, curDoc, detail, changed ? 1 : 0, now(), r.id)
      checked++
      emit?.({ id: r.id, changed })
    } catch (e) {
      emit?.({ id: r.id, error: (e as Error).message })
    }
  }))
  const lst = watchList(store)
  return { list: lst, changed: lst.filter((w) => w.changed).length, checked }
}

export function versionsJson(versions: NormVersion[]): Record<string, unknown>[] {
  return versions.map((v) => ({
    doc_id: v.doc_id, section: v.section, valid_from: v.valid_from, valid_to: v.valid_to, kundmachung: v.kundmachung, change: v.change,
    xml_url: v.xml_url, web_url: v.web_url, current: v.current, never: v.never, future: v.future, label: versionLabel(v), span: versionSpan(v), hit: v.hit
  }))
}

/** Tests: OGD search JSON → Hits. */

export function parseVersionsFixture(data: any): Hit[] {
  const res = data.OgdSearchResult.OgdDocumentResults
  let refs = res.OgdDocumentReference || []
  refs = Array.isArray(refs) ? refs : [refs]

  return refs.map((r: any) => parseBrkons(r.Data))
}

export class ValueErr extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ValueError'
  }
}
