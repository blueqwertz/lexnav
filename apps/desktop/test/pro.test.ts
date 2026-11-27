// @vitest-environment jsdom

// Free/Pro cut in the renderer (launch plan 3.2): friendly hint, no RPC, no crash.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { FakeBridge } from './fake'
import { get, initialState, newPane, set, setTransport, useApp } from '../src/renderer/src/state/store'
import { run } from '../src/renderer/src/features/commands'
import { mark } from '../src/renderer/src/features/marks'
import { addToProject } from '../src/renderer/src/features/open'
import { errText, RpcError } from '../src/renderer/src/lib/rpc'
import { allowed, BETA_PLAN, FEATURES, PRO_ID, proHint, SERVER_OPS } from '../src/shared/features'
import type { Plan } from '../src/shared/features'
import type { Hello } from '../src/shared/types'

const free: Plan = { tier: 'free', beta: false, pro_until: null, canceled: false, trial: false }
let f: FakeBridge

function withPlan(plan: Plan | undefined): void {
  const hello: Hello = { protocol: 1, version: 'fake', units: 'utf16', ops: [], ai: { available: false }, settings: {}, plan }
  set({ hello })
}

beforeEach(() => {
  useApp.setState(initialState(), true)
  const p = newPane()
  set({ panes: [p], focus: p.id })
  f = new FakeBridge()
  setTransport(f)
  vi.restoreAllMocks()
})

describe('features.ts', () => {
  it('declares every feature once, with a hint', () => {
    for (const id of PRO_ID) expect(proHint(id)).toContain(FEATURES[id].label)
    expect(proHint('marks')).toContain('bleiben sichtbar')
    expect(SERVER_OPS).toContain('marks_add')
  })
  it('beta and Pro allow everything, Free nothing of the Pro list', () => {
    for (const id of PRO_ID) {
      expect(allowed(BETA_PLAN, id)).toBe(true)
      expect(allowed(undefined, id)).toBe(true)
      expect(allowed(free, id)).toBe(false)
    }
  })
})

describe('Free mode', () => {
  it('shows the hint instead of calling the server', () => {
    withPlan(free)
    toast.dismiss()
    const ids = ['judikatur', 'fassungen', 'lawAt', 'watchToggle', 'mark1', 'addToProject']
    for (const id of ids) expect(() => run(id)).not.toThrow()
    mark(get().focus, 1)
    addToProject(get().focus)
    const hints = toast.getHistory().map((t) => String((t as { title?: unknown }).title))
    expect(hints.some((h) => h.includes('Judikatur zu einer Norm ist eine Pro-Funktion'))).toBe(true)
    expect(hints.some((h) => h.includes('Markieren ist eine Pro-Funktion'))).toBe(true)
    expect(f.calls.map((c) => c.op)).not.toEqual(expect.arrayContaining(['marks_add']))
    expect(f.calls.filter((c) => /^(marks_add|project_add_current|watch_toggle|judikatur|norm_)/.test(c.op))).toEqual([])
  })

  it('does not block the same commands in Pro or beta', () => {
    for (const plan of [undefined, BETA_PLAN]) {
      withPlan(plan)
      toast.dismiss()
      const before = toast.getHistory().length
      addToProject(get().focus) // nothing open: its own warning, not the Pro hint
      const added = toast.getHistory().slice(before).map((t) => String((t as { title?: unknown }).title))
      expect(added.some((h) => h.includes('Pro-Funktion'))).toBe(false)
    }
  })

  it('turns a server refusal into plain text without a type prefix', () => {
    const e = new RpcError('Das ist eine Pro-Funktion.', 'ProRequired', 'marks_add')
    expect(errText(e)).toBe('Das ist eine Pro-Funktion.')
  })
})
