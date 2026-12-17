// Login and user-data store. One owner per installation: as long as nobody has claimed LexNav,
// exactly one person can register a passkey; the claim is a single atomic statement guarded by
// a unique key, so two racing claims can never both succeed. After that only the logged-in
// owner can add further passkeys.
//
// Two implementations: SQLite (self-hosting, local development, tests) and Postgres (Neon on
// Vercel, src/pg.ts). Both keep no state outside the database.

import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface Owner {
  id: string
  /** raised by "log out everywhere"; session cookies with an older epoch are invalid */
  epoch: number
}

export interface Credential {
  /** base64url credential ID */
  id: string
  user: string
  publicKey: Uint8Array
  counter: number
  transports: string[]
}

export type CeremonyMode = 'claim' | 'login' | 'add'

export interface Ceremony {
  /** opaque handle the browser sends back (not the WebAuthn challenge itself) */
  id: string
  challenge: string
  mode: CeremonyMode
  /** owner ID for "add" ceremonies, the planned owner ID for "claim" */
  user: string | null
  expires: number
}

export interface UserFile {
  version: number
  /** gzip of the user's SQLite file */
  data: Uint8Array
}

export interface AuthStore {
  readonly kind: 'sqlite' | 'postgres'
  init(): Promise<void>
  owner(): Promise<Owner | null>
  /** Atomically make `user` the owner with its first passkey. False if someone was faster. */
  claim(user: string, credential: Credential, now: number): Promise<boolean>
  addCredential(credential: Credential, now: number): Promise<void>
  credential(id: string): Promise<Credential | null>
  credentials(user: string): Promise<Credential[]>
  touchCredential(id: string, counter: number, now: number): Promise<void>
  bumpEpoch(user: string): Promise<number>
  putCeremony(ceremony: Ceremony): Promise<void>
  /** Remove and return a ceremony that has not expired (single use). */
  takeCeremony(id: string, now: number): Promise<Ceremony | null>
  userFile(user: string): Promise<UserFile | null>
  /** Store a new version if the stored one is still `expected` (0: none yet). */
  saveUserFile(user: string, expected: number, data: Uint8Array, now: number): Promise<boolean>
  userFileVersion(user: string): Promise<number>
  close(): Promise<void>
}

const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS owner (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  id TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS credentials (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES owner(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL,
  created INTEGER NOT NULL, last_used INTEGER
);
CREATE TABLE IF NOT EXISTS ceremonies (
  id TEXT PRIMARY KEY, challenge TEXT NOT NULL, mode TEXT NOT NULL, user_id TEXT, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_files (
  user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, data BLOB NOT NULL, updated INTEGER NOT NULL
);
`

type Row = Record<string, unknown>

function credentialFrom(row: Row): Credential {
  return {
    id: String(row.id),
    user: String(row.user_id),
    publicKey: new Uint8Array(row.public_key as Uint8Array),
    counter: Number(row.counter),
    transports: JSON.parse(String(row.transports)) as string[]
  }
}

export class SqliteAuthStore implements AuthStore {
  readonly kind = 'sqlite'
  private readonly db: DatabaseSync

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA busy_timeout=10000')
    this.db.exec('PRAGMA journal_mode=WAL')
    this.db.exec('PRAGMA foreign_keys=ON')
  }

  async init(): Promise<void> {
    this.db.exec(SQLITE_SCHEMA)
  }

  async owner(): Promise<Owner | null> {
    const row = this.db.prepare('SELECT id, epoch FROM owner WHERE singleton = 1').get() as Row | undefined
    return row ? { id: String(row.id), epoch: Number(row.epoch) } : null
  }

  async claim(user: string, c: Credential, now: number): Promise<boolean> {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const r = this.db.prepare('INSERT OR IGNORE INTO owner (singleton, id, epoch, created) VALUES (1, ?, 0, ?)').run(user, now)
      if (Number(r.changes) !== 1) {
        this.db.exec('ROLLBACK')
        return false
      }
      this.insertCredential(c, now)
      this.db.exec('COMMIT')
      return true
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private insertCredential(c: Credential, now: number): void {
    this.db.prepare('INSERT INTO credentials (id, user_id, public_key, counter, transports, created) VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.id, c.user, c.publicKey, c.counter, JSON.stringify(c.transports), now)
  }

  async addCredential(c: Credential, now: number): Promise<void> {
    this.insertCredential(c, now)
  }

  async credential(id: string): Promise<Credential | null> {
    const row = this.db.prepare('SELECT * FROM credentials WHERE id = ?').get(id) as Row | undefined
    return row ? credentialFrom(row) : null
  }

  async credentials(user: string): Promise<Credential[]> {
    return (this.db.prepare('SELECT * FROM credentials WHERE user_id = ? ORDER BY created').all(user) as Row[]).map(credentialFrom)
  }

  async touchCredential(id: string, counter: number, now: number): Promise<void> {
    this.db.prepare('UPDATE credentials SET counter = ?, last_used = ? WHERE id = ?').run(counter, now, id)
  }

  async bumpEpoch(user: string): Promise<number> {
    const row = this.db.prepare('UPDATE owner SET epoch = epoch + 1 WHERE id = ? RETURNING epoch').get(user) as Row | undefined
    return row ? Number(row.epoch) : 0
  }

  async putCeremony(c: Ceremony): Promise<void> {
    this.db.prepare('DELETE FROM ceremonies WHERE expires <= ?').run(Date.now())
    this.db.prepare('INSERT INTO ceremonies (id, challenge, mode, user_id, expires) VALUES (?, ?, ?, ?, ?)').run(c.id, c.challenge, c.mode, c.user, c.expires)
  }

  async takeCeremony(id: string, now: number): Promise<Ceremony | null> {
    const row = this.db.prepare('DELETE FROM ceremonies WHERE id = ? RETURNING *').get(id) as Row | undefined
    if (!row || Number(row.expires) <= now) return null
    return { id: String(row.id), challenge: String(row.challenge), mode: row.mode as CeremonyMode, user: row.user_id === null ? null : String(row.user_id), expires: Number(row.expires) }
  }

  async userFile(user: string): Promise<UserFile | null> {
    const row = this.db.prepare('SELECT version, data FROM user_files WHERE user_id = ?').get(user) as Row | undefined
    return row ? { version: Number(row.version), data: new Uint8Array(row.data as Uint8Array) } : null
  }

  async userFileVersion(user: string): Promise<number> {
    const row = this.db.prepare('SELECT version FROM user_files WHERE user_id = ?').get(user) as Row | undefined
    return row ? Number(row.version) : 0
  }

  async saveUserFile(user: string, expected: number, data: Uint8Array, now: number): Promise<boolean> {
    const r = expected === 0
      ? this.db.prepare('INSERT OR IGNORE INTO user_files (user_id, version, data, updated) VALUES (?, 1, ?, ?)').run(user, data, now)
      : this.db.prepare('UPDATE user_files SET version = version + 1, data = ?, updated = ? WHERE user_id = ? AND version = ?').run(data, now, user, expected)
    return Number(r.changes) === 1
  }

  async close(): Promise<void> {
    this.db.close()
  }
}
