// Server configuration, only from the environment (LEXNAV_* variables, AGENTS.md).

import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface Config {
  /** public origin of the app, e.g. https://lexnav.limlei.at (WebAuthn origin, CSRF check) */
  origin: string
  /** WebAuthn relying party ID (the host name without port) */
  rpId: string
  /** HMAC key of the session cookie (≥ 32 characters, LEXNAV_SESSION_SECRET) */
  sessionSecret: string
  /** Postgres URL of the login and user-data store (Neon on Vercel) */
  databaseUrl: string
  /** SQLite file for login and user data when no Postgres is configured (self-hosting, dev) */
  authDb: string
  /** directory for the shared legal-data cache and the working copies of user files */
  dataDir: string
  /** directory of the web build to serve under /app (local runs; Vercel serves it statically) */
  webDir: string
  /** directory of the landing page to serve under / (local runs) */
  landingDir: string
  secureCookie: boolean
  /** trusted proxies in front of the server (X-Forwarded-For) */
  proxyHops: number
  /** header with the client IP set by the platform: 'vercel' (x-vercel-forwarded-for, then
   *  x-real-ip), another header name, or '' (X-Forwarded-For with proxyHops / socket address) */
  ipHeader: string
  /** most accounts that may exist (LEXNAV_MAX_USERS) */
  maxUsers: number
  /** search requests (SEARCH_OPS) without login, per IP; 0 switches a limit off */
  limitAnonMinute: number
  limitAnonDay: number
  /** search requests with login, per account */
  limitUserMinute: number
  limitUserDay: number
  /** all requests of anonymous connections per IP and minute (per instance) */
  limitAnonOpsMinute: number
  /** registration attempts (passkey options for a new account) per IP */
  limitSignupHour: number
  limitSignupDay: number
  limitAccountDay: number
  limitExemptReadOps: boolean
  maxConnections: number
  maxConnectionsPerIp: number
  maxMessage: number
  /** outgoing requests per second and source; 0 (default): no pacing, as on the desktop – the core
   *  still allows at most LEXNAV_MAX_PER_HOST (4) parallel requests per host */
  rate: number
  host: string
  port: number
}

export const MIN_SECRET = 32

function int(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = Number(env[name])
  return env[name] !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): Config {
  const origin = (env.LEXNAV_ORIGIN || 'https://lexnav.limlei.at').replace(/\/+$/, '')
  const rpId = env.LEXNAV_PASSKEY_RP_ID || new URL(origin).hostname
  const onVercel = Boolean(env.VERCEL)
  return {
    origin,
    rpId,
    sessionSecret: env.LEXNAV_SESSION_SECRET ?? '',
    databaseUrl: env.LEXNAV_DATABASE_URL || env.DATABASE_URL || '',
    // Never a throwaway file on serverless: accounts would vanish with the instance.
    authDb: onVercel ? '' : env.LEXNAV_AUTH_DB || join(env.LEXNAV_DATA_DIR || join(tmpdir(), 'lexnav'), 'auth.db'),
    dataDir: env.LEXNAV_DATA_DIR || join(tmpdir(), 'lexnav'),
    webDir: env.LEXNAV_WEB_DIR ?? '',
    landingDir: env.LEXNAV_LANDING_DIR ?? '',
    secureCookie: env.LEXNAV_INSECURE_COOKIE !== '1',
    proxyHops: int(env, 'LEXNAV_PROXY_HOPS', onVercel ? 1 : 0),
    ipHeader: (env.LEXNAV_IP_HEADER ?? (onVercel ? 'vercel' : '')).toLowerCase().replace(/^none$/, ''),
    maxUsers: int(env, 'LEXNAV_MAX_USERS', 100),
    limitAnonMinute: int(env, 'LEXNAV_LIMIT_ANON_MINUTE', 20),
    limitAnonDay: int(env, 'LEXNAV_LIMIT_ANON_DAY', 200),
    limitUserMinute: int(env, 'LEXNAV_LIMIT_USER_MINUTE', 60),
    limitUserDay: int(env, 'LEXNAV_LIMIT_USER_DAY', 2000),
    limitAnonOpsMinute: int(env, 'LEXNAV_LIMIT_ANON_OPS_MINUTE', 300),
    limitSignupHour: int(env, 'LEXNAV_LIMIT_SIGNUP_HOUR', 5),
    limitSignupDay: int(env, 'LEXNAV_LIMIT_SIGNUP_DAY', 20),
    limitAccountDay: int(env, 'LEXNAV_LIMIT_ACCOUNT_DAY', 5000),
    limitExemptReadOps: env.LEXNAV_LIMIT_EXEMPT_READ_OPS !== '0',
    maxConnections: int(env, 'LEXNAV_MAX_CONNECTIONS', 500),
    maxConnectionsPerIp: int(env, 'LEXNAV_MAX_CONNECTIONS_PER_IP', 20),
    maxMessage: int(env, 'LEXNAV_MAX_MESSAGE', 256 * 1024),
    rate: int(env, 'LEXNAV_RATE_PER_HOST', 0),
    host: env.LEXNAV_HOST || '127.0.0.1',
    port: int(env, 'LEXNAV_PORT', 8080)
  }
}
