// The web server's layout: each user file plus one legal-data cache attached as `shared`
// (Store(users/<id>.db, shared=cache.db) in store.py).
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Store } from '../src/runtime/store.ts'

let dir = ''
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

describe('Store with a shared cache', () => {
  it('keeps the legal-data cache shared and the user data separate', () => {
    dir = mkdtempSync(join(tmpdir(), 'lexnav-store-'))
    const shared = join(dir, 'cache.db')
    const a = new Store(join(dir, 'a.db'), { shared })
    const b = new Store(join(dir, 'b.db'), { shared, journal: 'DELETE' })
    a.run('INSERT INTO cache (key, value, fetched) VALUES (?, ?, ?)', 'k', 'v', 1)
    expect(b.one('SELECT value FROM cache WHERE key = ?', 'k')?.value).toBe('v')
    a.run('INSERT INTO settings (key, value) VALUES (?, ?)', 'theme', '"dark"')
    expect(b.one('SELECT value FROM settings WHERE key = ?', 'theme')).toBeUndefined()
    expect(a.one("SELECT name FROM main.sqlite_master WHERE name = 'cache'")).toBeUndefined()
    expect(b.one('PRAGMA main.journal_mode')?.journal_mode).toBe('delete')
    a.close()
    b.close()
  })
})
