// PayPal → ShopNex: what a captured payment or a refund means for a payment session. Shared by the page the buyer
// returns to and by the webhook, so both reach the same answer however they race.
import { ShopnexError, type ShopContext } from '@shopnex/app'
import { PayPalError, type Capture, type PayPalClient, type Refund } from './client'
import { readRef, type Ref } from './identity'
import { log } from './log'

export type Outcome =
  /** Marked paid */
  | 'paid'
  /** PayPal has it but is not done (pending review, buyer has not approved yet): a webhook will say more */
  | 'waiting'
  | 'declined'
  /** Not one of this shop's payments */
  | 'foreign'
  /** PayPal reports another amount than the session asked for: NOT marked paid */
  | 'mismatch'

const same = (a: string | undefined, b: string) => a !== undefined && Number(a) === Number(b)

/** The money PayPal reports must be exactly what the session asked for before an order is marked paid */
export function amountProblem(ref: Ref, capture: Capture): string | null {
  if (ref.value === undefined || ref.currency === undefined) return null
  const { value, currency_code: currency } = capture.amount ?? {}
  if (same(value, ref.value) && currency?.toUpperCase() === ref.currency) return null
  return `expected ${ref.value} ${ref.currency}, PayPal reports ${value ?? 'no amount'} ${currency ?? 'no currency'}`
}

/** A capture's own status: only COMPLETED is money. Returns what happened to the session. */
export async function settleCapture(shop: ShopContext, ref: Ref, capture: Capture): Promise<Outcome> {
  if (capture.status === 'COMPLETED') {
    const problem = amountProblem(ref, capture)
    if (problem) {
      log.error(
        `AMOUNT MISMATCH on session ${ref.sessionId} (capture ${capture.id}): ${problem}. Order NOT marked paid: check it in PayPal, refund or fix by hand`,
      )
      return 'mismatch'
    }
    await shop.payments.resolve(ref.sessionId, capture.id)
    return 'paid'
  }
  if (capture.status === 'DECLINED' || capture.status === 'FAILED') {
    await shop.payments.reject(ref.sessionId, `PayPal ${capture.status.toLowerCase()} the payment`)
    return 'declined'
  }
  // PENDING (under review, eCheck…): PAYMENT.CAPTURE.COMPLETED or DENIED follows
  return 'waiting'
}

/**
 * Captures an order the buyer approved (called from the page they return to, and from the approval webhook) and
 * settles the session by what PayPal says. Capturing twice is harmless: PayPal answers the same capture.
 * `session` narrows it to the one the caller expects.
 */
export async function captureApproved(
  shop: ShopContext,
  client: PayPalClient,
  orderId: string,
  session?: string,
): Promise<Outcome> {
  const order = await client.getOrder(orderId)
  const unit = order.purchase_units?.[0]
  const ref = readRef(unit?.custom_id)
  if (!ref?.value || ref.shopId !== shop.shopId || (session && ref.sessionId !== session)) return 'foreign'

  let capture = unit?.payments?.captures?.[0]
  if (!capture) {
    // Created but not approved (the buyer came back without paying): nothing to capture yet
    if (order.status !== 'APPROVED') return 'waiting'
    try {
      const done = await client.captureOrder(order.id, `shopnex-capture-${order.id}`)
      capture = done.purchase_units?.[0]?.payments?.captures?.[0]
    } catch (error) {
      if (error instanceof PayPalError && error.status === 422) {
        // The buyer's funding source was refused: the order is open for another try on the same page
        if (error.issue === 'INSTRUMENT_DECLINED' || error.issue === 'PAYER_ACTION_REQUIRED') {
          await shop.payments.attemptFailed(ref.sessionId, error.message).catch(() => {})
          return 'declined'
        }
        // Another ShopNex attempt for this order was paid first: PayPal allows one payment per invoice
        if (error.issue === 'DUPLICATE_INVOICE_ID') {
          log.error(
            `DUPLICATE payment for session ${ref.sessionId}: PayPal refused a second payment for the same order`,
          )
          return 'declined'
        }
      }
      throw error
    }
  }
  return capture ? settleCapture(shop, ref, capture) : 'waiting'
}

/** A refund PayPal reports: COMPLETED resolves, FAILED / CANCELLED reject, PENDING is still moving */
export async function settleRefund(shop: ShopContext, sessionId: string, refund: Refund) {
  if (refund.status === 'COMPLETED') {
    await shop.payments.resolve(sessionId, refund.id)
  } else if (refund.status === 'FAILED' || refund.status === 'CANCELLED') {
    const why = refund.status_details?.reason ? `: ${refund.status_details.reason}` : ''
    await shop.payments.reject(sessionId, `PayPal refund ${refund.status.toLowerCase()}${why}`)
  }
}

export const isStatus = (error: unknown, ...statuses: number[]) =>
  error instanceof ShopnexError && statuses.includes(error.status)
