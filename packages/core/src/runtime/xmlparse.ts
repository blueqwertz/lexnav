// Turn RIS 'risdok' XML into a flat list of Blocks (port of ris_core/xmlparse.py).
//
// The RIS XML is a word-processor export: <nutzdaten><abschnitt> contains a flat-ish sequence of
// <ueberschrift typ=…>, <absatz typ=…>, <liste>, <table> … plus metadata sections introduced by
// <ueberschrift typ="titel">Label</ueberschrift>. ElementTree's text/tail model is mirrored on the
// DOM: an element's "tail" is the text node(s) that follow it.

import { DOMParser, type Element as XElement, type Node as XNode, type Text } from '@xmldom/xmldom'
import { B, type Block } from './models.ts'
import { strip } from './pyre.ts'

const NS = 'http://www.bka.gv.at'
const INLINE_CHARS: Record<string, string> = {
  gdash: '–', amp: '&', tab: ' ', nbsp: '\u00a0', br: '\n', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—'
}
const SKIP = new Set(['kzinhalt', 'fzinhalt', 'layoutdaten', 'metadaten', 'feld'])
const HEADING: Record<string, string> = { g1: 'h1', g1min: 'h1', g2: 'h2', g3: 'h3', g4: 'h3', g5: 'h3', para: 'ptitle', art: 'ptitle', anlage: 'h2' }
const LAW_META: Record<string, string> = {
  Inkrafttretensdatum: 'In Kraft seit', Außerkrafttretensdatum: 'Außer Kraft', Kundmachungsorgan: 'Kundmachung', Beachte: 'Beachte', Anmerkung: 'Anmerkung'
}
const DECISION_META = new Set(['Gericht', 'Entscheidungsdatum', 'Geschäftszahl', 'European Case Law Identifier (ECLI)', 'ECLI', 'Rechtssatznummer',
  'Dokumentnummer', 'Dokumenttyp', 'Index', 'Zuletzt aktualisiert am', 'Rechtsgebiet', 'Fundstelle', 'Organ', 'Entscheidungsart', 'Sammlungsnummer', 'Geschäftszahlen'])
const DROP_SECTIONS = new Set(['Kurztitel', '§/Artikel/Anlage', 'Gesetzesnummer', 'Dokumentnummer', 'alte Dokumentnummer', 'Zuletzt aktualisiert am', 'Typ', 'Langtitel'])

type El = XElement
type N = XNode

const ELEMENT = 1
const TEXT = 3
const CDATA = 4

function tag(el: El): string {
  const ns = el.namespaceURI
  const local = el.localName || el.nodeName
  return !ns || ns === NS ? local : `{${ns}}${local}`
}

function children(el: N): El[] {
  const out: El[] = []
  for (let c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === ELEMENT) out.push(c as El)
  return out
}

function attr(el: El, name: string): string | null {
  return el.hasAttribute(name) ? el.getAttribute(name) : null
}

function isText(n: N): boolean {
  return n.nodeType === TEXT || n.nodeType === CDATA
}

/** text_of(): the text of an element with inline characters, without SKIP elements;
 *  `drop`: direct children removed (with their tail), like ElementTree's remove(). */
export function textOf(el: El, drop?: Set<El>): string {
  const parts: string[] = []
  const walk = (e: El): void => {
    const t = tag(e)
    if (SKIP.has(t)) return // its tail follows as a sibling text node
    if (t in INLINE_CHARS) parts.push(INLINE_CHARS[t])
    else if (t === 'symbol') {
      let c = e.firstChild
      let lead = ''
      while (c && c.nodeType !== ELEMENT) {
        if (isText(c)) lead += (c as Text).data
        c = c.nextSibling
      }
      parts.push(lead + ' ')
      for (; c; c = c.nextSibling) {
        if (c.nodeType === ELEMENT) walk(c as El)
        else if (isText(c)) parts.push((c as Text).data)
      }
      return
    }
    walkChildren(e)
  }
  const walkChildren = (e: N): void => {
    for (let c = e.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === ELEMENT) walk(c as El)
      else if (isText(c)) parts.push((c as Text).data)
    }
  }
  for (let c = el.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === ELEMENT) {
      if (drop?.has(c as El)) {
        // skip the element and its tail (text up to the next element)
        while (c.nextSibling && c.nextSibling.nodeType !== ELEMENT) c = c.nextSibling
        continue
      }
      walk(c as El)
    } else if (isText(c)) parts.push((c as Text).data)
  }
  const s = parts.join('').replace(/[ \t\u00a0]+/g, ' ')
  return strip(s.split('\n').map((line) => strip(line)).join('\n'))
}

