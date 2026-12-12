// Test helper: call the TypeScript core in-process the way the worker does
// (dispatch + events + cancel), with the same error shape as the IPC layer.
import { Cancelled, Core, errorReply } from '../src/runtime/core.ts'

export class CoreCallError extends Error {
  readonly type: string

  constructor(message: string, type: string) {
    super(message)
    this.type = type
  }
}

export function caller(core: Core) {
  const request = <T = any>(op: string, data: unknown = {}, onEvent?: (e: unknown) => void) => {
    const ctl = new AbortController()
    let reject: (e: Error) => void = () => {}
    const result = new Promise<T>((res, rej) => {
      reject = rej
      core
        .dispatch(op, data ?? {}, { emit: (e) => !ctl.signal.aborted && onEvent?.(e), signal: ctl.signal })
        .then((v) => !ctl.signal.aborted && res(v as T))
        .catch((e) => {
          if (e instanceof Cancelled || ctl.signal.aborted) return
          const r = errorReply(e)
          rej(new CoreCallError(r.error, r.error_type))
        })
    })
    return {
      result,
      cancel: () => {
        ctl.abort()
        reject(new Error('abgebrochen'))
      }
    }
  }
  return { request, call: <T = any>(op: string, data: unknown = {}, onEvent?: (e: unknown) => void) => request<T>(op, data, onEvent).result }
}
