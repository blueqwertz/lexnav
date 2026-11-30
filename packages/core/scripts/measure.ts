// Performance of the core (launch plan K.1/K.5, docs/TS-CORE.md „Leistung messen“), live sources:
//
//   node packages/core/scripts/measure.ts [--core py|ts] [--runs 3] [--scroll] [--desktop] [--log FILE]
//
// Core (stdio bridge, fresh database per run, as the desktop app talks to it):
//   start    spawn → hello answered
//   533      search "533 abgb" → session_open with § 533 in the window (text is there)
//   scroll   ABGB from § 1: full TOC, then every § in chunks of 8 in reading order, as the
//            reader asks while scrolling (cold: empty cache, sources live; warm: second pass)
// Desktop (--desktop, Electron through Playwright, built app in apps/desktop/out):
//   start    launch → hello answered in the renderer
//   533      quick search "533 abgb" → "§ 533." visible in the reader
//
// --core ts runs `node packages/core/dist/bridge.js` (from K.4). The scroll pass sends about
// 1 500 requests to the RIS (4 in parallel at most): run it once, not in a loop.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const args = process.argv.slice(2)
const opt = (name: string, def: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1]! : def
}
const core = opt('core', process.env.LEXNAV_CORE ?? 'py')
const runs = Number(opt('runs', '3'))
const logFile = opt('log', '')
const lines: string[] = []
const log = (s: string) => {
  console.log(s)
  lines.push(s)
}

function bridgeCommand(): [string, string[]] {
  if (core === 'ts') return [process.execPath, [join(ROOT, 'packages/core/dist/bridge.js')]]
  return ['uv', ['run', '--locked', '--quiet', '--project', ROOT, 'python', '-m', 'ris_core.bridge']]
}

class Bridge {
  private proc: ChildProcessWithoutNullStreams
  private n = 0
  private waiting = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()

  constructor(env: NodeJS.ProcessEnv) {
    const [cmd, argv] = bridgeCommand()
    this.proc = spawn(cmd, argv, { cwd: ROOT, env })
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      const msg = JSON.parse(line) as { id: string; result?: unknown; error?: string; event?: unknown }
      if ('event' in msg) return
      const w = this.waiting.get(msg.id)
      if (!w) return
      this.waiting.delete(msg.id)
      if (msg.error !== undefined) w.reject(new Error(msg.error))
      else w.resolve(msg.result)
    })
    this.proc.stderr.resume()
  }

  call<T>(op: string, data: Record<string, unknown> = {}): Promise<T> {
    const id = String(++this.n)
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.proc.stdin.write(JSON.stringify({ id, op, data }) + '\n')
    })
  }

  close(): Promise<void> {
    return new Promise((r) => {
      this.proc.once('exit', () => r())
      this.proc.stdin.end()
    })
  }
}

interface Outcome { law: Record<string, unknown>; open_hit: Record<string, unknown> }
interface Opened { session: { key: string; entries: unknown[] }; docs: { doc: { title: string } }[] }

function freshEnv(dir: string): NodeJS.ProcessEnv {
  return { ...process.env, RIS_NAVIGATOR_DB: join(dir, 'ris.db'), RIS_NAVIGATOR_AI: 'off' }
}

const ms = (t0: number) => Math.round(performance.now() - t0)
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

async function open(b: Bridge, text: string): Promise<Opened> {
  const out = await b.call<Outcome>('search', { text, ai: false })
  return b.call<Opened>('session_open', { law: out.law, focus: out.open_hit })
}

