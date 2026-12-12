// Python-compatible regular expressions and string helpers for the TypeScript core.
//
// The core was ported from Python (packages/ris_core). Python's `re` is Unicode-aware: \w, \d
// and \b also cover 'ä', 'ß', '½' … JavaScript's are ASCII-only, even with the `u` flag. `py()`
// translates a pattern written in Python syntax so it behaves like Python's: \w → letters,
// numbers and '_', \d → decimal digits, \b → a boundary between such characters, (?P<n>…) →
// (?<n>…). Offsets stay JavaScript string indices (UTF-16 code units) everywhere.

import { AsyncLocalStorage } from 'node:async_hooks'

const W = '\\p{L}\\p{N}_'
const D = '\\p{Nd}'
const S = '\\s'

const cache = new Map<string, RegExp>()

/** Compile a Python-syntax pattern. Flags: i, s, m, g, y (u is always added). */
export function py(pattern: string, flags = ''): RegExp {
  const key = flags + '\u0000' + pattern
  const hit = cache.get(key)
  if (hit) {
    hit.lastIndex = 0
    return hit
  }
  let out = ''
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\' && i + 1 < pattern.length) {
      const n = pattern[i + 1]
      i++
      if (n === 'w') out += inClass ? W : `[${W}]`
      else if (n === 'W') out += inClass ? `\\P{L}` /* rare inside classes */ : `[^${W}]`
      else if (n === 'd') out += inClass ? D : `[${D}]`
      else if (n === 'D') out += `[^${D}]`
      else if (n === 's') out += S
      else if (n === 'b' && !inClass) out += `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`
      else if (n === 'B' && !inClass) out += `(?:(?<=[${W}])(?=[${W}])|(?<![${W}])(?![${W}]))`
      else if (n === 'Z') out += '$(?![\\s\\S])'
      else if (n === 'A') out += '^'
      else if ('-'.includes(n) && !inClass) out += '-'
      else if (n === '"' || n === "'" || n === '§' || n === '<' || n === '>' || n === ' ' || n === ',' || n === ':' || n === '#' || n === '&' || n === '~' || n === '%' || n === '=' || n === '!' || n === '@' || n === ';' || n === '`') out += n === ' ' ? ' ' : n
      else out += '\\' + n
      continue
    }
    if (inClass) {
      if (c === ']') inClass = false
      out += c
      continue
    }
    if (c === '[') {
      inClass = true
      out += c
      // a ']' right after '[' or '[^' is literal in Python
      if (pattern[i + 1] === '^') {
        out += '^'
        i++
      }
      if (pattern[i + 1] === ']') {
        out += '\\]'
        i++
      }
      continue
    }
    if (c === '(' && pattern.startsWith('(?P<', i)) {
      out += '(?<'
      i += 3
      continue
    }
    out += c
  }
  const re = new RegExp(out, flags.replace(/u/g, '') + 'u')
  cache.set(key, re)
  return re
}

/** re.match: anchored at the start. */
export function match(re: RegExp, s: string): RegExpExecArray | null {
  const r = new RegExp(re.source, re.flags.replace(/[gy]/g, '') + 'y')
  r.lastIndex = 0
  return r.exec(s)
}

/** re.fullmatch */
export function fullmatch(re: RegExp, s: string): RegExpExecArray | null {
  const r = new RegExp(`(?:${re.source})$(?![\\s\\S])`, re.flags.replace(/[gym]/g, '') + 'y')
  r.lastIndex = 0
  return r.exec(s)
}

/** re.search */
export function search(re: RegExp, s: string): RegExpExecArray | null {
  const r = new RegExp(re.source, re.flags.replace(/[gy]/g, ''))
  return r.exec(s)
}

/** re.finditer */
export function* finditer(re: RegExp, s: string): Generator<RegExpExecArray> {
  const r = new RegExp(re.source, re.flags.replace(/[gy]/g, '') + 'g')
  let m: RegExpExecArray | null
  while ((m = r.exec(s)) !== null) {
    yield m
    if (m[0] === '') r.lastIndex++
  }
}

