// Each user's data (highlights, projects, watchlist, settings, history) is one SQLite file,
// as on the desktop and in ris_core/web.py (users/<id>.db). Serverless instances have no lasting
// disk, so each instance keeps a working copy and writes it back to the store (gzip, optimistic
// version) shortly after every change. If another instance wrote in between, the newer copy is
// merged in with the userdata import (lexnav-userdata: highlights, projects and watchlist are
// merged without duplicates) and saved again.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync, gzipSync } from 'node:zlib'
import { Store, exportData, importData } from '../../core/src/index.ts'
import type { AuthStore } from './store.ts'

interface Entry {
  user: string
  path: string
  /** version of the stored copy this working copy is based on */
  version: number
  watcher: DatabaseSync
  seen: number
  refs: number
  saving: Promise<void> | null
  dirty: boolean
  /** the account was deleted: never write this copy back */
  dropped: boolean
}

export interface UserFile {
  path: string
  /** call after every op: schedules a save if the file changed */
  changed(): void
  /** wait for pending saves and give the working copy back */
  release(): Promise<void>
}

const SAFE_ID = /^[A-Za-z0-9_-]{8,64}$/

export class UserFiles {
  private readonly entries = new Map<string, Entry>()
  private readonly store: AuthStore
  private readonly dir: string
  private readonly log: (message: string) => void

  constructor(store: AuthStore, dataDir: string, log: (message: string) => void = (m) => console.error(m)) {
    this.store = store
    this.dir = join(dataDir, 'users')
    this.log = log
  }

  async open(user: string): Promise<UserFile> {
    if (!SAFE_ID.test(user)) throw new Error('ungültige Konto-ID')
    let entry = this.entries.get(user)
    if (entry && entry.refs === 0 && !entry.saving) {
      // Another instance may have saved since: reload an idle working copy.
      const remote = await this.store.userFileVersion(user)
      if (remote !== entry.version) {
        entry.watcher.close()
        this.entries.delete(user)
        entry = undefined
      }
    }
    if (!entry) entry = await this.load(user)
    entry.refs++
    const e = entry
    let released = false
    return {
      path: e.path,
      changed: () => this.check(e),
      release: async () => {
        if (released) return
        released = true
        this.check(e)
        e.refs--
        await this.flush(e)
      }
    }
  }

  private async load(user: string): Promise<Entry> {
    mkdirSync(this.dir, { recursive: true })
    const path = join(this.dir, `${user}.db`)
    const remote = await this.store.userFile(user)
    const existing = this.entries.get(user)
    if (existing) return existing // loaded concurrently
    for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(path + suffix, { force: true })
    if (remote) {
      const tmp = `${path}.load`
      writeFileSync(tmp, gunzipSync(remote.data))
      renameSync(tmp, path)
    }
    const watcher = new DatabaseSync(path)
    watcher.exec('PRAGMA journal_mode=DELETE')
    const entry: Entry = { user, path, version: remote?.version ?? 0, watcher, seen: dataVersion(watcher), refs: 0, saving: null, dirty: false, dropped: false }
    this.entries.set(user, entry)
    return entry
  }

  /** Forget a deleted account's working copy; pending and later saves are skipped. */
  async drop(user: string): Promise<void> {
    const e = this.entries.get(user)
    if (!e) return
    e.dropped = true
    e.dirty = false
    await this.flush(e)
    this.entries.delete(user)
    e.watcher.close()
    for (const suffix of ['', '-journal', '-wal', '-shm']) rmSync(e.path + suffix, { force: true })
  }

  private check(e: Entry): void {
    if (e.dropped) return
    const now = dataVersion(e.watcher)
    if (now === e.seen) return
    e.seen = now
    e.dirty = true
    if (!e.saving) e.saving = this.saveLoop(e)
  }

  private async flush(e: Entry): Promise<void> {
    while (e.saving) await e.saving
  }

  private async saveLoop(e: Entry): Promise<void> {
    try {
      while (e.dirty) {
        e.dirty = false
        await this.save(e)
      }
    } catch (error) {
      e.dirty = true
      this.log(`userfile_save_failed error_type=${(error as Error).name}`)
    } finally {
      e.saving = null
    }
  }

  private async save(e: Entry): Promise<void> {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (e.dropped || !existsSync(e.path)) return
      const data = gzipSync(readFileSync(e.path))
      if (await this.store.saveUserFile(e.user, e.version, data, Date.now())) {
        e.version = e.version === 0 ? 1 : e.version + 1
        e.seen = dataVersion(e.watcher)
        return
      }
      await this.merge(e)
    }
    throw new Error('Nutzerdaten konnten nicht gespeichert werden')
  }

  /** Merge the newer stored copy into the working copy (import of its userdata export). */
  private async merge(e: Entry): Promise<void> {
    const remote = await this.store.userFile(e.user)
    if (!remote) {
      e.version = 0
      return
    }
    const tmp = `${e.path}.remote`
    rmSync(tmp, { force: true })
    writeFileSync(tmp, gunzipSync(remote.data))
    try {
      const theirs = new Store(tmp, { shared: ':memory:', journal: 'DELETE' })
      const exported = exportData(theirs)
      theirs.close()
      const mine = new Store(e.path, { shared: ':memory:', journal: 'DELETE' })
      try {
        importData(mine, exported)
      } finally {
        mine.close()
      }
    } finally {
      rmSync(tmp, { force: true })
    }
    e.version = remote.version
  }
}

function dataVersion(db: DatabaseSync): number {
  // data_version changes when another connection commits to the file – exactly the user's
  // own changes, since the shared cache is a different file.
  return Number((db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version)
}