async function coreRuns(): Promise<void> {
  const start: number[] = []
  const first: number[] = []
  for (let i = 0; i < runs; i++) {
    const dir = mkdtempSync(join(tmpdir(), 'lexnav-k1-measure-'))
    try {
      let t0 = performance.now()
      const b = new Bridge(freshEnv(dir))
      await b.call('hello', { units: 'utf16' })
      start.push(ms(t0))
      t0 = performance.now()
      const o = await open(b, '533 abgb')
      if (!o.docs.some((d) => d.doc.title.startsWith('§ 533'))) throw new Error('§ 533 nicht im Fenster')
      first.push(ms(t0))
      await b.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  log(`core=${core} start (spawn → hello): ${start.join(', ')} ms · Median ${median(start)} ms`)
  log(`core=${core} 533 abgb (search → session_open mit Text, kalter Cache): ${first.join(', ')} ms · Median ${median(first)} ms`)
}

async function scroll(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lexnav-k1-measure-'))
  try {
    const b = new Bridge(freshEnv(dir))
    await b.call('hello', { units: 'utf16' })
    const o = await open(b, '1 abgb')
    const key = o.session.key
    for (const pass of ['kalt', 'warm']) {
      const t0 = performance.now()
      const toc = await b.call<{ entries: unknown[] }>('session_toc', { key })
      let errors = 0
      for (let i = 0; i < toc.entries.length; i += 8) {
        const idx = Array.from({ length: Math.min(8, toc.entries.length - i) }, (_, k) => i + k)
        const d = await b.call<{ errors: string[] }>('session_docs', { key, indices: idx })
        errors += d.errors.length
      }
      log(`core=${core} ABGB durchscrollen (${pass}): ${toc.entries.length} Einträge in ${ms(t0)} ms` +
        (errors ? ` · ${errors} Fehler` : ''))
    }
    await b.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// the parts of Playwright's Electron API used here (playwright is a dependency of apps/desktop)
interface Page {
  waitForFunction(fn: () => unknown, arg: null, opts: { timeout: number }): Promise<unknown>
  evaluate<T>(fn: () => T): Promise<T>
}
interface ElectronApp {
  firstWindow(): Promise<Page>
  close(): Promise<void>
}
interface Playwright {
  _electron: { launch(o: { args: string[]; env: Record<string, string> }): Promise<ElectronApp> }
}
/** what the page sees: the renderer's debug hook (App.tsx) and the document */
interface PageGlobals {
  __ris?: { state(): { hello: unknown }; acceptTerms(): void; search(q: string): void }
  document: { body: { innerText: string } }
}

async function desktop(): Promise<void> {
  const req = createRequire(join(ROOT, 'apps/desktop/package.json'))
  const { _electron } = req('playwright') as Playwright
  const start: number[] = []
  const first: number[] = []
  for (let i = 0; i < runs; i++) {
    const dir = mkdtempSync(join(tmpdir(), 'lexnav-k1-measure-'))
    try {
      const env = { ...freshEnv(dir), RIS_NAVIGATOR_REPO: ROOT } as Record<string, string>
      if (core === 'ts') env.RIS_BRIDGE = `${process.execPath} ${join(ROOT, 'packages/core/dist/bridge.js')}`
      let t0 = performance.now()
      const app = await _electron.launch({ args: [join(ROOT, 'apps/desktop'), `--user-data-dir=${join(dir, 'electron')}`], env })
      const win = await app.firstWindow()
      await win.waitForFunction(() => !!(globalThis as unknown as PageGlobals).__ris?.state().hello, null, { timeout: 60_000 })
      start.push(ms(t0))
      await win.evaluate(() => (globalThis as unknown as PageGlobals).__ris?.acceptTerms())
      t0 = performance.now()
      await win.evaluate(() => (globalThis as unknown as PageGlobals).__ris?.search('533 abgb'))
      await win.waitForFunction(() => (globalThis as unknown as PageGlobals).document.body.innerText.includes('§ 533.'), null, { timeout: 60_000 })
      first.push(ms(t0))
      await app.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  log(`desktop core=${core} Kaltstart (Start → hello im Fenster): ${start.join(', ')} ms · Median ${median(start)} ms`)
  log(`desktop core=${core} 533 abgb bis Text sichtbar: ${first.join(', ')} ms · Median ${median(first)} ms`)
}

log(`# ${new Date().toISOString()} · ${process.platform}/${process.arch} · Node ${process.version} · core=${core} · runs=${runs}`)
await coreRuns()
if (args.includes('--scroll')) await scroll()
if (args.includes('--desktop')) await desktop()
if (logFile) appendFileSync(logFile, lines.join('\n') + '\n\n')
