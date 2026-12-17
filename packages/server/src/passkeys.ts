// WebAuthn ceremonies of the login (behaviour reference: ris_core/passkeys.py, without
// invitation links): "register" creates a new account with a chosen user name and its first
// passkey (as long as there are places left), "login" authenticates with a discoverable passkey,
// "add" lets a logged-in user register a further device for their own account. Challenges are
// single use, expire after five minutes and are bound to the mode (and for "add" to the user).

import { randomBytes } from 'node:crypto'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON
} from '@simplewebauthn/server'
import { cleanName, type AuthStore, type CeremonyMode, type Credential } from './store.ts'

export const CEREMONY_MS = 5 * 60_000

export class PasskeyError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export const MSG_INVALID = 'Passkey-Vorgang ungültig oder abgelaufen.'
export const MSG_KNOWN = 'Dieser Passkey ist bereits eingerichtet.'
export const MSG_FULL = 'Die Registrierung ist derzeit geschlossen: Alle Plätze sind vergeben.'
export const MSG_TAKEN = 'Dieser Benutzername ist bereits vergeben. Bitte wähle einen anderen.'
export const MSG_NAME = 'Bitte wähle einen Benutzernamen mit 3 bis 32 Zeichen (Buchstaben, Ziffern, Leerzeichen, Punkt, Binde- oder Unterstrich).'
export const MSG_LOGIN_REQUIRED = 'Dafür musst du angemeldet sein.'

export interface PasskeyContext {
  store: AuthStore
  rpId: string
  origin: string
  now: () => number
  /** most accounts that may exist (LEXNAV_MAX_USERS) */
  maxUsers: number
}

export interface Options {
  challenge: string
  publicKey: unknown
}

const token = (bytes = 32): string => randomBytes(bytes).toString('base64url')

function isMode(value: unknown): value is CeremonyMode {
  return value === 'register' || value === 'login' || value === 'add'
}

/** Options for one ceremony. `sessionUser` is the logged-in user, if any. */
export async function startCeremony(ctx: PasskeyContext, mode: unknown, sessionUser: string | null, rawName?: unknown): Promise<Options> {
  if (!isMode(mode)) throw new PasskeyError(MSG_INVALID)
  const now = ctx.now()
  let user: string | null = null
  let name: string | null = null
  let publicKey: unknown
  if (mode === 'login') {
    publicKey = await generateAuthenticationOptions({ rpID: ctx.rpId, timeout: CEREMONY_MS, userVerification: 'required' })
  } else {
    if (mode === 'register') {
      name = cleanName(rawName)
      if (!name) throw new PasskeyError(MSG_NAME)
      // early answers for the form; register() checks both again atomically
      if ((await ctx.store.userCount()) >= ctx.maxUsers) throw new PasskeyError(MSG_FULL, 409)
      if (await ctx.store.nameTaken(name)) throw new PasskeyError(MSG_TAKEN, 409)
      user = randomBytes(16).toString('hex')
    } else {
      const current = sessionUser ? await ctx.store.user(sessionUser) : null
      if (!current) throw new PasskeyError(MSG_LOGIN_REQUIRED, 401)
      user = current.id
      name = current.name
    }
    const existing = mode === 'add' ? await ctx.store.credentials(user) : []
    publicKey = await generateRegistrationOptions({
      rpName: 'LexNav',
      rpID: ctx.rpId,
      userID: new TextEncoder().encode(user),
      userName: name,
      userDisplayName: name,
      timeout: CEREMONY_MS,
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.id, transports: c.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
    })
  }
  const challenge = (publicKey as { challenge: string }).challenge
  const id = token()
  await ctx.store.putCeremony({ id, challenge, mode, user, name: mode === 'register' ? name : null, expires: now + CEREMONY_MS })
  return { challenge: id, publicKey }
}

export interface Verified {
  mode: CeremonyMode
  user: string
}

/** Check the browser's answer; returns the user to log in (register, login) or confirm (add). */
export async function finishCeremony(ctx: PasskeyContext, body: Record<string, unknown>, sessionUser: string | null): Promise<Verified> {
  const id = body.challenge
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(id)) throw new PasskeyError(MSG_INVALID)
  const now = ctx.now()
  const ceremony = await ctx.store.takeCeremony(id, now)
  if (!ceremony || (body.mode !== undefined && body.mode !== ceremony.mode)) throw new PasskeyError(MSG_INVALID)
  const credential = body.credential
  if (!credential || typeof credential !== 'object') throw new PasskeyError(MSG_INVALID)
  const expected = { expectedChallenge: ceremony.challenge, expectedOrigin: ctx.origin, expectedRPID: ctx.rpId, requireUserVerification: true }

  if (ceremony.mode === 'login') {
    const response = credential as AuthenticationResponseJSON
    const stored = typeof response.id === 'string' ? await ctx.store.credential(response.id) : null
    if (!stored || !(await ctx.store.user(stored.user))) throw new PasskeyError(MSG_INVALID)
    const handle = response.response?.userHandle
    if (handle && Buffer.from(handle, 'base64url').toString('utf8') !== stored.user) throw new PasskeyError(MSG_INVALID)
    let result
    try {
      result = await verifyAuthenticationResponse({
        ...expected,
        response,
        credential: { id: stored.id, publicKey: new Uint8Array(stored.publicKey), counter: stored.counter, transports: stored.transports as never }
      })
    } catch {
      throw new PasskeyError(MSG_INVALID)
    }
    if (!result.verified) throw new PasskeyError(MSG_INVALID)
    await ctx.store.touchCredential(stored.id, result.authenticationInfo.newCounter, now)
    return { mode: 'login', user: stored.user }
  }

  const user = ceremony.user
  if (!user) throw new PasskeyError(MSG_INVALID)
  if (ceremony.mode === 'add' && sessionUser !== user) throw new PasskeyError(MSG_LOGIN_REQUIRED, 401)
  let result
  try {
    result = await verifyRegistrationResponse({ ...expected, response: credential as RegistrationResponseJSON })
  } catch {
    throw new PasskeyError(MSG_INVALID)
  }
  if (!result.verified) throw new PasskeyError(MSG_INVALID)
  const info = result.registrationInfo.credential
  const stored: Credential = {
    id: info.id,
    user,
    publicKey: new Uint8Array(info.publicKey),
    counter: info.counter,
    transports: (info.transports ?? []).filter((t) => typeof t === 'string').slice(0, 8)
  }
  if (ceremony.mode === 'register') {
    const name = cleanName(ceremony.name)
    if (!name) throw new PasskeyError(MSG_INVALID)
    if (await ctx.store.credential(stored.id)) throw new PasskeyError(MSG_KNOWN, 409)
    const result = await ctx.store.register({ id: user, name }, stored, ctx.maxUsers, now)
    if (result === 'full') throw new PasskeyError(MSG_FULL, 409)
    if (result === 'taken') throw new PasskeyError(MSG_TAKEN, 409)
  } else {
    if (!(await ctx.store.user(user))) throw new PasskeyError(MSG_LOGIN_REQUIRED, 401)
    try {
      await ctx.store.addCredential(stored, now)
    } catch {
      throw new PasskeyError(MSG_KNOWN, 409)
    }
  }
  return { mode: ceremony.mode, user }
}
