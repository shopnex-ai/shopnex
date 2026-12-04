// The two tokens this app signs for itself.
//
//  - the shop token in a webhook URL, so a delivery names its shop without exposing the instance URL inside a query
//    string Cashfree has to accept, and so a forged one is refused before any network call.
//  - the pay page's token, which carries display data only.
//
// Both are HMAC-SHA256 over a base64url body, with keys derived from the app's own key under distinct info strings, so
// a process restart does not invalidate a live checkout and one purpose's key never verifies another's.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'

/** A key for one purpose, derived from the app key */
export function purposeKey(appKey: string, purpose: 'webhook' | 'pay'): Buffer {
  return Buffer.from(
    hkdfSync('sha256', Buffer.from(appKey, 'utf8'), Buffer.alloc(0), `shopnex-cashfree-${purpose}-v1`, 32),
  )
}

const seal = (value: unknown, key: Buffer) => {
  const body = Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')
  return `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`
}

/** The body a signed token names, or null for any reason: forged, malformed, or signed with another key */
function open(token: string, key: Buffer): unknown {
  const [body, signature] = token.split('.')
  if (!body || !signature) return null
  const given = Buffer.from(signature, 'base64url')
  const expected = createHmac('sha256', key).update(body).digest()
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

export type ShopToken = { i: string; s: string }

/** The token in a webhook URL: the instance and the shop, nothing else */
export const sealShopToken = (shop: { instance: string; shopId: string }, key: Buffer): string =>
  seal({ i: shop.instance, s: shop.shopId } satisfies ShopToken, key)

export function readShopToken(token: string, key: Buffer): { instance: string; shopId: string } | null {
  const value = open(token, key)
  if (typeof value !== 'object' || value === null) return null
  const { i, s } = value as Partial<ShopToken>
  if (typeof i !== 'string' || typeof s !== 'string') return null
  // It must be an http(s) origin: the app will make a network call on the strength of this
  if (!/^https?:\/\/[^\s]+$/.test(i)) return null
  return { instance: i, shopId: s }
}

export type PayPayload = {
  paymentSessionId: string
  environment: 'sandbox' | 'production'
  orderNumber: number
  amountCents: number
  currency: string
  /** Where the buyer goes after paying: ShopNex's own confirmation page */
  returnUrl: string
  /** After this the page says the payment closed rather than opening Cashfree */
  expiresAt: string
}

export const sealPayToken = (payload: PayPayload, key: Buffer): string => seal(payload, key)

/** The payload a pay token names, or null when it is forged, malformed or expired */
export function readPayToken(token: string, key: Buffer, now = Date.now()): PayPayload | null {
  const value = open(token, key)
  if (typeof value !== 'object' || value === null) return null
  const payload = value as Partial<PayPayload>
  const valid =
    typeof payload.paymentSessionId === 'string' &&
    payload.paymentSessionId.length > 0 &&
    (payload.environment === 'sandbox' || payload.environment === 'production') &&
    typeof payload.orderNumber === 'number' &&
    typeof payload.amountCents === 'number' &&
    typeof payload.currency === 'string' &&
    typeof payload.returnUrl === 'string' &&
    /^https?:\/\//.test(payload.returnUrl) &&
    typeof payload.expiresAt === 'string'
  if (!valid) return null
  if (!(Date.parse(payload.expiresAt!) > now)) return null
  return payload as PayPayload
}