/** Python's round() (banker's rounding). */
function pyRound(x: number): number {
  const r = Math.round(x)
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r
}

/** RIS @ebene is usually '1', '2' … but also '0.5' (KStG 1988 §§ 11, 12) – never crash. */
function ebene(value: string | null, dflt: number): number {
  const v = strip((value || '').replace(/,/g, '.'))
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(v)) return dflt
  return Math.max(0, pyRound(parseFloat(v)))
}

function level(li: El): number {
  return ebene(attr(li, 'ebene'), 1) || 1
}

function blocksOf(el: El, out: [string, Block][], section: [string]): void {
  for (const c of children(el)) {
    const t = tag(c)
    if (SKIP.has(t)) continue
    const typ = attr(c, 'typ') ?? ''
    const sec = section[0]
    if (t === 'ueberschrift') {
      const txt = textOf(c)
      if (typ === 'titel') {
        section[0] = txt
        continue
      }
      if (txt) out.push([sec, B(HEADING[typ] ?? 'h3', txt)])
    } else if (t === 'absatz') {
      const txt = textOf(c)
      if (!txt) continue
      const style = ({ abs: 'abs', erltext: 'abs', satz: 'abs', abbtext: 'small', schlussteil: 'abs', zitat: 'quote', ueberschrift: 'h3' } as Record<string, string>)[typ] ?? 'abs'
      out.push([sec, B(style, txt)])
    } else if (['liste', 'aufzaehlung', 'ziffernliste', 'literaliste'].includes(t)) {
      blocksOf(c, out, section)
    } else if (t === 'listelem') {
      const lvl = level(c)
      const nested = children(c).filter((x) => ['aufzaehlung', 'liste', 'ziffernliste'].includes(tag(x)))
      out.push([sec, B('li', textOf(c, new Set(nested)), lvl)])
      for (const n of nested) blocksOf(n, out, section)
    } else if (t === 'schlussteil') {
      out.push([sec, B('abs', textOf(c), ebene(attr(c, 'ebene'), 0))])
    } else if (t === 'table') {
      for (const row of tableRows(c)) {
        const cells: string[] = []
        for (const td of children(row).filter((x) => ['td', 'th'].includes(tag(x)))) {
          cells.push(cellText(td))
          // a cell spanning several columns: empty cells keep the columns of all rows aligned
          for (let i = 1; i < Math.min(colspan(td), 20); i++) cells.push('')
        }
        if (cells.some(Boolean)) out.push([sec, B('table', cells.join(' │ '))])
      }
    } else if (['abschnitt', 'nutzdaten', 'div', 'gruppe', 'body'].includes(t)) {
      blocksOf(c, out, section)
    } else {
      const txt = textOf(c)
      if (txt) out.push([sec, B('abs', txt)])
    }
  }
}

/** The rows of a table, without the rows of tables nested in its cells. */
function tableRows(table: El): El[] {
  const out: El[] = []
  for (const c of children(table)) {
    const t = tag(c)
    if (t === 'tr') out.push(c)
    else if (['thead', 'tbody', 'tfoot'].includes(t)) out.push(...children(c).filter((r) => tag(r) === 'tr'))
  }
  return out
}

