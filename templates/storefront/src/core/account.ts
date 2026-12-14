// Customer sessions on the storefront server. The token ShopNex returns at sign-in lives in an httpOnly
// cookie; pages send it back with every Storefront API call made for the customer (shopnexFor).
import type { AstroCookies } from 'astro'
import { ORPCError, isDefinedError, safe, type Customer } from '@shopnex/storefront-sdk'
import type { AccountErrorKey } from './account-text'
import { shopnex, shopnexFor } from './shopnex'

const COOKIE = 'shopnex_customer'
// Matches how long ShopNex keeps a customer session (SESSION_TTL_MS in @shopnex/customers)
const MAX_AGE_S = 7 * 24 * 60 * 60

export const tokenOf = (cookies: AstroCookies) => cookies.get(COOKIE)?.value

export function startSession(cookies: AstroCookies, request: Request, url: URL, token: string) {
  // Behind a TLS-terminating proxy the URL says http; the proxy says what the browser used (as the middleware reads it)
  const forwarded = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim()
  const protocol = forwarded === 'http' || forwarded === 'https' ? forwarded : url.protocol.slice(0, -1)
  cookies.set(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: protocol === 'https',
    path: '/',
    maxAge: MAX_AGE_S,
  })
}

export const endSession = (cookies: AstroCookies) => cookies.delete(COOKIE, { path: '/' })

/** False when the shop turned customer accounts off (Settings → General): the account pages are then not found */
export async function accountsEnabled() {
  return (await shopnex.shop.get().catch(() => null))?.customerAccounts !== false
}

/** The signed-in customer, and a client acting for them; null customer when not signed in or expired */
export async function session(cookies: AstroCookies) {
  const token = tokenOf(cookies)
  const client = shopnexFor(token)
  if (!token) return { client, customer: null as Customer | null }
  const [error, customer] = await safe(client.customer.get())
  if (!error) return { client, customer }
  if (isDefinedError(error) && error.code === 'UNAUTHORIZED') {
    endSession(cookies)
    return { client, customer: null as Customer | null }
  }
  throw error
}

/** Only paths inside the account come back from `?next=` (no open redirects) */
export const safeNext = (value: string | null | undefined) =>
  value && /^\/account(\/[\w\-./]*)?$/.test(value) ? value : '/account'

/** What a failed customer call tells the shopper: the key of its text (customer.errors.*, see account-text) */
export function messageFor(error: unknown): AccountErrorKey {
  if (error instanceof ORPCError) {
    if (error.code === 'INVALID_CODE') return 'customer.errors.invalidCode'
    // Asking for codes and trying them are limited separately; either way the shopper just waits
    if (error.code === 'TOO_MANY_REQUESTS') return 'customer.errors.tooMany'
    if (error.code === 'CUSTOMER_LOGIN_UNAVAILABLE') return 'customer.errors.unavailable'
    if (error.status === 400) return 'customer.errors.invalidEmail'
  }
  return 'customer.errors.generic'
}
