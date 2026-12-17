// Two serverless instances (two UserFiles with their own working directories) share one store:
// a save based on an outdated copy is merged instead of overwriting the other instance's data.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../../core/src/index.ts'
import { SqliteAuthStore } from '../src/store.ts'
import { UserFiles } from '../src/userfiles.ts'

let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function addProject(path: string, name: string): void {
  const s = new Store(path, { shared: ':memory:', journal: 'DELETE' })
  s.run('INSERT INTO projects (name, created) VALUES (?, ?)', name, 1)
  s.close()
}

function projects(path: string): string[] {
  const s = new Store(path, { shared: ':memory:', journal: 'DELETE' })
  const names = s.all('SELECT name FROM projects ORDER BY name').map((r) => String(r.name))
  s.close()
  return names
}

describe('UserFiles', () => {
  it('merges concurrent changes of two instances', async () => {
    dir = mkdtempSync(join(tmpdir(), 'lexnav-userfiles-'))
    const store = new SqliteAuthStore(':memory:')
    await store.init()
    const user = 'owner-0123456789'
    const a = new UserFiles(store, join(dir, 'a'), () => {})
    const b = new UserFiles(store, join(dir, 'b'), () => {})
    const fa = await a.open(user)
    const fb = await b.open(user)
    addProject(fa.path, 'Alpha')
    fa.changed()
    await fa.release()
    expect(await store.userFileVersion(user)).toBe(1)
    addProject(fb.path, 'Beta')
    fb.changed()
    await fb.release()
    expect(await store.userFileVersion(user)).toBe(2)
    // a third instance loads the merged copy
    const c = new UserFiles(store, join(dir, 'c'), () => {})
    const fc = await c.open(user)
    expect(projects(fc.path)).toEqual(['Alpha', 'Beta'])
    await fc.release()
    // an idle working copy is reloaded when the stored version moved on
    const fa2 = await a.open(user)
    expect(projects(fa2.path)).toEqual(['Alpha', 'Beta'])
    await fa2.release()
  })
})
