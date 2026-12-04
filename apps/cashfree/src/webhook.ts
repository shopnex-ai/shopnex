// Cashfree → app: turn a signed event into resolve / reject / attemptFailed on a ShopNex payment session.
//
// Kept apart from server.tsx so it can be tested with signed fake events and a fake ShopNex.
//
// The shop travels in the URL. It has to: the webhook's signing secret is that shop's own Cashfree client secret, so
// the shop must be known before the signature can be checked. The token is therefore signed with the app's own key,
// so a forged one is refused before any network call is made on its behalf.
import { Hono } from 'hono'
import { ShopnexError, type ShopContext } from '@shopnex/app'
import { readAmountFromBody, verifyWebhook, type CashfreeClient, type PaymentEntity } from './client'
import { toMinor } from './amount'
import { sessionIdFromRefundId } from './identity'
import { log } from './log'
import { refundSessionFor } from './state'

export type WebhookDeps = {
  forShop(instance: string, shopId: string): Promise<ShopContext>
  secretFor(shop: ShopContext): Promise<string | null>
  clientFor(shop: ShopContext): Promise<CashfreeClient>
  /** Reads and verifies the shop token; injected so a test can exercise a forged one */
  readToken(token: string): { instance: string; shopId: string } | null
}

/** The three events this route settles on. Everything else is acknowledged and ignored. */
const PAYMENT_EVENTS = new Set(['PAYMENT_SUCCESS_WEBHOOK', 'PAYMENT_FAILED_WEBHOOK', 'PAYMENT_USER_DROPPED_WEBHOOK'])

type WebhookBody = {
  type?: string
  data?: {
    order?: {
      order_id?: string
      order_amount?: number
      order_currency?: string
      order_status?: string
      order_tags?: Record<string, string> | null
    }
    payment?: {
      cf_payment_id?: string | number
      payment_status?: string
      payment_amount?: number
      payment_currency?: string
      error_details?: { error_code?: string | null; error_reason?: string | null; error_source?: string | null } | null
    }
    refund?: {
      refund_id?: string
      order_id?: string
      cf_refund_id?: string | number
      refund_status?: string
      refund_amount?: number
      refund_currency?: string
    }
  }
}

type OrderPayload = NonNullable<WebhookBody['data']>['order']

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function cashfreeWebhookRoutes(deps: WebhookDeps) {
  const app = new Hono()

  app.post('/cashfree/webhook', async (c) => {
    // 1. The shop token, before anything else: a forged one must not make the app call anyone
    const token = c.req.query('t')
    const named = token ? deps.readToken(token) : null
    if (!named) return c.text('Unknown shop', 400)

    // 2. The shop. An uninstalled or unreachable shop answers 500, not 400: Cashfree stops after three attempts,
    //    and this is exactly the case where a late payment or refund may still arrive.
    let shop: ShopContext
    try {
      shop = await deps.forShop(named.instance, named.shopId)
    } catch (error) {
      log.warn({ err: error, ...named }, 'webhook for a shop that cannot be reached')
      return c.text('Unknown shop', 500)
    }

    // 3. The signature, over the raw body and the timestamp as sent
    const secret = await deps.secretFor(shop)
    if (!secret) return c.text('Unknown shop', 500)
    const body = await c.req.text()
    const ok = verifyWebhook({
      body,
      signature: c.req.header('x-webhook-signature'),
      timestamp: c.req.header('x-webhook-timestamp'),
      secret,
    })
    if (!ok) return c.text('Invalid signature', 401)

    let event: WebhookBody
    try {
      event = JSON.parse(body) as WebhookBody
    } catch {
      // A valid signature over something that is not JSON cannot be acted on, and there is nothing to retry
      log.warn({ ...named }, 'a signed webhook that is not JSON')
      return c.body(null, 204)
    }

    const client = await deps.clientFor(shop)

    if (event.type === 'REFUND_STATUS_WEBHOOK') return handleRefund(shop, event, body)
    if (!event.type || !PAYMENT_EVENTS.has(event.type)) return c.body(null, 204)

    return handlePayment(shop, client, event, body, named)
  })

  return app
}

/**
 * A refund's `refund_id` names the ShopNex refund session, directly for the first slot and through the bounded map
 * for a fan-out. A refund that names neither is not ours to settle.
 */