/** re.findall (groups: like Python – one group → that group, several → tuples, none → match). */
export function findall(re: RegExp, s: string): string[] {
  const out: string[] = []
  for (const m of finditer(re, s)) out.push(m.length > 1 ? (m[1] ?? '') : m[0])
  return out
}

/** re.sub with a string replacement in Python syntax (\1, \g<1>) or a function. */
export function sub(re: RegExp, repl: string | ((m: RegExpExecArray) => string), s: string, count = 0): string {
  const r = new RegExp(re.source, re.flags.replace(/[gy]/g, '') + 'g')
  let out = ''
  let last = 0
  let n = 0
  let m: RegExpExecArray | null
  while ((m = r.exec(s)) !== null) {
    out += s.slice(last, m.index)
    out += typeof repl === 'function' ? repl(m) : expand(repl, m)
    last = m.index + m[0].length
    if (m[0] === '') {
      if (r.lastIndex < s.length) out += s[r.lastIndex]
      r.lastIndex++
      last = r.lastIndex
    }
    if (count && ++n >= count) break
  }
  return out + s.slice(Math.min(last, s.length))
}

function expand(repl: string, m: RegExpExecArray): string {
  return repl.replace(/\\g<(\w+)>|\\(\d+)|\\n|\\\\/g, (t, g1, g2) => {
    if (t === '\\n') return '\n'
    if (t === '\\\\') return '\\'
    const k = g1 ?? g2
    const v = /^\d+$/.test(k) ? m[Number(k)] : m.groups?.[k]
    return v ?? ''
  })
}

/** re.split (capturing groups are included, like Python). */
export function split(re: RegExp, s: string): string[] {
  const r = new RegExp(re.source, re.flags.replace(/[gy]/g, '') + 'g')
  const out: string[] = []
  let last = 0
  let m: RegExpExecArray | null
  while ((m = r.exec(s)) !== null) {
    if (m[0] === '' && m.index === last && m.index !== 0) {
      r.lastIndex++
      if (r.lastIndex > s.length) break
      continue
    }
    if (m[0] === '' && m.index >= s.length) break
    out.push(s.slice(last, m.index))
    for (let i = 1; i < m.length; i++) out.push(m[i] as string)
    last = m.index + m[0].length
    if (m[0] === '') r.lastIndex++
  }
  out.push(s.slice(last))
  return out
}

/** s.rsplit(sep, 1)[-1]: the part after the last separator (all of s without one). */
export function rsplit1(s: string, sep: string): string {
  const i = s.lastIndexOf(sep)
  return i < 0 ? s : s.slice(i + sep.length)
}

/** re.escape */
export function escape(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
}

// ---------------------------------------------------------------------- strings
const WS_CHARS = ' \t\n\r\x0b\x0c\x1c\x1d\x1e\x1f\x85\xa0                　'

export function isSpace(c: string): boolean {
  return c.length > 0 && WS_CHARS.includes(c)
}

/** str.split() without argument: runs of whitespace, no empty strings. */
export function words(s: string): string[] {
  return s.split(/[\s\x1c-\x1f\x85]+/u).filter((x) => x !== '') // eslint-disable-line no-control-regex
}

/** str.strip(chars) / without chars: Python whitespace. */
export function strip(s: string, chars?: string): string {
  return rstrip(lstrip(s, chars), chars)
}

export function lstrip(s: string, chars?: string): string {
  let i = 0
  const set = chars ?? WS_CHARS
  while (i < s.length && set.includes(s[i])) i++
  return s.slice(i)
}

export function rstrip(s: string, chars?: string): string {
  let i = s.length
  const set = chars ?? WS_CHARS
  while (i > 0 && set.includes(s[i - 1])) i--
  return s.slice(0, i)
}

/** str.capitalize(): first character upper, the rest lower. */
export function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s
}

/** str.isdigit() for the usual cases. */
export function isDigits(s: string): boolean {
  return s.length > 0 && /^\p{Nd}+$/u.test(s)
}

/** str.isalnum() per character. */
export function isAlnum(c: string): boolean {
  return /^[\p{L}\p{N}]$/u.test(c)
}

