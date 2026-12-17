export { configFromEnv, type Config } from './config.ts'
export { createLexNavServer, safeNext, UNAUTHORIZED_CLOSE, type LexNavServer, type ServerOptions } from './app.ts'
export { SqliteAuthStore, type AuthStore } from './store.ts'
export { PostgresAuthStore } from './pg.ts'
export { WEB_OPS } from './web.ts'

import { configFromEnv, type Config } from './config.ts'
import { createLexNavServer, type LexNavServer } from './app.ts'
import { PostgresAuthStore } from './pg.ts'
import { SqliteAuthStore, type AuthStore } from './store.ts'

/** Postgres if a database URL is set, otherwise a SQLite file (never on Vercel), otherwise none. */
export function storeFor(cfg: Config): AuthStore | null {
  if (cfg.databaseUrl) return new PostgresAuthStore(cfg.databaseUrl)
  if (cfg.authDb) return new SqliteAuthStore(cfg.authDb)
  return null
}

export function serverFromEnv(env: NodeJS.ProcessEnv = process.env): LexNavServer {
  const config = configFromEnv(env)
  const store = storeFor(config)
  void store?.init().catch(() => console.error('login_store_init_failed'))
  return createLexNavServer({ config, store })
}