async function handleRefund(shop: ShopContext, event: WebhookBody, body: string) {
  const refund = event.data?.refund
  const refundId = refund?.refund_id
  const status = refund?.refund_status
  if (!refundId || !status) return new Response(null, { status: 204 })

  const sessionId = sessionIdFromRefundId(refundId) ?? (await refundSessionFor(shop, refundId))
  if (!sessionId) {
    log.info({ refundId, status }, 'a refund that names no session this app knows')
    return new Response(null, { status: 204 })
  }

  try {
    if (status === 'SUCCESS') {
      const externalId = refund.cf_refund_id === undefined ? undefined : String(refund.cf_refund_id)
      await shop.payments.resolve(sessionId, externalId)
      log.info({ refundId, sessionId, externalId }, 'refund settled')
      return new Response(null, { status: 204 })
    }
    if (status === 'CANCELLED' || status === 'REJECTED' || status === 'FAILED') {
      await shop.payments.reject(sessionId, `Cashfree did not complete this refund (${status}).`)
      return new Response(null, { status: 204 })
    }
    // PENDING, PENDING_APPROVAL, ONHOLD: still moving, and ShopNex is told when it stops
    return new Response(null, { status: 204 })
  } catch (error) {
    // A terminal failure for a session already resolved as a success is money the buyer did not get back.
    // Answering 204 there is how the discarded app kept "Refunded" on an order nobody was repaid: fail loudly so
    // Cashfree retries and a human is told.
    if (error instanceof ShopnexError && error.status === 409 && status !== 'SUCCESS') {
      log.error(
        { refundId, status, sessionId, body: body.slice(0, 500) },
        'REFUND FAILED after the session was already resolved: the buyer has not been repaid. Check it at Cashfree.',
      )
      return new Response('Refund failed after it was recorded as settled', { status: 500 })
    }
    if (error instanceof ShopnexError && (error.status === 404 || error.status === 409)) {
      log.warn({ refundId, status, sessionId }, 'a refund outcome that no longer applies')
      return new Response(null, { status: 204 })
    }
    log.error({ err: error, refundId }, 'a refund webhook could not be recorded')
    return new Response('ShopNex unavailable', { status: 503 })
  }
}

async function handlePayment(
  shop: ShopContext,
  client: CashfreeClient,
  event: WebhookBody,
  body: string,
  named: { instance: string; shopId: string },
) {
  const order = event.data?.order
  const payment = event.data?.payment
  const tags = order?.order_tags
  const sessionId = tags?.snx_session
  // Not one of ours: the same Cashfree account may serve another shop, or another system entirely
  if (!sessionId || tags.snx_instance !== named.instance || tags.snx_shop !== named.shopId) {
    return new Response(null, { status: 204 })
  }

  const status = payment?.payment_status
  const paymentId = payment?.cf_payment_id === undefined ? undefined : String(payment.cf_payment_id)
  const reason = failureReason(event.type, payment)

  let paidEvent = false
  try {
    switch (status) {
      case 'SUCCESS': {
        paidEvent = true
        const mismatch = amountMismatch(shop, client, sessionId, order, body)
        const problem = await mismatch
        if (problem) {
          log.error(
            `AMOUNT MISMATCH on session ${sessionId} (payment ${paymentId ?? 'unknown'}, ${event.type}): ${problem}. Order NOT marked paid: check it in Cashfree, refund or fix by hand`,
          )
          return new Response('Paid amount does not match the order', { status: 500 })
        }
        await shop.payments.resolve(sessionId, paymentId)
        log.info({ type: event.type, sessionId, paymentId }, 'payment settled')
        return new Response(null, { status: 204 })
      }
      case 'PENDING':
      case 'NOT_ATTEMPTED':
        // A late capture can still be pending: hold, and wait for the final event
        log.info({ type: event.type, sessionId, status }, 'a payment event that settles nothing yet')
        return new Response(null, { status: 204 })
      case 'FAILED':
      case 'USER_DROPPED': {
        const over = await attemptIsOver(shop, client, order)
        // Logged because a decline and an expiry look identical from the order's side, and this is the only place
        // that knows which one it was. A failure webhook that never arrives leaves no line here at all.
        log.info(
          { type: event.type, sessionId, status, over },
          over ? 'payment attempt is over' : 'payment attempt can be retried',
        )
        if (over) await shop.payments.reject(sessionId, reason)
        else await shop.payments.attemptFailed(sessionId, reason)
        return new Response(null, { status: 204 })
      }
      case 'CANCELLED':
      case 'VOID':
        // A late confirmation Cashfree reversed, or a pre-auth released without capture: this attempt can never pay
        await shop.payments.reject(sessionId, reason)
        return new Response(null, { status: 204 })
      default:
        log.warn({ type: event.type, status }, 'an unrecognised payment status')
        return new Response(null, { status: 204 })
    }
  } catch (error) {
    // The buyer was charged and no order shows it: fail loudly so Cashfree retries and a human sees it
    if (paidEvent && error instanceof ShopnexError && error.status === 404) {
      log.error(
        `PAID but no ShopNex session ${sessionId} (payment ${paymentId ?? 'unknown'}, ${event.type}): refund or fix by hand`,
      )
      return new Response('Payment received for an unknown ShopNex session', { status: 500 })
    }
    // Already settled the other way, or a non-money event for a session that is gone: nothing to retry
    if (error instanceof ShopnexError && (error.status === 409 || error.status === 404)) {
      log.warn({ type: event.type, sessionId, message: error.message }, 'a payment event that no longer applies')
      return new Response(null, { status: 204 })
    }
    log.error({ err: error, sessionId }, 'a payment webhook could not be recorded')
    return new Response('ShopNex unavailable', { status: 503 })
  }
}