function colspan(td: El): number {
  const n = parseInt(attr(td, 'colspan') ?? '', 10)
  return Number.isFinite(n) && n > 1 ? n : 1
}

/** Text of a table cell: its paragraphs and list items on lines of their own. */
function cellText(td: El): string {
  const lines: string[] = []
  const walk = (el: El): void => {
    for (const c of children(el)) {
      const t = tag(c)
      if (SKIP.has(t) || t === 'table') continue
      if (t === 'absatz' || t === 'ueberschrift' || t === 'listelem') {
        const nested = new Set(children(c).filter((x) => /liste$|aufzaehlung$/.test(tag(x))))
        const txt = textOf(c, nested)
        if (txt) lines.push(txt)
        for (const n of nested) walk(n)
      } else walk(c)
    }
  }
  walk(td)
  return lines.length ? lines.join('\n') : textOf(td)
}

function iterListsWithLevel(root: El): void {
  const all = [root, ...Array.from(root.getElementsByTagName('*'))]
  for (const lst of all) {
    if (['aufzaehlung', 'ziffernliste', 'literaliste'].includes(tag(lst))) {
      const lvl = attr(lst, 'ebene') ?? '1'
      for (const li of children(lst)) if (tag(li) === 'listelem') li.setAttribute('ebene', lvl)
    }
  }
}

export class XmlParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ParseError'
  }
}

export function parseRisdok(xml: string): [string, Block][] {
  let root: El | null
  try {
    const doc = new DOMParser({
      onError: (level: string, msg: string) => {
        if (level === 'fatalError' || level === 'error') throw new XmlParseError(msg)
      }
    }).parseFromString(xml, 'text/xml')
    root = doc.documentElement
  } catch (e) {
    throw new XmlParseError((e as Error).message)
  }
  if (!root) throw new XmlParseError('no element found')
  iterListsWithLevel(root)
  const nutz = children(root).find((c) => tag(c) === 'nutzdaten')
  const out: [string, Block][] = []
  blocksOf(nutz ?? root, out, [''])
  return out
}

/** Blocks of a § document: text part + small meta dict + § heading. */
export function lawBlocks(xml: string): [Block[], Record<string, string>, string | null] {
  const pairs = parseRisdok(xml)
  const meta: Record<string, string> = {}
  const blocks: Block[] = []
  let heading: string | null = null
  for (const [sec, b] of pairs) {
    if (sec === 'Text') {
      blocks.push(b)
      if (b.style === 'ptitle' && heading === null) heading = b.text
    } else if (sec in LAW_META) {
      const k = LAW_META[sec]
      meta[k] = strip((meta[k] ?? '') + ' ' + b.text)
    } else if (sec === 'Schlagworte') {
      meta.Schlagworte = b.text
    }
  }
  return [blocks, meta, heading]
}

export function decisionBlocks(xml: string): Block[] {
  const pairs = parseRisdok(xml)
  const blocks: Block[] = []
  const metaLines: Block[] = []
  let last: string | null = null
  for (const [sec, b] of pairs) {
    if (DROP_SECTIONS.has(sec)) continue
    if (DECISION_META.has(sec)) {
      metaLines.push(B('meta', `${sec}: ${b.text}`))
      continue
    }
    if (sec !== last) {
      blocks.push(B('h2', sec))
      last = sec
    }
    blocks.push(b)
  }
  return [...metaLines, ...blocks]
}

/** BGBl / RV: drop the technical metadata sections, keep the rest with section headings. */
export function genericBlocks(xml: string): Block[] {
  const pairs = parseRisdok(xml)
  const blocks: Block[] = []
  let last: string | null = null
  for (const [sec, b] of pairs) {
    if (DROP_SECTIONS.has(sec)) continue
    if (sec !== last && sec !== 'Text' && sec !== '') blocks.push(B('h2', sec))
    last = sec
    blocks.push(b)
  }
  return blocks
}
