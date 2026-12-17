// Postgres implementation of the login and user-data store (Neon over HTTPS on Vercel: one
// round trip per statement or transaction, no connection to keep warm). Binary values are stored
// as base64 text so that nothing depends on the driver's bytea handling.
//
// Registration takes a transaction-scoped advisory lock before it counts the users and inserts
// the new one: two racing registrations are serialised, and the second statement of each
// transaction (READ COMMITTED: a fresh snapshot) sees every user committed before it.

import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import { OWNER_NAME, nameKey, type AuthStore, type Ceremony, type CeremonyMode, type Credential, type Hit, type RegisterResult, type User, type UserFile } from './store.ts'

/** advisory lock key of user registration ("LEXN" as a 32-bit integer) */
const REGISTER_LOCK = 0x4c45584e

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS lexnav_users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
    admin BOOLEAN NOT NULL DEFAULT FALSE, epoch INTEGER NOT NULL DEFAULT 0, created BIGINT NOT NULL)`,
  // single-owner era; kept only to migrate its owner
  `CREATE TABLE IF NOT EXISTS lexnav_owner (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    id TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL DEFAULT 0, created BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS lexnav_credentials (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
    public_key TEXT NOT NULL, counter BIGINT NOT NULL, transports TEXT NOT NULL,
    created BIGINT NOT NULL, last_used BIGINT)`,
  'ALTER TABLE lexnav_credentials DROP CONSTRAINT IF EXISTS lexnav_credentials_user_id_fkey',
  'CREATE INDEX IF NOT EXISTS lexnav_credentials_user ON lexnav_credentials (user_id)',
  `CREATE TABLE IF NOT EXISTS lexnav_ceremonies (
    id TEXT PRIMARY KEY, challenge TEXT NOT NULL, mode TEXT NOT NULL, user_id TEXT, expires BIGINT NOT NULL)`,
  'ALTER TABLE lexnav_ceremonies ADD COLUMN IF NOT EXISTS name TEXT',
  `CREATE TABLE IF NOT EXISTS lexnav_user_files (
    user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, updated BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS lexnav_rate (
    key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires BIGINT NOT NULL)`,
  `INSERT INTO lexnav_users (id, name, name_key, admin, epoch, created)
    SELECT id, '${OWNER_NAME}', '${nameKey(OWNER_NAME)}', TRUE, epoch, created FROM lexnav_owner ON CONFLICT DO NOTHING`
]

type Row = Record<string, unknown>

function credentialFrom(row: Row): Credential {
  return {
    id: String(row.id),
    user: String(row.user_id),
    publicKey: new Uint8Array(Buffer.from(String(row.public_key), 'base64')),
    counter: Number(row.counter),
    transports: JSON.parse(String(row.transports)) as string[]
  }
}

export class PostgresAuthStore implements AuthStore {
  readonly kind = 'postgres'
  private readonly sql: NeonQueryFunction<false, false>
  private ready: Promise<void> | undefined

  constructor(url: string) {
    this.sql = neon(url)
  }

  private async q(text: string, params: unknown[] = []): Promise<Row[]> {
    await this.init()
    return (await this.sql.query(text, params)) as Row[]
  }

  init(): Promise<void> {
    // Schema once per instance, in one round trip; every statement is idempotent across instances.
    this.ready ??= (async () => {
      await this.sql.transaction(SCHEMA.map((stmt) => this.sql.query(stmt)))
    })().catch((error: unknown) => {
      this.ready = undefined
      throw error
    })
    return this.ready
  }

  async user(id: string): Promise<User | null> {
    const [row] = await this.q('SELECT id, name, admin, epoch FROM lexnav_users WHERE id = $1', [id])
    return row ? { id: String(row.id), name: String(row.name), admin: Boolean(row.admin), epoch: Number(row.epoch) } : null
  }

  async userCount(): Promise<number> {
    const [row] = await this.q('SELECT count(*)::int AS n FROM lexnav_users')
    return Number(row.n)
  }

  async nameTaken(name: string): Promise<boolean> {
    return (await this.q('SELECT 1 FROM lexnav_users WHERE name_key = $1', [nameKey(name)])).length > 0
  }

  async register(user: { id: string; name: string }, c: Credential, max: number, now: number): Promise<RegisterResult> {
    await this.init()
    const key = nameKey(user.name)
    const [, inserted] = (await this.sql.transaction([
      this.sql.query(`SELECT pg_advisory_xact_lock(${REGISTER_LOCK})`),
      this.sql.query(
        `WITH u AS (
           INSERT INTO lexnav_users (id, name, name_key, admin, epoch, created)
           SELECT $1, $2, $3, NOT EXISTS (SELECT 1 FROM lexnav_users), 0, $4
           WHERE (SELECT count(*) FROM lexnav_users) < $5
           ON CONFLICT DO NOTHING RETURNING id)
         INSERT INTO lexnav_credentials (id, user_id, public_key, counter, transports, created)
         SELECT $6, u.id, $7, $8, $9, $4 FROM u RETURNING id`,
        [user.id, user.name, key, now, max, c.id, Buffer.from(c.publicKey).toString('base64'), c.counter, JSON.stringify(c.transports)]
      )
    ])) as Row[][]
    if (inserted.length === 1) return 'ok'
    return (await this.userCount()) >= max ? 'full' : 'taken'
  }

  async deleteUser(id: string): Promise<void> {
    await this.init()
    await this.sql.transaction([
      this.sql.query('DELETE FROM lexnav_credentials WHERE user_id = $1', [id]),
      this.sql.query('DELETE FROM lexnav_user_files WHERE user_id = $1', [id]),
      this.sql.query('DELETE FROM lexnav_owner WHERE id = $1', [id]),
      this.sql.query('DELETE FROM lexnav_users WHERE id = $1', [id])
    ])
  }

  async addCredential(c: Credential, now: number): Promise<void> {
    await this.q(
      'INSERT INTO lexnav_credentials (id, user_id, public_key, counter, transports, created) VALUES ($1, $2, $3, $4, $5, $6)',
      [c.id, c.user, Buffer.from(c.publicKey).toString('base64'), c.counter, JSON.stringify(c.transports), now]
    )
  }

  async credential(id: string): Promise<Credential | null> {
    const [row] = await this.q('SELECT * FROM lexnav_credentials WHERE id = $1', [id])
    return row ? credentialFrom(row) : null
  }

  async credentials(user: string): Promise<Credential[]> {
    return (await this.q('SELECT * FROM lexnav_credentials WHERE user_id = $1 ORDER BY created', [user])).map(credentialFrom)
  }

  async touchCredential(id: string, counter: number, now: number): Promise<void> {
    await this.q('UPDATE lexnav_credentials SET counter = $1, last_used = $2 WHERE id = $3', [counter, now, id])
  }

  async bumpEpoch(user: string): Promise<number> {
    const [row] = await this.q('UPDATE lexnav_users SET epoch = epoch + 1 WHERE id = $1 RETURNING epoch', [user])
    return row ? Number(row.epoch) : 0
  }

  async putCeremony(c: Ceremony): Promise<void> {
    await this.q(
      `WITH gone AS (DELETE FROM lexnav_ceremonies WHERE expires <= $7)
       INSERT INTO lexnav_ceremonies (id, challenge, mode, user_id, name, expires) VALUES ($1, $2, $3, $4, $5, $6)`,
      [c.id, c.challenge, c.mode, c.user, c.name, c.expires, Date.now()]
    )
  }

  async takeCeremony(id: string, now: number): Promise<Ceremony | null> {
    const [row] = await this.q('DELETE FROM lexnav_ceremonies WHERE id = $1 RETURNING *', [id])
    if (!row || Number(row.expires) <= now) return null
    return {
      id: String(row.id), challenge: String(row.challenge), mode: row.mode as CeremonyMode,
      user: row.user_id === null ? null : String(row.user_id), name: row.name == null ? null : String(row.name), expires: Number(row.expires)
    }
  }

  async userFile(user: string): Promise<UserFile | null> {
    const [row] = await this.q('SELECT version, data FROM lexnav_user_files WHERE user_id = $1', [user])
    return row ? { version: Number(row.version), data: new Uint8Array(Buffer.from(String(row.data), 'base64')) } : null
  }

  async userFileVersion(user: string): Promise<number> {
    const [row] = await this.q('SELECT version FROM lexnav_user_files WHERE user_id = $1', [user])
    return row ? Number(row.version) : 0
  }

  async saveUserFile(user: string, expected: number, data: Uint8Array, now: number): Promise<boolean> {
    const b64 = Buffer.from(data).toString('base64')
    const rows = expected === 0
      ? await this.q('INSERT INTO lexnav_user_files (user_id, version, data, updated) VALUES ($1, 1, $2, $3) ON CONFLICT DO NOTHING RETURNING version', [user, b64, now])
      : await this.q('UPDATE lexnav_user_files SET version = version + 1, data = $2, updated = $3 WHERE user_id = $1 AND version = $4 RETURNING version', [user, b64, now, expected])
    return rows.length === 1
  }

  async hit(hits: Hit[], now: number): Promise<number[]> {
    if (hits.length === 0) return []
    if (Math.random() < 0.01) void this.q('DELETE FROM lexnav_rate WHERE expires <= $1', [now]).catch(() => {})
    const rows = await this.q(
      `INSERT INTO lexnav_rate (key, count, expires) SELECT k, 1, e FROM unnest($1::text[], $2::bigint[]) AS t(k, e)
       ON CONFLICT (key) DO UPDATE SET count = lexnav_rate.count + 1 RETURNING key, count`,
      [hits.map((h) => h.key), hits.map((h) => h.expires)]
    )
    const counts = new Map(rows.map((r) => [String(r.key), Number(r.count)]))
    return hits.map((h) => counts.get(h.key) ?? 0)
  }

  async close(): Promise<void> {}
}
