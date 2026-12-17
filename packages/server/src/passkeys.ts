// WebAuthn ceremonies of the owner login (behaviour reference: ris_core/passkeys.py, without
// invitation links): "claim" registers the very first passkey and makes its holder the owner,
// "login" authenticates with a discoverable passkey, "add" lets the logged-in owner register a
// further device. Challenges are single use, expire after five minutes and are bound to the
// mode (and for "add" to the owner).

import { randomBytes } from 'node:crypto'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON
} from '@simplewebauthn/server'
import type { AuthStore, CeremonyMode, Credential } from './store.ts'

export const CEREMONY_MS = 5 * 60_000

export class PasskeyError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.status = status
  }
}

export const MSG_INVALID = 'Passkey-Vorgang ungültig oder abgelaufen.'
export const MSG_CLAIMED = 'LexNav ist bereits eingerichtet. Melde dich mit deinem Passkey an.'
export const MSG_LOGIN_REQUIRED = 'Dafür musst du angemeldet sein.'

export interface PasskeyContext {
  store: AuthStore
  rpId: string
  origin: string
  now: () => number
}

export interface Options {
  challenge: string
  publicKey: unknown
}

const token = (bytes = 32): string => randomBytes(bytes).toString('base64url')

function isMode(value: unknown): value is CeremonyMode {
  return value === 'claim' || value === 'login' || value === 'add'
}

/** Options for one ceremony. `sessionUser` is the logged-in owner, if any. */
export async function startCeremony(ctx: PasskeyContext, mode: unknown, sessionUser: string | null): Promise<Options> {
  if (!isMode(mode)) throw new PasskeyError(MSG_INVALID)
  const now = ctx.now()
  const owner = await ctx.store.owner()
  let user: string | null = null
  let publicKey: unknown
  if (mode === 'login') {
    if (!owner) throw new PasskeyError('LexNav ist noch nicht eingerichtet.', 409)
    publicKey = await generateAuthenticationOptions({ rpID: ctx.rpId, timeout: CEREMONY_MS, userVerification: 'required' })
  } else {
    if (mode === 'claim') {
      if (owner) throw new PasskeyError(MSG_CLAIMED, 409)
      user = randomBytes(16).toString('hex')
    } else {
      if (!owner || sessionUser !== owner.id) throw new PasskeyError(MSG_LOGIN_REQUIRED, 401)
      user = owner.id
    }
    const existing = mode === 'add' ? await ctx.store.credentials(user) : []
    publicKey = await generateRegistrationOptions({
      rpName: 'LexNav',
      rpID: ctx.rpId,
      userID: new TextEncoder().encode(user),
      userName: 'LexNav',
      userDisplayName: 'LexNav',
      timeout: CEREMONY_MS,
      attestationType: 'none',
      excludeCredentials: existing.map((c) => ({ id: c.id, transports: c.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }
    })
  }
  const challenge = (publicKey as { challenge: string }).challenge
  const id = token()
  await ctx.store.putCeremony({ id, challenge, mode, user, expires: now + CEREMONY_MS })
  return { challenge: id, publicKey }
}

export interface Verified {
  mode: CeremonyMode
  user: string
}

/** Check the browser's answer; returns the owner to log in (claim, login) or confirm (add). */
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
    const owner = await ctx.store.owner()
    if (!stored || !owner || stored.user !== owner.id) throw new PasskeyError(MSG_INVALID)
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
  if (ceremony.mode === 'claim') {
    if (!(await ctx.store.claim(user, stored, now))) throw new PasskeyError(MSG_CLAIMED, 409)
  } else {
    const owner = await ctx.store.owner()
    if (!owner || owner.id !== user) throw new PasskeyError(MSG_LOGIN_REQUIRED, 401)
    try {
      await ctx.store.addCredential(stored, now)
    } catch {
      throw new PasskeyError('Dieser Passkey ist bereits eingerichtet.', 409)
    }
  }
  return { mode: ceremony.mode, user }
}
