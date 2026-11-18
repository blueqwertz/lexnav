// Bridge client: runs `python -m ris_core.bridge` as a child process and speaks its
// line-delimited JSON-RPC (docs/DESIGN.md „Frontend ↔ Bridge ↔ ris_core“). Pure Node – no
// Electron import, so tests and the smoke test can use it directly.
//
// Same behaviour as apps/tui/internal/rpc/client.go: one pending entry per request id, events
// before the final result go to the request's listener, cancel sends {"cancel": id} and ends the
// request locally, a dying bridge fails every pending request with the last stderr line.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'

export const PROTOCOL = 1

export class BridgeError extends Error {
  constructor(
    message: string,
    public type: string = '',
    public op: string = ''
  ) {
    super(message)
    this.name = 'BridgeError'
  }
}

export class BridgeDown extends Error {
  constructor(public detail = '') {
    super(detail ? `Bridge nicht erreichbar: ${detail}` : 'Bridge nicht erreichbar')
    this.name = 'BridgeDown'
  }
}

export class Cancelled extends Error {
  constructor() {
    super('abgebrochen')
    this.name = 'Cancelled'
  }
}

export interface Command {
  cmd: string
  args: string[]
}

/** Split a command line on spaces, honouring '…' and "…" (like the Go client's splitArgs). */
export function splitArgs(s: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote = ''
  let has = false
  for (const ch of s) {
    if (quote && ch === quote) {
      quote = ''
    } else if (!quote && (ch === '"' || ch === "'")) {
      quote = ch
      has = true
    } else if (!quote && ch === ' ') {
      if (cur || has) out.push(cur)
      cur = ''
      has = false
    } else {
      cur += ch
    }
  }
  if (cur || has) out.push(cur)
  return out
}

/** Default bridge command: `uv run --quiet --project <repo> python -m ris_core.bridge`;
 * RIS_BRIDGE (or --bridge) replaces the whole command line. */
export function bridgeCommand(repo: string, override = process.env.RIS_BRIDGE): Command {
  if (override && override.trim()) {
    const parts = splitArgs(override.trim())
    return { cmd: parts[0], args: parts.slice(1) }
  }
  return { cmd: 'uv', args: ['run', '--quiet', '--project', repo, 'python', '-m', 'ris_core.bridge'] }
}

/** A GUI app started from Finder/Dock has a minimal PATH (no ~/.local/bin, Homebrew …):
 * add the usual places where uv lives. */
