// Golden case files (tests/fixtures/golden/*.json, format in tests/golden_harness.py) and the
// comparison rules shared with the Python side: normalised fields, unordered steps.

import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

import type { HttpEntry } from './cassette.ts'

export const GOLDEN_DIR = fileURLToPath(new URL('../../../../tests/fixtures/golden/', import.meta.url))
export const PLACEHOLDER = '<normalisiert>'

export type Line = string | Record<string, unknown>
export type Message = Record<string, unknown>

export interface NormalizeRule {
  path: string
  op?: string
  raw?: boolean
  prefix?: string
  reason: string
}

export interface Step {
  send: Line[]
  expect: Message[]
  /** why the events of this step may come in any order */
  unordered?: string
}

export interface GoldenCase {
  name: string
  description: string
  ops: string[]
  clock: string
  env: Record<string, string>
  normalize: NormalizeRule[]
  steps: Step[]
  http: HttpEntry[]
}

export function caseNames(dir = GOLDEN_DIR): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5))
    .sort()
}

export function loadCase(name: string, dir = GOLDEN_DIR): GoldenCase {
  return JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')) as GoldenCase
}

export function isFinal(m: Message): boolean {
  return 'result' in m || 'error' in m
}

/** id → number of final replies a step waits for (cancelled requests: none). */
export function expectedFinals(step: Line[]): Map<string, number> {
  const key = (id: unknown) => JSON.stringify(id ?? null)
  const cancelled = new Set(step.filter((l): l is Record<string, unknown> => typeof l !== 'string' && 'cancel' in l).map((l) => key(l.cancel)))
  const want = new Map<string, number>()
  for (const line of step) {
    if (typeof line === 'string') {
      try {
        JSON.parse(line)
      } catch {
        want.set(key(null), (want.get(key(null)) ?? 0) + 1)
      }
      continue
    }
    if ('cancel' in line) continue
    const id = key(line.id)
    if (cancelled.has(id)) continue
    want.set(id, (want.get(id) ?? 0) + 1)
  }
  return want
}

function blank(value: unknown, parts: string[], prefix: string | undefined): unknown {
  if (!parts.length) {
    if (prefix !== undefined) return typeof value === 'string' && value.startsWith(prefix) ? prefix + PLACEHOLDER : value
    return PLACEHOLDER
  }
  const [head, ...rest] = parts as [string, ...string[]]
  if (head === '*') {
    if (Array.isArray(value)) return value.map((v) => blank(v, rest, prefix))
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, blank(v, rest, prefix)]))
    return value
  }
  if (Array.isArray(value) && /^\d+$/.test(head) && Number(head) < value.length) {
    const out = [...value]
    out[Number(head)] = blank(value[Number(head)], rest, prefix)
    return out
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && head in value) {
    return { ...value, [head]: blank((value as Record<string, unknown>)[head], rest, prefix) }
  }
  return value
}

export function normalized(data: GoldenCase, step: Step, messages: Message[]): Message[] {
  const ops = new Map<string, unknown>()
  for (const l of step.send) if (typeof l !== 'string' && 'op' in l) ops.set(JSON.stringify(l.id ?? null), l.op)
  return messages.map((m) => {
    let out: Message = m
    for (const rule of data.normalize) {
      if (rule.op && ops.get(JSON.stringify(m.id ?? null)) !== rule.op) continue
      if (rule.raw && m.id !== null && m.id !== undefined) continue
      out = blank(out, rule.path.split('.'), rule.prefix) as Message
    }
    return out
  })
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys)
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])]))
  }
  return v
}

/** Messages as comparable strings; an unordered step compares its events as a multiset. */
export function canonical(messages: Message[], unordered: boolean): string[] {
  const out = messages.map((m) => JSON.stringify(sortKeys(m)))
  if (!unordered) return out
  const events = out.filter((_, i) => !isFinal(messages[i]!)).sort()
  return [...events, ...out.filter((_, i) => isFinal(messages[i]!))]
}

/** First place where two JSON values differ: path and both values. */
export function firstDifference(a: unknown, b: unknown, path = ''): { path: string; want: unknown; got: unknown } | null {
  if (JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))) return null
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const d = firstDifference(a[i], b[i], `${path}[${i}]`)
      if (d) return d
    }
  } else if (a && b && typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
    for (const k of keys) {
      const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k)
      if (d) return d
    }
  }
  return { path: path || '(Wert)', want: a, got: b }
}
