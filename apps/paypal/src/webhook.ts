// PayPal → app: signed events that settle payment and refund sessions. Kept apart from server.tsx so it can be tested
// with a fake PayPal and a fake ShopNex.
//
// The URL names the shop (?instance=…&shop=…); the webhook id that shop saved, checked by PayPal itself, proves
// the delivery is PayPal's.
import { Hono } from 'hono'
import { ShopnexError, type ShopContext } from '@shopnex/app'
import { PayPalError, type Capture, type Order, type PayPalClient, type Refund } from './client'
import { readRef } from './identity'
import { log } from './log'
import { captureApproved, settleCapture, settleRefund } from './settle'

export type WebhookDeps = {
  forShop(instance: string, shopId: string): Promise<ShopContext>
  /** The webhook id and client of the shop's saved keys, or null when PayPal is not set up for it */
  connection(shop: ShopContext): Promise<{ webhookId: string; client: PayPalClient } | null>
}

/** The events the app needs PayPal to send */
export const WEBHOOK_EVENTS = [
  // The buyer approved but never came back to the shop: capture it from here
  'CHECKOUT.ORDER.APPROVED',
  'PAYMENT.CAPTURE.COMPLETED',
  'PAYMENT.CAPTURE.DENIED',
  'PAYMENT.CAPTURE.DECLINED',
  // A refund that was pending ends as refunded (PAYMENT.CAPTURE.REFUNDED) or failed
  'PAYMENT.CAPTURE.REFUNDED',
  'PAYMENT.REFUND.FAILED',
] as const

type Event = { id?: string; event_type?: string; resource?: Record<string, unknown> }

/**
 * The reference of a capture event. PayPal's webhook payloads are not always complete: one without our `custom_id`
 * still names its order (`supplementary_data.related_ids.order_id`), and the order has the `custom_id` we gave it. So
 * look there before deciding an event is not ours, instead of dropping a payment. An order PayPal does not know is
 * not ours; PayPal being unreachable throws, so the delivery is sent again.
 */
async function captureRef(client: PayPalClient, capture: Capture) {
  const direct = readRef(capture.custom_id)
  if (direct) return direct
  const orderId = (capture as { supplementary_data?: { related_ids?: { order_id?: string } } }).supplementary_data
    ?.related_ids?.order_id
  if (!orderId) return null
  try {
    return readRef((await client.getOrder(orderId)).purchase_units?.[0]?.custom_id)
  } catch (error) {
    if (error instanceof PayPalError && error.status === 404) return null
    throw error
  }
}

export function webhookRoutes({ forShop, connection }: WebhookDeps) {
  const app = new Hono()
  app.post('/paypal/webhook', async (c) => {
    const { instance, shop: shopId } = c.req.query()
    if (!instance || !shopId) return c.text('Unknown shop', 400)
    let shop: ShopContext
    try {
      shop = await forShop(instance, shopId)
    } catch (error) {
      log.warn({ err: error, instance, shopId }, 'webhook for an unknown shop')
      return c.text('Unknown shop', 400)
    }
    const saved = await connection(shop)
    if (!saved) return c.text('Unknown shop', 400)

    const body = await c.req.text()
    let event: Event
    try {
      event = JSON.parse(body) as Event
    } catch {
      return c.text('Invalid body', 400)
    }
    let genuine: boolean
    try {
      genuine = await saved.client.verifyWebhook(
        saved.webhookId,
        {
          authAlgo: c.req.header('paypal-auth-algo'),
          certUrl: c.req.header('paypal-cert-url'),
          transmissionId: c.req.header('paypal-transmission-id'),
          transmissionSig: c.req.header('paypal-transmission-sig'),
          transmissionTime: c.req.header('paypal-transmission-time'),
        },
        event,
      )
    } catch (error) {
      // PayPal could not be asked: not a verdict on the delivery, so let PayPal send it again
      log.error({ err: error }, 'could not verify a webhook')
      return c.text('Could not verify', 503)
    }
    if (!genuine) return c.text('Invalid signature', 400)

    const resource = (event.resource ?? {}) as Record<string, unknown>
    let paidEvent = false
    let sessionId: string | undefined
    try {
      switch (event.event_type) {
        case 'CHECKOUT.ORDER.APPROVED': {
          const order = resource as unknown as Order
          const ref = readRef(order.purchase_units?.[0]?.custom_id)
          if (!ref || ref.shopId !== shop.shopId) break
          sessionId = ref.sessionId
          paidEvent = true
          const outcome = await captureApproved(shop, saved.client, order.id, ref.sessionId)
          if (outcome === 'mismatch') return c.text('Paid amount does not match the order', 500)
          break
        }
        case 'PAYMENT.CAPTURE.COMPLETED':
        case 'PAYMENT.CAPTURE.DENIED':
        case 'PAYMENT.CAPTURE.DECLINED': {
          const capture = resource as unknown as Capture
          const ref = await captureRef(saved.client, capture)
          if (!ref || ref.shopId !== shop.shopId) break
          sessionId = ref.sessionId
          // The event says what happened even where the capture's own status lags
          const status = event.event_type === 'PAYMENT.CAPTURE.COMPLETED' ? 'COMPLETED' : 'DECLINED'
          paidEvent = status === 'COMPLETED'
          const outcome = await settleCapture(shop, ref, { ...capture, status })
          if (outcome === 'mismatch') return c.text('Paid amount does not match the order', 500)
          break
        }
        case 'PAYMENT.CAPTURE.REFUNDED':
        case 'PAYMENT.REFUND.FAILED': {
          const refund = resource as unknown as Refund
          const ref = readRef(refund.custom_id)
          // A refund made in PayPal's own dashboard carries none of ours: not ours to settle
          if (!ref || ref.shopId !== shop.shopId) break
          sessionId = ref.sessionId
          await settleRefund(shop, ref.sessionId, {
            ...refund,
            status: event.event_type === 'PAYMENT.REFUND.FAILED' ? 'FAILED' : (refund.status ?? 'COMPLETED'),
          })
          break
        }
      }
    } catch (error) {
      // A payment for a session ShopNex doesn't have: the buyer was charged and no order will show it. Fail loudly
      // (PayPal retries and flags the webhook) instead of dropping it.
      if (paidEvent && error instanceof ShopnexError && error.status === 404) {
        log.error(`PAID but no ShopNex session ${sessionId} (${event.event_type}): refund or fix by hand`)
        return c.text('Payment received for an unknown ShopNex session', 500)
      }
      // A failed refund after the session was already resolved as paid back is money the buyer did not get
      if (event.event_type === 'PAYMENT.REFUND.FAILED' && error instanceof ShopnexError && error.status === 409) {
        log.error(
          `REFUND FAILED after session ${sessionId} was recorded as settled: the buyer has not been repaid. Check it in PayPal`,
        )
        return c.text('Refund failed after it was recorded as settled', 500)
      }
      if (error instanceof ShopnexError && (error.status === 409 || error.status === 404)) {
        log.warn('%s for session %s: %s', event.event_type, sessionId, error.message)
        return c.body(null, 204)
      }
      log.error({ err: error }, '%s for session %s failed', event.event_type, sessionId)
      return c.text('ShopNex unavailable', 503)
    }
    return c.body(null, 204)
  })
  return app
}