/**
 * Whether the attempt is over for good, so the same page cannot be paid again.
 *
 * Cashfree has no expiry webhook, and `order_status` is not documented in the payment webhook payload, so it is read
 * from the order when it is missing. A failed read keeps the session open (`attemptFailed`): ShopNex's own expiry
 * worker closes it, which is the safe direction.
 */
async function attemptIsOver(shop: ShopContext, client: CashfreeClient, order: OrderPayload) {
  if (order?.order_status === 'EXPIRED' || order?.order_status === 'TERMINATED') return true
  if (order?.order_status) return false
  try {
    const fetched = await client.fetchOrder(order?.order_id ?? '')
    return fetched.order_status === 'EXPIRED' || fetched.order_status === 'TERMINATED'
  } catch (error) {
    log.warn({ err: error, orderId: order?.order_id }, 'could not read the order to decide whether the attempt is over')
    return false
  }
}

/**
 * Whether what Cashfree says it collected is what ShopNex asked for.
 *
 * `order_amount` is the order's figure, so an offer (which makes the buyer pay less) still matches. A partial payment
 * also reports the full `order_amount`, so the payments are summed before the sale is trusted — but only when the gap
 * is not explained by an offer. Cashfree reports offers on the payment, and a payment that carries one legitimately
 * took less than the order.
 */
async function amountMismatch(
  shop: ShopContext,
  client: CashfreeClient,
  sessionId: string,
  order: OrderPayload,
  body: string,
): Promise<string | null> {
  const tags = order?.order_tags
  const wantCents = Number(tags?.snx_amount)
  const wantCurrency = tags?.snx_currency
  if (!Number.isFinite(wantCents) || !wantCurrency) {
    return 'the paid event carried no amount to check against'
  }
  const raw = readAmountFromBody(body, 'order_amount') ?? String(order?.order_amount ?? '')
  let gotCents: number
  try {
    gotCents = toMinor(raw, wantCurrency)
  } catch {
    return `Cashfree reports ${raw || 'no amount'} ${wantCurrency}, which this currency cannot express`
  }
  if ((order?.order_currency ?? '').toUpperCase() !== wantCurrency) {
    return `expected ${wantCents} ${wantCurrency}, Cashfree reports ${gotCents} ${order?.order_currency ?? 'no currency'}`
  }
  if (gotCents !== wantCents)
    return `expected ${wantCents} ${wantCurrency}, Cashfree reports ${gotCents} ${wantCurrency}`

  // What the successful payments actually took. A shortfall is only a real shortfall when nothing explains it.
  try {
    const payments = await client.listPayments(order?.order_id ?? '')
    const successful = payments.filter((payment) => payment.payment_status === 'SUCCESS')
    const collected = successful.reduce((sum, payment) => sum + toMinor(payment.payment_amount, wantCurrency), 0)
    if (collected > 0 && collected < wantCents) {
      // An offer funds the difference, so the buyer paying less is the order being paid in full
      if (hasOffer(successful)) {
        log.info(
          { sessionId, collected, wantCents },
          'the buyer paid less than the order because an offer funded the rest',
        )
        return null
      }
      return `Cashfree collected ${collected} ${wantCurrency} of the ${wantCents} asked for: a partial payment cannot be booked as a full sale`
    }
    if (collected > wantCents) {
      log.warn(
        { sessionId, collected, wantCents },
        'Cashfree collected more than the order asked for; the surplus is the merchant’s to refund',
      )
    }
  } catch (error) {
    log.warn({ err: error, sessionId }, 'could not read the payments to check the collected amount')
  }
  return null
}

/** Whether any of these payments carries an offer, which is what lets the buyer pay less than the order */
function hasOffer(payments: PaymentEntity[]): boolean {
  return payments.some((payment) => {
    const withOffer = payment as PaymentEntity & { payment_offers?: unknown }
    if (withOffer.payment_offers == null) return false
    const offers = withOffer.payment_offers
    return Array.isArray(offers) ? offers.length > 0 : Boolean(offers)
  })
}

/** A sentence for the buyer, from the codes and never from the bank's own free text */
function failureReason(eventType: string | undefined, payment: NonNullable<WebhookBody['data']>['payment']): string {
  if (eventType === 'PAYMENT_USER_DROPPED_WEBHOOK' || payment?.payment_status === 'USER_DROPPED') {
    return 'The payment was not completed'
  }
  if (payment?.payment_status === 'CANCELLED') return 'Cashfree reversed this payment'
  if (payment?.payment_status === 'VOID') return 'This payment was not captured'
  const code = payment?.error_details?.error_code
  if (code === 'TRANSACTION_DECLINED') return 'The bank declined the payment'
  if (code === 'INSUFFICIENT_FUNDS') return 'The payment was declined for insufficient funds'
  return 'The payment attempt failed'
}

export { message }
