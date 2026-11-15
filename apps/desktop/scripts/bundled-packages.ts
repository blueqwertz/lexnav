// Vite/Rollup plugin: records which npm packages end up in a bundle (main, preload, renderer)
// in out/bundled-packages.json – the input of scripts/third_party_notices.py (launch plan 1.5).
// Only what is really bundled counts, not every devDependency.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import type { Plugin } from 'vite'

const OUT = resolve(__dirname, '../out/bundled-packages.json')

/** "/…/node_modules/.pnpm/x@1/node_modules/@scope/name/dist/a.js" → "/…/node_modules/@scope/name" */
export function packageRoot(id: string): string | null {
  const clean = id.replace(/^\0/, '').split('?')[0]
  const i = clean.lastIndexOf('/node_modules/')
  if (i < 0) return null
  const rest = clean.slice(i + '/node_modules/'.length).split('/')
  const name = rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0]
  return clean.slice(0, i + '/node_modules/'.length) + name
}

export function bundledPackages(part: string, manifest = OUT): Plugin {
  return {
    name: 'bundled-packages',
    apply: 'build',
    generateBundle() {
      const roots = new Set<string>()
      for (const id of this.getModuleIds()) {
        const r = packageRoot(id)
        if (r && existsSync(resolve(r, 'package.json'))) roots.add(r)
      }
      const all: Record<string, string[]> = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : {}
      all[part] = [...roots].sort()
      mkdirSync(dirname(manifest), { recursive: true })
      writeFileSync(manifest, JSON.stringify(all, null, 1))
    }
  }
}