export function augmentedPath(path = process.env.PATH ?? '', home = homedir()): string {
  const extra = [
    join(home, '.local', 'bin'),
    join(home, '.cargo', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin'
  ]
  const have = path.split(delimiter).filter(Boolean)
  for (const p of extra) if (!have.includes(p) && existsSync(p)) have.push(p)
  return have.join(delimiter)
}

type EventFn = (event: unknown) => void

interface Pending {
  op: string
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  onEvent?: EventFn
}

export interface CallHandle<T = unknown> {
  id: string
  result: Promise<T>
  cancel: () => void
}

export class BridgeClient {
  private proc: ChildProcessWithoutNullStreams | null = null
  private next = 0
  private pending = new Map<string, Pending>()
  private buf = ''
  private stderrTail = ''
  private deadErr: BridgeDown | null = null
  private exited: Promise<void> = Promise.resolve()
  onDown?: (err: BridgeDown) => void

  constructor(
    private command: Command,
    private env: NodeJS.ProcessEnv = process.env
  ) {}

  get alive(): boolean {
    return this.proc !== null && this.deadErr === null
  }

  get dead(): BridgeDown | null {
    return this.deadErr
  }

  stderr(): string {
    return this.stderrTail
  }

  lastStderrLine(): string {
    const s = this.stderrTail.trim()
    const i = s.lastIndexOf('\n')
    return i >= 0 ? s.slice(i + 1) : s
  }

  start(): void {
    this.deadErr = null
    this.buf = ''
    let proc: ChildProcessWithoutNullStreams
    try {
      proc = spawn(this.command.cmd, this.command.args, {
        env: { ...this.env, PATH: augmentedPath(this.env.PATH), PYTHONUNBUFFERED: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      })
    } catch (e) {
      this.die(`Bridge startet nicht (${this.command.cmd}): ${(e as Error).message}`)
      return
    }
    this.proc = proc
    proc.stdout.setEncoding('utf8')
    proc.stderr.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => this.onData(chunk))
    proc.stderr.on('data', (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-8192)
    })
    proc.stdin.on('error', () => {
      /* EPIPE when the bridge died – handled by 'exit' */
    })
    this.exited = new Promise((resolve) => {
      let done = false
      const finish = (detail: string) => {
        if (done) return
        done = true
        this.die(detail)
        resolve()
      }
      proc.on('error', (e) => finish(`Bridge startet nicht (${this.command.cmd}): ${e.message}`))
      proc.on('exit', () => {
        // let the stderr pipe drain first: the last line is the reason
        setTimeout(() => finish(this.lastStderrLine()), 20)
      })
    })
  }

  private die(detail: string): void {
    if (this.deadErr) return
    this.deadErr = new BridgeDown(detail)
    this.proc = null
    for (const [, p] of this.pending) p.reject(this.deadErr)
    this.pending.clear()
    this.onDown?.(this.deadErr)
  }

  private onData(chunk: string): void {
    this.buf += chunk
    let nl: number
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim()
      this.buf = this.buf.slice(nl + 1)
      if (line) this.onLine(line)
    }
  }

  private onLine(line: string): void {
    let env: { id?: string | null; result?: unknown; error?: string; error_type?: string; event?: unknown }
    try {
      env = JSON.parse(line)
    } catch {
      return
    }
    if (env.id == null) return
    const p = this.pending.get(env.id)
    if (!p) return
    if ('error' in env && env.error !== undefined) {
      this.pending.delete(env.id)
      p.reject(new BridgeError(env.error ?? '', env.error_type ?? '', p.op))
    } else if ('result' in env) {
      this.pending.delete(env.id)
      p.resolve(env.result)
    } else if ('event' in env) {
      p.onEvent?.(env.event)
    }
  }

  private send(obj: unknown): boolean {
    if (!this.proc) return false
    try {
      return this.proc.stdin.write(JSON.stringify(obj) + '\n') || true
    } catch {
      return false
    }
  }

  /** Start a request; `result` resolves with the final result, `cancel` ends it. */
  request<T = unknown>(op: string, data: unknown = {}, onEvent?: EventFn): CallHandle<T> {
    const id = String(++this.next)
    let cancel = () => {}
    const result = new Promise<T>((resolve, reject) => {
      if (this.deadErr || !this.proc) {
        reject(this.deadErr ?? new BridgeDown('nicht gestartet'))
        return
      }
      this.pending.set(id, { op, resolve: resolve as (v: unknown) => void, reject, onEvent })
      if (!this.send({ id, op, data: data ?? {} })) {
        this.pending.delete(id)
        reject(new BridgeDown(this.lastStderrLine()))
        return
      }
      cancel = () => {
        if (this.pending.delete(id)) {
          this.send({ cancel: id })
          reject(new Cancelled())
        }
      }
    })
    return { id, result, cancel: () => cancel() }
  }

  call<T = unknown>(op: string, data: unknown = {}, onEvent?: EventFn): Promise<T> {
    return this.request<T>(op, data, onEvent).result
  }

  /** Close stdin (the bridge shuts down cleanly) and wait; kill after `timeoutMs`. */
  async close(timeoutMs = 3000): Promise<void> {
    const proc = this.proc
    if (!proc) return
    proc.stdin.end()
    const t = setTimeout(() => proc.kill(), timeoutMs)
    await this.exited
    clearTimeout(t)
  }
}
