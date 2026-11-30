import { describe, expect, expectTypeOf, it } from 'vitest'

import { OPS, isOp, type Op, type OpSpec } from '../src/protocol/ops.ts'
import { PROTOCOL } from '../src/protocol/wire.ts'
import { loadCase } from './golden/case.ts'

describe('protocol types', () => {
  it('OpSpec describes exactly the ops of OPS', () => {
    expectTypeOf<keyof OpSpec>().toEqualTypeOf<Op>()
    expect(new Set(OPS).size).toBe(OPS.length)
    expect(isOp('session_open')).toBe(true)
    expect(isOp('op_session_open')).toBe(false)
  })

  it('OPS and the protocol version match the Python bridge (golden hello)', () => {
    const hello = loadCase('protocol').steps[0]!.expect[0]!.result as { protocol: number; ops: string[] }
    expect(hello.protocol).toBe(PROTOCOL)
    expect([...OPS]).toEqual(hello.ops)
  })
})
