// Which ris-navigator checkout runs the bridge – same order as the TUI (apps/tui/cmd/ris):
// --repo DIR > $RIS_NAVIGATOR_REPO > packages/ris_core found upwards from the app and from the
// working directory. The desktop app additionally remembers a folder chosen in a dialog.

import { existsSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export function isRepo(dir: string): boolean {
  try {
    return statSync(join(dir, 'packages', 'ris_core')).isDirectory()
  } catch {
    return false
  }
}

export function findRepo(start: string, depth = 12): string {
  let dir = resolve(start)
  for (let i = 0; i < depth; i++) {
    if (isRepo(dir)) return dir
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  return ''
}

/** `--repo DIR` / `--repo=DIR` and `--bridge "CMD"` / `--bridge=CMD` from argv. */
export function argValue(argv: string[], name: string): string {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === `--${name}` && i + 1 < argv.length) return argv[i + 1]
    if (a.startsWith(`--${name}=`)) return a.slice(name.length + 3)
  }
  return ''
}

export interface RepoSources {
  argv: string[]
  env: NodeJS.ProcessEnv
  starts: string[] // app path, executable dir, cwd
  remembered?: string
}

export function resolveRepo(src: RepoSources): { repo: string; from: string } {
  const arg = argValue(src.argv, 'repo')
  if (arg) return { repo: resolve(arg), from: '--repo' }
  if (src.env.RIS_NAVIGATOR_REPO) return { repo: resolve(src.env.RIS_NAVIGATOR_REPO), from: 'RIS_NAVIGATOR_REPO' }
  for (const s of src.starts) {
    if (!s || !existsSync(s)) continue
    const r = findRepo(s)
    if (r) return { repo: r, from: s }
  }
  if (src.remembered && isRepo(src.remembered)) return { repo: src.remembered, from: 'gemerkt' }
  return { repo: '', from: '' }
}
