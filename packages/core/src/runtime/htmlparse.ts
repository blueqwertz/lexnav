// A small event-based HTML tokenizer with the semantics of Python's html.parser.HTMLParser
// (convert_charrefs=True): start tags, end tags and text are reported exactly as written – no
// implied end tags, no tree building (browser-style parsers would change the block structure the
// converters rely on). Tag and attribute names are lower-cased, character references decoded,
// <script>/<style> content is raw text, comments/doctype/processing instructions are dropped,
// '<br/>' reports a start and an end tag.

import { decodeHTML, decodeHTMLAttribute } from 'entities'

const CDATA = new Set(['script', 'style'])

export abstract class HtmlParser {
  private raw = ''
  private text: string[] = []

  abstract handleStartTag(tag: string, attrs: [string, string | null][]): void
  abstract handleEndTag(tag: string): void
  abstract handleData(data: string): void

  feed(s: string): void {
    this.raw += s
  }

  close(): void {
    this.parse(this.raw)
    this.raw = ''
  }

  private data(s: string): void {
    if (s) this.text.push(s)
  }

  private flushData(): void {
    if (this.text.length) {
      const s = decodeHTML(this.text.join(''))
      this.text = []
      if (s) this.handleData(s)
    }
  }

  private parse(s: string): void {
    let i = 0
    const n = s.length
    while (i < n) {
      const lt = s.indexOf('<', i)
      if (lt < 0) {
        this.data(s.slice(i))
        break
      }
      if (lt > i) this.data(s.slice(i, lt))
      i = lt
      if (s.startsWith('<!--', i)) {
        const e = s.indexOf('-->', i + 4)
        i = e < 0 ? n : e + 3
        continue
      }
      if (s.startsWith('<![CDATA[', i)) {
        const e = s.indexOf(']]>', i)
        i = e < 0 ? n : e + 3
        continue
      }
      if (s.startsWith('<!', i) || s.startsWith('<?', i)) {
        const e = s.indexOf('>', i)
        i = e < 0 ? n : e + 1
        continue
      }
      if (s.startsWith('</', i)) {
        const m = /^<\/([a-zA-Z][^\s/>]*)[^>]*>/.exec(s.slice(i, i + 512))
        if (m) {
          this.flushData()
          this.handleEndTag(m[1].toLowerCase())
          i += m[0].length
        } else if (/^<\/>/.test(s.slice(i, i + 3))) {
          i += 3
        } else {
          // '</' + non-letter: a bogus comment up to '>'
          const e = s.indexOf('>', i)
          i = e < 0 ? n : e + 1
        }
        continue
      }
      const nm = /^<([a-zA-Z][^\t\n\r\f />\x00]*)/.exec(s.slice(i, i + 256)) // eslint-disable-line no-control-regex
      if (!nm) {
        this.data('<')
        i++
        continue
      }
      // find the end of the start tag: '>' outside quotes
      let j = i + nm[0].length
      let quote = ''
      while (j < n) {
        const c = s[j]
        if (quote) {
          if (c === quote) quote = ''
        } else if (c === '"' || c === "'") {
          // quotes only open an attribute value right after '='
          let k = j - 1
          while (k > i && /\s/.test(s[k])) k--
          if (s[k] === '=') quote = c
        } else if (c === '>') break
        j++
      }
      if (j >= n) {
        // unterminated tag: rest is text (HTMLParser keeps it for later, then gives it as data)
        this.data(s.slice(i))
        break
      }
      const tag = nm[1].toLowerCase()
      const inner = s.slice(i + nm[0].length, j)
      const selfClosing = /\/\s*$/.test(inner)
      const attrs = parseAttrs(inner)
      this.flushData()
      this.handleStartTag(tag, attrs)
      i = j + 1
      if (selfClosing) {
        this.handleEndTag(tag)
        continue
      }
      if (CDATA.has(tag)) {
        const re = new RegExp(`</${tag}\\s*>`, 'ig')
        re.lastIndex = i
        const m = re.exec(s)
        const end = m ? m.index : n
        if (end > i) this.handleData(s.slice(i, end))
        if (m) {
          this.handleEndTag(tag)
          i = end + m[0].length
        } else i = n
      }
    }
    this.flushData()
  }
}

function parseAttrs(s: string): [string, string | null][] {
  const out: [string, string | null][] = []
  const re = /([^\s/>=][^\s/=>]*)(?:\s*=+\s*('[^']*'|"[^"]*"|(?!['"])[^>\s]*))?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s)) !== null) {
    let v: string | null = m[2] ?? null
    if (v !== null) {
      if ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"'))) v = v.slice(1, -1)
      v = decodeHTMLAttribute(v)
    }
    out.push([m[1].toLowerCase(), v])
  }
  return out
}
