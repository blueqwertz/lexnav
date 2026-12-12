// Replays golden cases against the TypeScript core: same lines in, messages compared with the
// recording of the Python bridge (after the case's normalisation rules).

import { setTimeout as sleep } from 'node:timers/promises'

import type { Core, CoreEnv } from '../../src/core.ts'
import { createEndpoint } from '../../src/protocol/endpoint.ts'
import { createCassette } from './cassette.ts'
import {
  canonical,
  expectedFinals,
  firstDifference,
  isFinal,
  normalized,
  type GoldenCase,
  type Message
} from './case.ts'

export const STEP_TIMEOUT = 10_000
const DRAIN = 10

export interface StepResult {
  index: number
  ops: string[]
  ok: boolean
  timedOut: boolean
  got: Message[]
  difference: { path: string; want: unknown; got: unknown } | null
}

export interface CaseResult {
  name: string
  ok: boolean
  steps: StepResult[]
  /** requests the recording has no answer for */
  unknown: string[]
}

export type MakeCore = (env: CoreEnv) => Core

function opsOf(step: GoldenCase['steps'][number]): string[] {
  return step.send.flatMap((l) => (typeof l !== 'string' && typeof l.op === 'string' ? [l.op] : []))
}

export async function runCase(data: GoldenCase, makeCore: MakeCore, stepTimeout = STEP_TIMEOUT): Promise<CaseResult> {
  const cassette = createCassette(data.http)
  const clock = Date.parse(data.clock)
  const core = makeCore({ fetch: cassette.fetch, clock: { now: () => clock }, env: { ...data.env, RIS_NAVIGATOR_DB: ':memory:' } })
  const out: Message[] = []
  let wake: () => void = () => {}
  const endpoint = createEndpoint(core.dispatch, (msg) => {
    out.push(JSON.parse(JSON.stringify(msg)) as Message)
    wake()
  })
  const steps: StepResult[] = []
  try {
    for (const [index, step] of data.steps.entries()) {
      const start = out.length
      const want = expectedFinals(step.send)
      for (const line of step.send) endpoint.receive(typeof line === 'string' ? line : JSON.stringify(line))
      const complete = () => {
        const got = new Map<string, number>()
        for (const m of out.slice(start)) if (isFinal(m)) got.set(JSON.stringify(m.id ?? null), (got.get(JSON.stringify(m.id ?? null)) ?? 0) + 1)
        return [...want].every(([id, n]) => (got.get(id) ?? 0) >= n)
      }
      const deadline = Date.now() + stepTimeout
      let timedOut = false
      while (!complete()) {
        const left = deadline - Date.now()
        if (left <= 0) {
          timedOut = true
          break
        }
        await Promise.race([new Promise<void>((r) => (wake = r)), sleep(Math.min(left, 100))])
      }
      await sleep(DRAIN)
      const got = out.slice(start)
      const unordered = step.unordered !== undefined
      const a = canonical(normalized(data, step, step.expect), unordered)
      const b = canonical(normalized(data, step, got), unordered)
      const ok = !timedOut && a.length === b.length && a.every((x, i) => x === b[i])
      steps.push({
        index,
        ops: opsOf(step),
        ok,
        timedOut,
        got,
        difference: ok ? null : firstDifference(a.map((x) => JSON.parse(x)), b.map((x) => JSON.parse(x)))
      })
    }
  } finally {
    await endpoint.close()
    core.close?.()
  }
  return { name: data.name, ok: steps.every((s) => s.ok) && !cassette.unknown.length, steps, unknown: cassette.unknown }
}

/** Per op: green if every step that sends it is green in every case. */
export function opStatus(results: CaseResult[]): Map<string, { green: number; total: number }> {
  const out = new Map<string, { green: number; total: number }>()
  for (const r of results) {
    for (const s of r.steps) {
      for (const op of new Set(s.ops)) {
        const v = out.get(op) ?? { green: 0, total: 0 }
        v.total++
        if (s.ok) v.green++
        out.set(op, v)
      }
    }
  }
  return out
}
