// Session cookie: a signed, stateless token, so every serverless instance that knows
// LEXNAV_SESSION_SECRET accepts it. It carries the owner's session epoch; "log out everywhere"
// raises the epoch in the store and with it invalidates every older cookie.

import { createHmac, timingSafeEqual } from 'node:crypto'
import { MIN_SECRET } from './config.ts'

export const COOKIE = 'lexnav_app'
export const SESSION_SECONDS = 30 * 86400

export interface Session {
  user: string
  epoch: number
  expires: number
}

function b64(data: Buffer | string): string {
  return Buffer.from(data).toString('base64url')
}

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(`lexnav-session.${payload}`).digest('base64url')
}

export function issueToken(secret: string, user: string, epoch: number, now = Date.now()): string {
  if (secret.length < MIN_SECRET) throw new Error('LEXNAV_SESSION_SECRET fehlt oder ist zu kurz')
  const payload = b64(JSON.stringify({ u: user, e: epoch, exp: Math.floor(now / 1000) + SESSION_SECONDS }))
  return `${payload}.${sign(secret, payload)}`
}

/** The session of a token, or null if it is forged, malformed or expired. */
export function readToken(secret: string, token: string | undefined, now = Date.now()): Session | null {
  if (secret.length < MIN_SECRET || !token || token.length > 1024) return null
  const parts = token.split('.')
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null
  const expected = Buffer.from(sign(secret, parts[0]))
  const given = Buffer.from(parts[1])
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  let data: unknown
  try {
    data = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!data || typeof data !== 'object') return null
  const { u, e, exp } = data as Record<string, unknown>
  if (typeof u !== 'string' || !Number.isSafeInteger(e) || !Number.isSafeInteger(exp)) return null
  if (Math.floor(now / 1000) >= (exp as number)) return null
  return { user: u, epoch: e as number, expires: exp as number }
}

export function parseCookies(header: string | undefined): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const name = part.slice(0, i).trim()
    if (name && !out.has(name)) out.set(name, part.slice(i + 1).trim())
  }
  return out
}

export function sessionCookie(token: string, secure: boolean): string {
  return `${COOKIE}=${token}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
}

export function clearCookie(secure: boolean): string {
  return `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
}
