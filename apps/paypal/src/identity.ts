// What ties a PayPal order or refund back to a ShopNex session. PayPal keeps the `custom_id` we send on the order
// and on the capture it produces, and sends it back in every webhook, so it carries the shop, the session and, for a
// payment, the exact amount the session must collect (the check before an order is marked paid).
import { toPayPalValue } from './amount'

const SEP = '|'

export type Ref = { shopId: string; sessionId: string; value?: string; currency?: string }

export function paymentRef(shopId: string, sessionId: string, minor: number, currency: string) {
  return ['snx', shopId, sessionId, toPayPalValue(minor, currency), currency.toUpperCase()].join(SEP)
}

export const refundRef = (shopId: string, sessionId: string) => ['snx', shopId, sessionId].join(SEP)

/** The reference, or null for something that is not ours (the same PayPal account may serve other systems) */
export function readRef(customId: string | undefined): Ref | null {
  const [tag, shopId, sessionId, value, currency, ...rest] = (customId ?? '').split(SEP)
  if (tag !== 'snx' || !shopId || !sessionId || rest.length) return null
  if (value === undefined) return { shopId, sessionId }
  return currency ? { shopId, sessionId, value, currency } : null
}

/** A short, readable invoice id, unique per order on a PayPal account (PayPal refuses a second payment for it) */
export async function invoiceId(shopId: string, orderId: string, orderNumber: number) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${shopId}${SEP}${orderId}`))
  const hex = [...new Uint8Array(digest).slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `SNX-${orderNumber}-${hex}`
}
