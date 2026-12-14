// The buyer comes back from PayPal to this app (it has to capture the payment), and the URL must say which shop,
// session and amount that is without letting anyone change them. So the URL carries a token signed with a key
// derived from the app's own private key: a forged one is refused before anything is called.
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'

export type ReturnClaims = {
  /** ShopNex instance and shop */
  i: string
  s: string
  /** The payment session */
  p: string
  /** The page to send the buyer back to */
  r: string
}

const b64 = (input: Buffer | string) => Buffer.from(input).toString('base64url')

const keyFrom = (appKey: string) => Buffer.from(hkdfSync('sha256', appKey, 'shopnex-paypal', 'return-token', 32))

export function signReturn(appKey: string, claims: ReturnClaims) {
  const body = b64(JSON.stringify(claims))
  return `${body}.${b64(createHmac('sha256', keyFrom(appKey)).update(body).digest())}`
}

/** The claims, or null for a token that is not ours, was altered or is malformed */
export function readReturn(appKey: string, token: string): ReturnClaims | null {
  const [body, mac, extra] = token.split('.')
  if (!body || !mac || extra !== undefined) return null
  const want = createHmac('sha256', keyFrom(appKey)).update(body).digest()
  const got = Buffer.from(mac, 'base64url')
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as ReturnClaims
    return typeof claims.i === 'string' &&
      typeof claims.s === 'string' &&
      typeof claims.p === 'string' &&
      typeof claims.r === 'string'
      ? claims
      : null
  } catch {
    return null
  }
}
