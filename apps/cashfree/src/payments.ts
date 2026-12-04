// ShopNex → app: start paying a session, and refund one.
//
// Kept apart from server.tsx (which starts the server on import) so both routes can be tested with a fake client
// and a fake ShopNex. The refund route answers and returns; the work happens in the fan-out in refund.ts.
import { Hono, type Context } from 'hono'
import type { PaymentSessionRequest, RefundSessionRequest, ShopContext } from '@shopnex/app'
import { friendlyError, type CashfreeClient } from './client'
import { log } from './log'
import { createOrderFor, terminateReplaced } from './orders'
import type { PayPayload } from './tokens'
import { rememberOrder } from './state'

export type PaymentDeps = {
  /** Checks ShopNex's signature and finds its shop (shopnex.verifyPaymentsRequest) */
  verify<K extends 'payment' | 'refund'>(
    c: Context,
    kind: K,
  ): Promise<{
    request: K extends 'payment' ? PaymentSessionRequest : RefundSessionRequest
    shop: ShopContext
  }>
  /** The Cashfree client of the shop's saved keys, and the environment those keys belong to */
  clientFor(shop: ShopContext): Promise<{ client: CashfreeClient; environment: PayPayload['environment'] }>
  /** The origin this app serves its own pages on */
  appUrl: string
  /** Signs a pay page's token; injected so tests never read the environment */
  seal(payload: PayPayload): string
  /** Where Cashfree reports a payment: this app, naming the shop */
  notifyUrl(shop: ShopContext): string
  /** The refund fan-out, injected so this route stays about the contract */
  refund(shop: ShopContext, request: RefundSessionRequest): Promise<void>
}

export function paymentRoutes(deps: PaymentDeps) {
  const routes = new Hono()

  routes.post('/payments/session', async (c) => {
    const { request, shop } = await deps.verify(c, 'payment')
    const started = Date.now()
    try {
      const { client, environment } = await deps.clientFor(shop)
      const order = await createOrderFor(client, {
        session: request,
        shop,
        returnUrl: request.returnUrl,
        notifyUrl: deps.notifyUrl(shop),
      })

      // Both already swallow their own failures (see orders.ts and state.ts), which is why they can be fire-and-forget
      void terminateReplaced(client, shop, request.orderId, order.order_id)
      void rememberOrder(shop, request.orderId, {
        orderId: order.order_id,
        sessionId: request.id,
        createdAt: new Date().toISOString(),
      })

      const payload: PayPayload = {
        paymentSessionId: order.payment_session_id,
        environment,
        orderNumber: request.orderNumber,
        amountCents: request.amount.cents,
        currency: request.amount.currency,
        returnUrl: request.returnUrl,
        expiresAt: request.expiresAt,
      }
      log.info({ sessionId: request.id, orderId: order.order_id, ms: Date.now() - started }, 'payment session started')
      return c.json({ redirectUrl: `${deps.appUrl}/pay/${deps.seal(payload)}` })
    } catch (error) {
      // Never a 4xx: ShopNex records that as "Payments app unavailable" and hides the reason from the buyer
      log.error({ err: error, sessionId: request.id }, 'payment session failed')
      return c.json({ error: friendlyError(error) }, 502)
    }
  })

  // Answers right away; the refund is made and reported to ShopNex in the background.
  // The catch is not decoration: an async function called with `void` that rejects is an unhandled rejection, which
  // takes the process down. A refund that throws has already had its 202, so the failure belongs in the log.
  routes.post('/payments/refund', async (c) => {
    const { request, shop } = await deps.verify(c, 'refund')
    void deps
      .refund(shop, request)
      .catch((error: unknown) => log.error({ err: error, refundId: request.id }, 'refund fan-out failed'))
    return c.body(null, 202)
  })

  return routes
}
