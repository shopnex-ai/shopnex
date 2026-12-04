// Creating the Cashfree order for a ShopNex session, proving a reused one is ours, and stopping an older attempt.
//
// Cashfree has no expiry webhook and no way to list open orders by tag, so a replaced attempt is stopped by
// terminating it. That, plus `order_expiry_time`, is what keeps a buyer with two tabs from paying twice.
import type { PaymentSessionRequest, ShopContext } from '@shopnex/app'
import { decimalFor, toMinor } from './amount'
import { CashfreeError, type CashfreeClient, type OrderEntity } from './client'
import { cashfreeOrderId, idempotencyKey } from './identity'
import { log } from './log'
import { ordersFor } from './state'

/** The tags that make a Cashfree order findable and provable: what the webhook needs to know it is ours */
export type OrderTags = {
  snx_session: string
  snx_order: string
  snx_instance: string
  snx_shop: string
  snx_amount: string
  snx_currency: string
}

/** The ShopNex session as Cashfree takes it: the amount, the customer and what the webhook needs to recognise it */
export type CreateOrderInput = {
  session: PaymentSessionRequest
  shop: ShopContext
  /** Where the buyer goes after paying: ShopNex's own confirmation page */
  returnUrl: string
  /** Where Cashfree reports: this app, with the shop in the query */
  notifyUrl: string
}

/** The API's own floor for an order's life; ShopNex hands a session back while it still has more than 10 minutes */
const MIN_EXPIRY_MS = 15 * 60_000

/**
 * `expiresAt` as Cashfree wants it: whole seconds with an explicit offset. ShopNex sends `…:56.789Z`; Cashfree's
 * own examples are second-precision, and nothing says it accepts milliseconds.
 */
export function expiryFor(expiresAt: string, now = Date.now()): string {
  const wanted = new Date(expiresAt).getTime()
  const at = new Date(Math.max(Number.isFinite(wanted) ? wanted : 0, now + MIN_EXPIRY_MS))
  return `${at.toISOString().slice(0, 19)}Z`
}

/** The amount in minor units Cashfree will actually hold, from the order it reports */
export function collectedAmount(order: Pick<OrderEntity, 'order_amount'>, currency: string): number {
  return toMinor(order.order_amount, currency)
}

/** The tags that make a Cashfree order findable and provable */
const tagsFor = (input: CreateOrderInput): OrderTags => ({
  snx_session: input.session.id,
  snx_order: input.session.orderId,
  snx_instance: input.shop.instance,
  snx_shop: input.shop.shopId,
  snx_amount: String(input.session.amount.cents),
  snx_currency: input.session.amount.currency.toUpperCase(),
})

/**
 * Whether an order Cashfree already has really is this session's: the tag, the amount and the currency must all
 * agree. A 409 is our own earlier success, but it can also be another system using the same id, and handing that
 * order to this buyer would charge them for someone else's cart.
 */
export function orderBelongsToSession(order: OrderEntity, session: PaymentSessionRequest): true | string {
  if (order.order_tags?.snx_session !== session.id) return 'the Cashfree order id belongs to another order'
  let got: number
  try {
    got = toMinor(order.order_amount, session.amount.currency)
  } catch {
    return 'the Cashfree order reports an amount this currency cannot express'
  }
  if (got !== session.amount.cents) {
    return `the Cashfree order is for ${got} minor units and ShopNex asked for ${session.amount.cents}`
  }
  if (order.order_currency?.toUpperCase() !== session.amount.currency.toUpperCase()) {
    return `the Cashfree order is in ${order.order_currency} and ShopNex asked for ${session.amount.currency}`
  }
  return true
}

/**
 * The Cashfree order of a session, created once. A retry of the same session (a double click, a refresh, ShopNex's
 * own retry) gets the same order back, so money can only be taken once for one session.
 */
