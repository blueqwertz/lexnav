// Login and user-data store. Up to `max` people can register with a passkey and a user name
// (LEXNAV_MAX_USERS). The cap and the unique name are enforced in one atomic database step, so
// racing registrations can never exceed it. The first user (or the owner of an installation from
// the single-owner era, migrated on start) is the admin. Each user has their own passkeys, session
// epoch and user file; further passkeys can only be added by the logged-in user themselves.
//
// The store also keeps the shared rate-limit counters (search requests per IP or account and
// window), so that all serverless instances see the same counts. Counter keys are salted hashes.
//
// Two implementations: SQLite (self-hosting, local development, tests) and Postgres (Neon on
// Vercel, src/pg.ts). Both keep no state outside the database.

import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export interface User {
  id: string
  /** chosen user name as typed (trimmed) */
  name: string
  admin: boolean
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

export type CeremonyMode = 'register' | 'login' | 'add'

export interface Ceremony {
  /** opaque handle the browser sends back (not the WebAuthn challenge itself) */
  id: string
  challenge: string
  mode: CeremonyMode
  /** user ID for "add" ceremonies, the planned user ID for "register" */
  user: string | null
  /** chosen user name ("register") */
  name: string | null
  expires: number
}

export interface UserFile {
  version: number
  /** gzip of the user's SQLite file */
  data: Uint8Array
}

export type RegisterResult = 'ok' | 'full' | 'taken'

export interface Hit {
  key: string
  /** when the counter may be forgotten (end of its window) */
  expires: number
}

export interface AuthStore {
  readonly kind: 'sqlite' | 'postgres'
  init(): Promise<void>
  user(id: string): Promise<User | null>
  userCount(): Promise<number>
  nameTaken(name: string): Promise<boolean>
  /** Atomically create a user with its first passkey if fewer than `max` users exist and the
   *  name is free. The first user becomes admin. */
  register(user: { id: string; name: string }, credential: Credential, max: number, now: number): Promise<RegisterResult>
  /** Remove a user with passkeys and user data. */
  deleteUser(id: string): Promise<void>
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
  /** Count one hit on each counter; returns the new counts in the same order. */
  hit(hits: Hit[], now: number): Promise<number[]>
  close(): Promise<void>
}

export const NAME_MIN = 3
export const NAME_MAX = 32
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} ._-]*[\p{L}\p{N}]$/u

/** The user name as stored (NFC, trimmed, single spaces) or null if it is not acceptable. */
export function cleanName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.normalize('NFC').trim().replace(/\s+/g, ' ')
  const length = [...name].length
  if (length < NAME_MIN || length > NAME_MAX || !NAME_RE.test(name)) return null
  return name
}

/** Uniqueness key of a user name: case- and compatibility-insensitive. */
export function nameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** The name given to an owner migrated from the single-owner store. */
export const OWNER_NAME = 'Admin'

const SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
  admin INTEGER NOT NULL DEFAULT 0, epoch INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS credentials (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
  public_key BLOB NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL,
  created INTEGER NOT NULL, last_used INTEGER
);
CREATE INDEX IF NOT EXISTS credentials_user ON credentials (user_id);
CREATE TABLE IF NOT EXISTS ceremonies (
  id TEXT PRIMARY KEY, challenge TEXT NOT NULL, mode TEXT NOT NULL, user_id TEXT, name TEXT, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_files (
  user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, data BLOB NOT NULL, updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_hits (
  key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL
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

function userFrom(row: Row): User {
  return { id: String(row.id), name: String(row.name), admin: Boolean(row.admin), epoch: Number(row.epoch) }
}

export class SqliteAuthStore implements AuthStore {
  readonly kind = 'sqlite'
  private readonly db: DatabaseSync

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec('PRAGMA busy_timeout=10000')
    this.db.exec('PRAGMA journal_mode=WAL')
  }

  private tableSql(name: string): string | null {
    const row = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as Row | undefined
    return row ? String(row.sql) : null
  }

  async init(): Promise<void> {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // Single-owner era: credentials referenced owner(id); drop that foreign key.
      if (this.tableSql('credentials')?.includes('REFERENCES owner')) this.db.exec('ALTER TABLE credentials RENAME TO credentials_v1')
      const ceremonies = this.tableSql('ceremonies')
      if (ceremonies && !/\bname TEXT\b/.test(ceremonies)) this.db.exec('DROP TABLE ceremonies')
      this.db.exec(SQLITE_SCHEMA)
      if (this.tableSql('credentials_v1')) {
        this.db.exec('INSERT OR IGNORE INTO credentials SELECT id, user_id, public_key, counter, transports, created, last_used FROM credentials_v1')
        this.db.exec('DROP TABLE credentials_v1')
      }
      if (this.tableSql('owner')) {
        this.db.prepare('INSERT OR IGNORE INTO users (id, name, name_key, admin, epoch, created) SELECT id, ?, ?, 1, epoch, created FROM owner')
          .run(OWNER_NAME, nameKey(OWNER_NAME))
        this.db.exec('DROP TABLE owner')
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async user(id: string): Promise<User | null> {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined
    return row ? userFrom(row) : null
  }

  async userCount(): Promise<number> {
    return Number((this.db.prepare('SELECT count(*) AS n FROM users').get() as Row).n)
  }

  async nameTaken(name: string): Promise<boolean> {
    return Boolean(this.db.prepare('SELECT 1 FROM users WHERE name_key = ?').get(nameKey(name)))
  }

  async register(user: { id: string; name: string }, c: Credential, max: number, now: number): Promise<RegisterResult> {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const count = Number((this.db.prepare('SELECT count(*) AS n FROM users').get() as Row).n)
      let result: RegisterResult = 'ok'
      if (count >= max) result = 'full'
      else if (this.db.prepare('SELECT 1 FROM users WHERE name_key = ?').get(nameKey(user.name))) result = 'taken'
      if (result !== 'ok') {
        this.db.exec('ROLLBACK')
        return result
      }
      this.db.prepare('INSERT INTO users (id, name, name_key, admin, epoch, created) VALUES (?, ?, ?, ?, 0, ?)')
        .run(user.id, user.name, nameKey(user.name), count === 0 ? 1 : 0, now)
      this.insertCredential(c, now)
      this.db.exec('COMMIT')
      return 'ok'
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  async deleteUser(id: string): Promise<void> {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const table of ['credentials', 'user_files']) this.db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id)
      this.db.prepare('DELETE FROM users WHERE id = ?').run(id)
      this.db.exec('COMMIT')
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
    const row = this.db.prepare('UPDATE users SET epoch = epoch + 1 WHERE id = ? RETURNING epoch').get(user) as Row | undefined
    return row ? Number(row.epoch) : 0
  }

  async putCeremony(c: Ceremony): Promise<void> {
    this.db.prepare('DELETE FROM ceremonies WHERE expires <= ?').run(Date.now())
    this.db.prepare('INSERT INTO ceremonies (id, challenge, mode, user_id, name, expires) VALUES (?, ?, ?, ?, ?, ?)')
      .run(c.id, c.challenge, c.mode, c.user, c.name, c.expires)
  }

  async takeCeremony(id: string, now: number): Promise<Ceremony | null> {
    const row = this.db.prepare('DELETE FROM ceremonies WHERE id = ? RETURNING *').get(id) as Row | undefined
    if (!row || Number(row.expires) <= now) return null
    return {
      id: String(row.id), challenge: String(row.challenge), mode: row.mode as CeremonyMode,
      user: row.user_id === null ? null : String(row.user_id), name: row.name === null ? null : String(row.name), expires: Number(row.expires)
    }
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

  async hit(hits: Hit[], now: number): Promise<number[]> {
    if (Math.random() < 0.01) this.db.prepare('DELETE FROM rate_hits WHERE expires <= ?').run(now)
    const up = this.db.prepare(
      'INSERT INTO rate_hits (key, count, expires) VALUES (?, 1, ?) ON CONFLICT (key) DO UPDATE SET count = count + 1 RETURNING count'
    )
    return hits.map((h) => Number((up.get(h.key, h.expires) as Row).count))
  }

  async close(): Promise<void> {
    this.db.close()
  }
}
