// ShopNex → app: payment and refund sessions (signed with the instance's key), and the page the buyer returns to from
// PayPal. Kept apart from server.tsx (which starts the server on import) so it can be tested with a fake PayPal and a
// fake ShopNex.
import { Hono, type Context } from 'hono'
import type { PaymentSessionRequest, RefundSessionRequest, ShopContext } from '@shopnex/app'
import { toPayPalValue } from './amount'
import type { PayPalClient } from './client'
import { invoiceId, paymentRef, refundRef } from './identity'
import { log } from './log'
import { captureApproved, settleRefund } from './settle'
import { readReturn, signReturn } from './tokens'

export type PaymentDeps = {
  /** Checks the signature of ShopNex's request and finds its shop (shopnex.verifyPaymentsRequest) */
  verify<K extends 'payment' | 'refund'>(
    c: Context,
    kind: K,
  ): Promise<{ request: K extends 'payment' ? PaymentSessionRequest : RefundSessionRequest; shop: ShopContext }>
  /** The shop installed on this instance, for the buyer's return */
  forShop(instance: string, shopId: string): Promise<ShopContext>
  /** The PayPal client of the shop's saved keys */
  clientFor(shop: ShopContext): Promise<PayPalClient>
  /** The app's public origin, and the key return tokens are signed with */
  appUrl: string
  appKey: string
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function paymentRoutes(deps: PaymentDeps) {
  const routes = new Hono()

  routes.post('/payments/session', async (c) => {
    const { request, shop } = await deps.verify(c, 'payment')
    try {
      const { cents, currency } = request.amount
      const value = toPayPalValue(cents, currency)
      const token = signReturn(deps.appKey, {
        i: shop.instance,
        s: shop.shopId,
        p: request.id,
        r: request.returnUrl,
      })
      const back = `${deps.appUrl}/paypal/return?t=${token}`
      const client = await deps.clientFor(shop)
      const order = await client.createOrder(
        {
          intent: 'CAPTURE',
          purchase_units: [
            {
              reference_id: request.id,
              // Comes back on the order, the capture and every webhook: the shop, the session and the amount to collect
              custom_id: paymentRef(shop.shopId, request.id, cents, currency),
              // PayPal takes one payment per invoice id: a buyer paying an older attempt as well is refused
              invoice_id: await invoiceId(shop.shopId, request.orderId, request.orderNumber),
              description: `Order #${request.orderNumber}`,
              amount: { currency_code: currency.toUpperCase(), value },
            },
          ],
          payment_source: {
            paypal: {
              email_address: request.customer.email,
              experience_context: {
                return_url: back,
                cancel_url: `${back}&cancel=1`,
                user_action: 'PAY_NOW',
                shipping_preference: 'NO_SHIPPING',
              },
            },
          },
        },
        // ShopNex retrying the same session gets the same PayPal order
        `shopnex-payment-${request.id}`,
      )
      const approve =
        order.links?.find((l) => l.rel === 'payer-action') ?? order.links?.find((l) => l.rel === 'approve')
      if (!approve) throw new Error('PayPal did not return a page to pay on')
      return c.json({ redirectUrl: approve.href })
    } catch (error) {
      log.error({ err: error, sessionId: request.id }, 'payment session failed')
      return c.json({ error: message(error) }, 502)
    }
  })

  // The buyer approved (or gave up) at PayPal and is sent here: capture the payment, then on to the shop
  routes.get('/paypal/return', async (c) => {
    const claims = readReturn(deps.appKey, c.req.query('t') ?? '')
    if (!claims) return c.text('This link is not valid', 400)
    const orderId = c.req.query('token')
    if (orderId && !c.req.query('cancel')) {
      try {
        const shop = await deps.forShop(claims.i, claims.s)
        const outcome = await captureApproved(shop, await deps.clientFor(shop), orderId, claims.p)
        log.info({ sessionId: claims.p, outcome }, 'buyer returned from PayPal')
      } catch (error) {
        // The webhook is the second chance; the buyer sees the order page either way
        log.error({ err: error, sessionId: claims.p }, 'capture on return failed')
      }
    }
    return c.redirect(claims.r)
  })

  // Answers right away; the refund is made and reported to ShopNex in the background
  routes.post('/payments/refund', async (c) => {
    const { request, shop } = await deps.verify(c, 'refund')
    void refund(deps, shop, request)
    return c.body(null, 202)
  })

  return routes
}

export async function refund(deps: Pick<PaymentDeps, 'clientFor'>, shop: ShopContext, request: RefundSessionRequest) {
  try {
    if (!request.payment.externalId) throw new Error('No PayPal payment to refund')
    const { cents, currency } = request.amount
    const result = await (
      await deps.clientFor(shop)
    ).refundCapture(
      request.payment.externalId,
      {
        amount: { currency_code: currency.toUpperCase(), value: toPayPalValue(cents, currency) },
        custom_id: refundRef(shop.shopId, request.id),
        note_to_payer: `Refund for order #${request.orderNumber}`,
      },
      `shopnex-refund-${request.id}`,
    )
    // PENDING stays open: PayPal tells us when it settles or fails, so an order is never "Refunded" on a promise
    await settleRefund(shop, request.id, result)
    if (result.status === 'PENDING')
      log.info({ refundId: request.id, paypalRefund: result.id }, 'refund not settled yet')
  } catch (error) {
    log.error({ err: error, refundId: request.id }, 'refund failed')
    await shop.payments
      .reject(request.id, message(error))
      .catch((e) => log.error({ err: e, refundId: request.id }, 'reject refund failed'))
  }
}
