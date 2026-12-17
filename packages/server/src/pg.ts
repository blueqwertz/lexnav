// Postgres implementation of the login and user-data store (Neon over HTTPS on Vercel: one
// round trip per statement, no connection to keep warm). Binary values are stored as base64
// text so that nothing depends on the driver's bytea handling.

import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import type { AuthStore, Ceremony, CeremonyMode, Credential, Owner, UserFile } from './store.ts'

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS lexnav_owner (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    id TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL DEFAULT 0, created BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS lexnav_credentials (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES lexnav_owner(id) ON DELETE CASCADE,
    public_key TEXT NOT NULL, counter BIGINT NOT NULL, transports TEXT NOT NULL,
    created BIGINT NOT NULL, last_used BIGINT)`,
  `CREATE TABLE IF NOT EXISTS lexnav_ceremonies (
    id TEXT PRIMARY KEY, challenge TEXT NOT NULL, mode TEXT NOT NULL, user_id TEXT, expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS lexnav_user_files (
    user_id TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL, updated BIGINT NOT NULL)`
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
    // Schema once per instance, in one round trip; CREATE … IF NOT EXISTS is idempotent across instances.
    this.ready ??= (async () => {
      await this.sql.transaction(SCHEMA.map((stmt) => this.sql.query(stmt)))
    })().catch((error: unknown) => {
      this.ready = undefined
      throw error
    })
    return this.ready
  }

  async owner(): Promise<Owner | null> {
    const [row] = await this.q('SELECT id, epoch FROM lexnav_owner WHERE singleton')
    return row ? { id: String(row.id), epoch: Number(row.epoch) } : null
  }

  async claim(user: string, c: Credential, now: number): Promise<boolean> {
    // One statement: the credential is only inserted if this very statement created the owner.
    const rows = await this.q(
      `WITH o AS (
         INSERT INTO lexnav_owner (singleton, id, epoch, created) VALUES (TRUE, $1, 0, $2)
         ON CONFLICT DO NOTHING RETURNING id)
       INSERT INTO lexnav_credentials (id, user_id, public_key, counter, transports, created)
       SELECT $3, o.id, $4, $5, $6, $2 FROM o RETURNING id`,
      [user, now, c.id, Buffer.from(c.publicKey).toString('base64'), c.counter, JSON.stringify(c.transports)]
    )
    return rows.length === 1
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
    const [row] = await this.q('UPDATE lexnav_owner SET epoch = epoch + 1 WHERE id = $1 RETURNING epoch', [user])
    return row ? Number(row.epoch) : 0
  }

  async putCeremony(c: Ceremony): Promise<void> {
    await this.q(
      `WITH gone AS (DELETE FROM lexnav_ceremonies WHERE expires <= $6)
       INSERT INTO lexnav_ceremonies (id, challenge, mode, user_id, expires) VALUES ($1, $2, $3, $4, $5)`,
      [c.id, c.challenge, c.mode, c.user, c.expires, Date.now()]
    )
  }

  async takeCeremony(id: string, now: number): Promise<Ceremony | null> {
    const [row] = await this.q('DELETE FROM lexnav_ceremonies WHERE id = $1 RETURNING *', [id])
    if (!row || Number(row.expires) <= now) return null
    return { id: String(row.id), challenge: String(row.challenge), mode: row.mode as CeremonyMode, user: row.user_id === null ? null : String(row.user_id), expires: Number(row.expires) }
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

  async close(): Promise<void> {}
}