/** int(s) like Python (accepts surrounding whitespace, '+', '_' separators not needed). */
export function int(s: string | number | null | undefined): number {
  if (typeof s === 'number') return Math.trunc(s)
  const t = (s ?? '').trim()
  if (!/^[+-]?\d+$/.test(t)) throw new ValueError(`invalid literal for int() with base 10: '${s}'`)
  return parseInt(t, 10)
}

export function pad(n: number, width: number): string {
  return String(n).padStart(width, '0')
}

/** Python-style string comparison (by code point) for sorting. */
export function cmp(a: string, b: string): number {
  if (a === b) return 0
  const x = [...a]
  const y = [...b]
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!
    if (d) return d < 0 ? -1 : 1
  }
  return x.length - y.length < 0 ? -1 : x.length === y.length ? 0 : 1
}

/** Compare tuples (arrays of string | number | boolean) like Python. */
export function cmpTuple(a: unknown[], b: unknown[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]
    const y = b[i]
    if (typeof x === 'string' && typeof y === 'string') {
      const c = cmp(x, y)
      if (c) return c
    } else {
      const nx = Number(x)
      const ny = Number(y)
      if (nx !== ny) return nx < ny ? -1 : 1
    }
  }
  return a.length - b.length
}

/** sorted(xs, key=…, reverse=…) – stable like Python. */
export function sortedBy<T>(xs: T[], key: (x: T) => unknown[] | string | number, reverse = false): T[] {
  const k = xs.map((x, i) => ({ x, i, k: key(x) }))
  k.sort((p, q) => {
    const a = Array.isArray(p.k) ? p.k : [p.k]
    const b = Array.isArray(q.k) ? q.k : [q.k]
    const c = cmpTuple(a, b)
    return (reverse ? -c : c) || p.i - q.i
  })
  return k.map((e) => e.x)
}

/** Unicode code point length of s[0:u16] (Python index of a JS index). */
export function cpIndex(s: string, u16: number): number {
  let n = 0
  for (let i = 0; i < u16 && i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) i++
    n++
  }
  return n
}

/** JS index of the Python (code point) index cp. */
export function u16Index(s: string, cp: number): number {
  let i = 0
  let n = 0
  while (i < s.length && n < cp) {
    const c = s.charCodeAt(i)
    i += c >= 0xd800 && c <= 0xdbff && i + 1 < s.length ? 2 : 1
    n++
  }
  return i
}

export class ValueError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ValueError'
  }
}

export class KeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KeyError'
  }
}

const requestContext = new AsyncLocalStorage<{ clock: () => number; signal: AbortSignal }>()

export function runRequest<T>(clock: () => number, signal: AbortSignal, fn: () => T): T {
  return requestContext.run({ clock, signal }, fn)
}

export function requestSignal(): AbortSignal | undefined {
  return requestContext.getStore()?.signal
}

export function clockMs(): number {
  return requestContext.getStore()?.clock() ?? Date.now()
}

export function now(): number {
  return clockMs() / 1000
}

/** Local date as ISO 'YYYY-MM-DD' (date.today().isoformat()). */
export function today(d = new Date(clockMs())): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`
}

/** A counting semaphore (asyncio.Semaphore). */
export class Semaphore {
  private value: number
  private waiting: (() => void)[] = []
  constructor(value: number) {
    this.value = value
  }

  async acquire(): Promise<void> {
    if (this.value > 0) {
      this.value--
      return
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve))
  }

  release(): void {
    const next = this.waiting.shift()
    if (next) next()
    else this.value++
  }

  async with<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire()
    try {
      return await fn()
    } finally {
      this.release()
    }
  }
}

/** asyncio.Lock */
export class Lock extends Semaphore {
  constructor() {
    super(1)
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/** Promise.allSettled mapped to value | Error (asyncio.gather(return_exceptions=True)). */
export async function gatherSettled<T>(ps: Promise<T>[]): Promise<(T | Error)[]> {
  const rs = await Promise.allSettled(ps)
  return rs.map((r) => (r.status === 'fulfilled' ? r.value : r.reason instanceof Error ? r.reason : new Error(String(r.reason))))
}
