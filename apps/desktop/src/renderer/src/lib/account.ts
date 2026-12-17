// Anonymous use of the web app (server: `hello.account` is false). Ops that store user data
// fail with AccountRequired, rate limits with RateLimited; neither says anything about sources.

import { RpcError } from './rpc'

export const LOGIN_HREF = '/login?next=/app/'
export const ACCOUNT_HREF = '/login'

/** Error types that are about the user's account or usage, not about the data sources. */
export const LIMIT_ERROR_TYPES = ['AccountRequired', 'RateLimited'] as const

export function isLimitError(e: unknown): boolean {
  return e instanceof RpcError && (LIMIT_ERROR_TYPES as readonly string[]).includes(e.type)
}

/** Header and menu entry: anonymous → sign up or log in; signed in → account page; unknown → account page. */
export function accountEntry(account: boolean | undefined): { label: string; href: string } {
  return account === false ? { label: 'Anmelden', href: LOGIN_HREF } : { label: 'Konto', href: ACCOUNT_HREF }
}
