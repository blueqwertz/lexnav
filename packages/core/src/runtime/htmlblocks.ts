// Convert HTML (Findok volltext, Parlament documents) into the shared Block model
// (port of ris_core/htmlblocks.py).

import { B, type Block } from './models.ts'
import { HtmlParser } from './htmlparse.ts'
import { py, strip } from './pyre.ts'

const BLOCK_TAGS = new Set(['p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'dd', 'dt',
  'section', 'article', 'table', 'ul', 'ol', 'dl', 'pre', 'caption'])
const HEADINGS: Record<string, string> = { h1: 'h1', h2: 'h2', h3: 'h3', h4: 'h3', h5: 'h3', h6: 'h3' }
const SKIP = new Set(['script', 'style', 'head', 'title', 'noscript', 'button', 'svg', 'img'])
const WS = py('[ \\t\\r\\n\u00a0\u2009\u202f]+', 'g')

class Parser extends HtmlParser {
  blocks: Block[] = []
  buf: string[] = []
  style = 'abs'
  indent = 0
  listDepth = 0
  skip = 0
  cells: string[] | null = null
  cell: string[] | null = null
  stack: [string, string][] = []

  flush(): void {
    const txt = strip(this.buf.join('').replace(WS, ' '))
    this.buf = []
    if (txt) this.blocks.push(B(this.style, txt, this.indent))
  }

  static styleFor(tag: string, cls: string): string | null {
    const c = cls.toLowerCase()
    if (tag in HEADINGS) return HEADINGS[tag]
    if (c.includes('randzahl')) return 'rz'
    if (c.includes('berschr') || c.includes('heading') || c.includes('titel')) return 'h3'
    if (c.includes('zitat') || tag === 'blockquote') return 'quote'
    if (c.includes('fussnote') || c.includes('footnote') || c === 'anm') return 'small'
    return null
  }

  handleStartTag(tag: string, attrs: [string, string | null][]): void {
    if (SKIP.has(tag)) {
      this.skip++
      return
    }
    if (this.skip) return
    const a = Object.fromEntries(attrs)
    if (tag === 'br') {
      this.buf.push('\n')
      return
    }
    if (tag === 'ul' || tag === 'ol') {
      this.flush()
      this.listDepth++
      return
    }
    if (tag === 'tr') {
      this.flush()
      this.cells = []
      return
    }
    if ((tag === 'td' || tag === 'th') && this.cells !== null) {
      this.cell = []
      return
    }
    if (BLOCK_TAGS.has(tag)) {
      this.flush()
      const style = Parser.styleFor(tag, a.class || '')
      const prev = this.stack.length ? this.stack[this.stack.length - 1][1] : 'abs'
      const next = style || (tag === 'li' ? 'li' : tag === 'div' ? prev : 'abs')
      this.stack.push([tag, next])
      this.style = next
      this.indent = tag === 'li' ? this.listDepth : 0
    }
  }

  handleEndTag(tag: string): void {
    if (SKIP.has(tag)) {
      this.skip = Math.max(0, this.skip - 1)
      return
    }
    if (this.skip) return
    if ((tag === 'td' || tag === 'th') && this.cell !== null && this.cells !== null) {
      this.cells.push(strip(this.cell.join('').replace(WS, ' ')))
      this.cell = null
      return
    }
    if (tag === 'tr' && this.cells !== null) {
      const cells = [...this.cells]
      this.cells = null
      if (cells.some(Boolean)) this.blocks.push(B('table', cells.join(' │ ')))
      return
    }
    if (tag === 'ul' || tag === 'ol') {
      this.flush()
      this.listDepth = Math.max(0, this.listDepth - 1)
      return
    }
    if (BLOCK_TAGS.has(tag)) {
      this.flush()
      while (this.stack.length) {
        const [t] = this.stack.pop()!
        if (t === tag) break
      }
      this.style = this.stack.length ? this.stack[this.stack.length - 1][1] : 'abs'
      this.indent = 0
    }
  }

  handleData(data: string): void {
    if (this.skip) return
    if (this.cell !== null) this.cell.push(data)
    else this.buf.push(data)
  }

  override close(): void {
    super.close()
    this.flush()
  }
}

export function htmlBlocks(html: string): Block[] {
  const p = new Parser()
  p.feed(html)
  p.close()
  const out: Block[] = []
  for (const b of p.blocks) {
    let txt = strip(b.text.split('\n').map((x) => strip(x)).join('\n'))
    if (!txt) continue
    if (b.style === 'rz') {
      const m = /^\d+[a-z]?/.exec(txt)
      txt = m ? `Rz ${m[0]}` : txt
    }
    out.push(B(b.style, txt, b.indent))
  }
  const dedup: Block[] = []
  for (const b of out) {
    const last = dedup[dedup.length - 1]
    if (last && b.style.startsWith('h') && last.style === b.style && last.text === b.text) continue
    dedup.push(b)
  }
  return dedup
}