export async function createOrderFor(client: CashfreeClient, input: CreateOrderInput): Promise<OrderEntity> {
  const { session } = input
  const orderId = cashfreeOrderId(session.id)
  const amount = decimalFor(session.amount.cents, session.amount.currency)

  const body: Record<string, unknown> = {
    order_id: orderId,
    order_amount: amount,
    order_currency: session.amount.currency.toUpperCase(),
    customer_details: {
      customer_id: customerIdFor(session),
      // Cashfree requires a phone, so this is never omitted: see phoneFor for what a real one looks like
      customer_phone: phoneFor(session.customer.phone),
      ...(session.customer.email ? { customer_email: session.customer.email.slice(0, 100) } : {}),
      ...(session.customer.name ? { customer_name: session.customer.name.slice(0, 100) } : {}),
    },
    order_note: `Order #${session.orderNumber}`,
    order_tags: tagsFor(input),
    order_meta: { return_url: input.returnUrl, notify_url: input.notifyUrl },
  }

  try {
    body.order_expiry_time = expiryFor(session.expiresAt)
    return await client.createOrder(body, idempotencyKey('order', session.id))
  } catch (error) {
    if (!(error instanceof CashfreeError)) throw error
    if (error.status === 409) return reuse(client, session, orderId)
    // An expiry Cashfree will not take is not worth failing a payment over: without it the order lives as long as
    // Cashfree's account default, and terminating the replaced one is still in place.
    if (error.code === 'order_expiry_time_invalid' || error.code === 'order_expiry_time_invalid_request_failed') {
      log.warn({ orderId }, 'Cashfree refused the expiry; creating the order without one')
      delete body.order_expiry_time
      try {
        return await client.createOrder(body, idempotencyKey('order', session.id))
      } catch (again) {
        if (again instanceof CashfreeError && again.status === 409) return reuse(client, session, orderId)
        throw again
      }
    }
    throw error
  }
}

/** The order Cashfree already had, once it proves it is this session's */
async function reuse(client: CashfreeClient, session: PaymentSessionRequest, orderId: string): Promise<OrderEntity> {
  log.info({ orderId, sessionId: session.id }, 'Cashfree already has this session’s order; reusing it')
  const existing = await client.fetchOrder(orderId)
  const belongs = orderBelongsToSession(existing, session)
  if (belongs !== true) {
    throw new CashfreeError(409, 'order_id_conflict', 'invalid_request_error', belongs)
  }
  return existing
}

/**
 * A stable identity for Cashfree's dashboard: the buyer's email when there is one, so a repeat buyer groups
 * together, and the session otherwise, so two orders never collapse into one customer.
 */
function customerIdFor(session: PaymentSessionRequest): string {
  const email = session.customer.email?.trim().toLowerCase()
  if (email) {
    // A short, stable, ASCII-only digest: Cashfree allows 3-50 alphanumeric characters
    let hash = 0
    for (let i = 0; i < email.length; i++) hash = (Math.imul(31, hash) + email.charCodeAt(i)) | 0
    return `buyer${(hash >>> 0).toString(36)}`
  }
  return `snx${session.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 32)}`
}

/**
 * The phone to send. Cashfree **requires** `customer_phone` — an order without one is rejected outright
 * (`customer_details.customer_phone_missing`), so there is no "leave it out" path. A real number is passed as given:
 * ten digits, or an international one written with a leading `+`, which Cashfree accepts. Anything else becomes a
 * declared placeholder rather than a sliced number: taking the last ten digits of a US or UK number invents an
 * unrelated Indian phone number and sends it as the buyer's contact.
 *
 * `PLACEHOLDER_PHONE` is deliberately a number Cashfree accepts as valid and that no real buyer has.
 */
export const PLACEHOLDER_PHONE = '9999999999'

export function phoneFor(phone: string | null | undefined): string {
  const text = phone?.trim()
  if (!text) return PLACEHOLDER_PHONE
  if (text.startsWith('+')) {
    const international = text.replace(/[\s-]/g, '')
    if (/^\+\d{8,15}$/.test(international)) return international
    return PLACEHOLDER_PHONE
  }
  const digits = text.replace(/\D/g, '')
  // A bare ten-digit number is an Indian one as far as Cashfree is concerned
  return digits.length === 10 ? digits : PLACEHOLDER_PHONE
}

/**
 * Stop every Cashfree order of this ShopNex order that is older than the one just created.
 *
 * Never throws: starting the new payment matters more than cleaning up the old one, and a term that fails leaves
 * the order open until it expires. Only orders older than `current` are touched, because ShopNex commits an
 * attempt before calling the app, so a newer attempt's request can already be in flight.
 */
export async function terminateReplaced(
  client: CashfreeClient,
  shop: ShopContext,
  shopnexOrderId: string,
  current: string,
): Promise<void> {
  try {
    const orders = await ordersFor(shop, shopnexOrderId)
    for (const order of orders) {
      if (order.orderId === current) continue
      if (order.createdAt >= new Date().toISOString()) continue
      try {
        await client.terminateOrder(order.orderId)
      } catch (error) {
        // Already terminated, already gone: both mean the attempt cannot be paid
        if (error instanceof CashfreeError && (error.status === 404 || error.status === 409)) continue
        log.warn({ err: error, orderId: order.orderId }, 'could not terminate a replaced Cashfree order')
      }
    }
  } catch (error) {
    log.error({ err: error, shopnexOrderId }, 'could not look up the orders to terminate')
  }
}
