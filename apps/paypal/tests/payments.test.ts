// POST /payments/session, the buyer's return, and refunds, against a fake PayPal and a fake ShopNex.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import { HTTPException } from 'hono/http-exception'
import type { PaymentSessionRequest, RefundSessionRequest } from '@shopnex/app'
import { PayPalError } from '../src/client'
import { paymentRoutes, refund, type PaymentDeps } from '../src/payments'
import { readRef } from '../src/identity'
import { readReturn } from '../src/tokens'
import { INSTANCE, SHOP_ID, fakePayPal, fakeShopnex } from './fake'

const APP_URL = 'https://paypal.example.com'
const APP_KEY = 'snxk_test_key'
const RETURN = 'https://shop.example.com/orders/1042'

let pp: ReturnType<typeof fakePayPal>
let sx: ReturnType<typeof fakeShopnex>
let signed: boolean
let deps: PaymentDeps
let routes: ReturnType<typeof paymentRoutes>

const paymentRequest = (over: Partial<PaymentSessionRequest> = {}): PaymentSessionRequest => ({
  kind: 'payment',
  id: 'ps_1',
  instance: INSTANCE,
  shopId: SHOP_ID,
  orderId: 'order_1',
  orderNumber: 1042,
  amount: { cents: 2500, currency: 'USD' },
  customer: { email: 'buyer@example.com', name: 'Ada' },
  returnUrl: RETURN,
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  ...over,
})
const refundRequest = (over: Partial<RefundSessionRequest> = {}): RefundSessionRequest => ({
  kind: 'refund',
  id: 'rf_1',
  instance: INSTANCE,
  shopId: SHOP_ID,
  orderId: 'order_1',
  orderNumber: 1042,
  amount: { cents: 1500, currency: 'USD' },
  payment: { sessionId: 'ps_1', externalId: 'CAP_1' },
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  ...over,
})
const post = (path: string, body: unknown) =>
  routes.request(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

/** Starts a payment and returns the PayPal order and the return URL the buyer would be sent back to */
async function start(over: Partial<PaymentSessionRequest> = {}) {
  const res = await post('/payments/session', paymentRequest(over))
  assert.equal(res.status, 200)
  const order = [...pp.state.orders.values()].at(-1)!
  const body = order.body as {
    payment_source: { paypal: { experience_context: { return_url: string; cancel_url: string } } }
  }
  const ctx = body.payment_source.paypal.experience_context
  return { res, order, returnUrl: ctx.return_url, cancelUrl: ctx.cancel_url }
}
const comeBack = (url: string, order: string, extra = '') =>
  routes.request(`${url.replace(APP_URL, '')}&token=${order}&PayerID=PAYER${extra}`)

beforeEach(() => {
  pp = fakePayPal()
  sx = fakeShopnex()
  sx.sessions.set('ps_1', { status: 'pending' })
  signed = true
  deps = {
    async verify(c) {
      if (!signed) throw new HTTPException(401, { message: 'bad signature' })
      return { request: (await c.req.json()) as never, shop: sx.shop } as never
    },
    forShop: async (instance, shopId) => {
      if (instance !== INSTANCE || shopId !== SHOP_ID) throw new Error('not installed')
      return sx.shop
    },
    clientFor: async () => pp.client,
    appUrl: APP_URL,
    appKey: APP_KEY,
  }
  routes = paymentRoutes(deps)
})

describe('POST /payments/session', () => {
  test("creates a PayPal order for the session's amount and answers its approval page", async () => {
    const { res, order } = await start()
    assert.deepEqual(await res.json(), { redirectUrl: 'https://www.sandbox.paypal.com/checkoutnow?token=ORDER1' })
    const body = order.body as { intent: string; purchase_units: { amount: unknown; description: string }[] }
    assert.equal(body.intent, 'CAPTURE')
    assert.deepEqual(body.purchase_units[0]!.amount, { currency_code: 'USD', value: '25.00' })
    assert.equal(body.purchase_units[0]!.description, 'Order #1042')
  })

  test('tags the order with the shop, session and amount the webhook will check against', async () => {
    const { order } = await start()
    assert.deepEqual(readRef(order.unit.custom_id), {
      shopId: SHOP_ID,
      sessionId: 'ps_1',
      value: '25.00',
      currency: 'USD',
    })
    assert.match(order.unit.invoice_id!, /^SNX-1042-[0-9a-f]{8}$/)
  })

  test('retrying the same ShopNex session asks PayPal for the same order', async () => {
    await post('/payments/session', paymentRequest())
    await post('/payments/session', paymentRequest())
    const creates = pp.state.calls.filter((c) => c.method === 'POST' && c.path === '/v2/checkout/orders')
    assert.equal(creates.length, 2)
    assert.equal(creates[0]!.headers['paypal-request-id'], 'shopnex-payment-ps_1')
    assert.equal(creates[1]!.headers['paypal-request-id'], 'shopnex-payment-ps_1')
    assert.equal(pp.state.orders.size, 1)
  })

  test('sends the buyer back to this app, with a token that names the session and the shop page', async () => {
    const { returnUrl, cancelUrl } = await start()
    assert.ok(returnUrl.startsWith(`${APP_URL}/paypal/return?t=`))
    assert.equal(cancelUrl, `${returnUrl}&cancel=1`)
    const claims = readReturn(APP_KEY, new URL(returnUrl).searchParams.get('t')!)
    assert.deepEqual(claims, { i: INSTANCE, s: SHOP_ID, p: 'ps_1', r: RETURN })
  })

  test('yen are sent as yen, and an amount PayPal cannot take is refused before PayPal is called', async () => {
    await start({ amount: { cents: 1000, currency: 'JPY' } })
    assert.deepEqual(
      (pp.state.orders.get('ORDER1')!.body as never as { purchase_units: { amount: unknown }[] }).purchase_units[0]!
        .amount,
      {
        currency_code: 'JPY',
        value: '1000',
      },
    )
    const before = pp.state.calls.length
    const res = await post(
      '/payments/session',
      paymentRequest({ id: 'ps_2', amount: { cents: 9950, currency: 'TWD' } }),
    )
    assert.equal(res.status, 502)
    assert.equal(pp.state.calls.length, before)
  })

  test('answers 502 with the reason when PayPal refuses', async () => {
    pp.state.authRejected = true
    const res = await post('/payments/session', paymentRequest())
    assert.equal(res.status, 502)
    assert.match(((await res.json()) as { error: string }).error, /Client Authentication failed/)
  })

  test('refuses a request ShopNex did not sign', async () => {
    signed = false
    const res = await post('/payments/session', paymentRequest())
    assert.equal(res.status, 401)
    assert.equal(pp.state.calls.length, 0)
  })
})

describe('the buyer returns from PayPal', () => {
  test('an approved payment is captured, the session resolved with the capture, and the buyer sent on', async () => {
    const { order, returnUrl } = await start()
    pp.approve(order.id)
    const res = await comeBack(returnUrl, order.id)
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), RETURN)
    assert.deepEqual(sx.sessions.get('ps_1'), { status: 'resolved', externalId: order.captures[0]!.id })
  })

  test('coming back twice (reload) captures once', async () => {
    const { order, returnUrl } = await start()
    pp.approve(order.id)
    await comeBack(returnUrl, order.id)
    await comeBack(returnUrl, order.id)
    assert.equal(pp.state.calls.filter((c) => c.path.endsWith('/capture')).length, 1)
    assert.equal(sx.sessions.get('ps_1')!.status, 'resolved')
  })

  test('the buyer who gave up is sent back without anything being captured', async () => {
    const { order, cancelUrl } = await start()
    const res = await comeBack(cancelUrl, order.id)
    assert.equal(res.headers.get('location'), RETURN)
    assert.equal(
      pp.state.calls.some((c) => c.path.endsWith('/capture')),
      false,
    )
    assert.equal(sx.sessions.get('ps_1')!.status, 'pending')
  })

  test('back without approving captures nothing and leaves the session open', async () => {
    const { order, returnUrl } = await start()
    const res = await comeBack(returnUrl, order.id)
    assert.equal(res.status, 302)
    assert.equal(
      pp.state.calls.some((c) => c.path.endsWith('/capture')),
      false,
    )
    assert.equal(sx.sessions.get('ps_1')!.status, 'pending')
  })

  test('an order PayPal voided or let expire is not captured: the buyer is sent on and the session stays open', async () => {
    const { order, returnUrl } = await start()
    pp.state.orders.get(order.id)!.status = 'VOIDED'
    const res = await comeBack(returnUrl, order.id)
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), RETURN)
    assert.equal(
      pp.state.calls.some((c) => c.path.endsWith('/capture')),
      false,
    )
    assert.deepEqual(sx.calls, [])
    assert.equal(sx.sessions.get('ps_1')!.status, 'pending')
  })

  test('a link that was altered, or not made by this app, is refused', async () => {
    const { order, returnUrl } = await start()
    const [base, t] = returnUrl.split('?t=')
    const before = pp.state.calls.length
    const altered = `${t![0] === 'A' ? 'B' : 'A'}${t!.slice(1)}`
    assert.equal((await routes.request(`${base!.replace(APP_URL, '')}?t=${altered}&token=${order.id}`)).status, 400)
    assert.equal((await routes.request(`/paypal/return?token=${order.id}`)).status, 400)
    assert.equal(pp.state.calls.length, before)
  })

  test("someone else's order id in the link is not captured for this session", async () => {
    const mine = await start()
    const other = await start({ id: 'ps_2', orderId: 'order_2', orderNumber: 1043 })
    sx.sessions.set('ps_2', { status: 'pending' })
    pp.approve(other.order.id)
    // The buyer of ps_1 swaps PayPal's token for another buyer's order
    await comeBack(mine.returnUrl, other.order.id)
    assert.equal(
      pp.state.calls.some((c) => c.path.endsWith('/capture')),
      false,
    )
    assert.equal(sx.sessions.get('ps_2')!.status, 'pending')
  })

  test('a declined funding source records why and keeps the session open for another try', async () => {
    const { order, returnUrl } = await start()
    pp.approve(order.id)
    pp.state.captureResult = 'INSTRUMENT_DECLINED'
    const res = await comeBack(returnUrl, order.id)
    assert.equal(res.status, 302)
    assert.equal(sx.sessions.get('ps_1')!.status, 'pending')
    assert.match(sx.sessions.get('ps_1')!.lastAttemptError!, /INSTRUMENT_DECLINED/)
  })

  test('a payment held for review is not marked paid: the webhook says when it is', async () => {
    const { order, returnUrl } = await start()
    pp.approve(order.id)
    pp.state.captureResult = 'PENDING'
    await comeBack(returnUrl, order.id)
    assert.equal(sx.sessions.get('ps_1')!.status, 'pending')
    assert.deepEqual(sx.calls, [])
  })

  test('PayPal reporting another amount than the session asked for is not marked paid', async () => {
    const { order, returnUrl } = await start()
    pp.approve(order.id)
    pp.state.captureAmount = { currency_code: 'USD', value: '1.00' }
    const res = await comeBack(returnUrl, order.id)
    assert.equal(res.status, 302)
    assert.equal(sx.sessions.get('ps_1')!.status, 'pending')
    assert.deepEqual(sx.calls, [])
  })

  test('another currency for the same number is refused too', async () => {
    const { order, returnUrl } = await start()
    pp.approve(order.id)
    pp.state.captureAmount = { currency_code: 'EUR', value: '25.00' }
    await comeBack(returnUrl, order.id)
    assert.equal(sx.sessions.get('ps_1')!.status, 'pending')
  })

  test('ShopNex being down does not strand the buyer: still sent on, and the webhook settles it later', async () => {
    const { order, returnUrl } = await start()
    pp.approve(order.id)
    sx.flags.down = true
    const res = await comeBack(returnUrl, order.id)
    assert.equal(res.status, 302)
    assert.equal(res.headers.get('location'), RETURN)
  })
})

describe('refund', () => {
  const run = (over: Partial<RefundSessionRequest> = {}) => refund(deps, sx.shop, refundRequest(over))
  beforeEach(() => sx.sessions.set('rf_1', { status: 'pending' }))

  test('answers 202 at once and refunds in the background', async () => {
    const res = await post('/payments/refund', refundRequest())
    assert.equal(res.status, 202)
    for (let i = 0; i < 50 && sx.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    assert.deepEqual(sx.calls, ['resolve:rf_1'])
  })

  test('refunds the capture for the amount asked, tagged with the refund session', async () => {
    await run()
    const call = pp.state.calls.find((c) => c.path === '/v2/payments/captures/CAP_1/refund')!
    const body = call.body as { amount: unknown; custom_id: string }
    assert.deepEqual(body.amount, { currency_code: 'USD', value: '15.00' })
    assert.deepEqual(readRef(body.custom_id), { shopId: SHOP_ID, sessionId: 'rf_1' })
    assert.equal(sx.sessions.get('rf_1')!.status, 'resolved')
    assert.equal(sx.sessions.get('rf_1')!.externalId, 'REF1')
  })

  test('refunds the whole payment when the amount is all of it', async () => {
    await run({ amount: { cents: 2500, currency: 'USD' } })
    const body = pp.state.calls.find((c) => c.path.endsWith('/refund'))!.body as { amount: unknown }
    assert.deepEqual(body.amount, { currency_code: 'USD', value: '25.00' })
    assert.equal(sx.sessions.get('rf_1')!.status, 'resolved')
  })

  test('retrying the same refund asks PayPal for the same refund', async () => {
    await run()
    await run()
    const refunds = pp.state.calls.filter((c) => c.path.endsWith('/refund'))
    assert.equal(refunds[0]!.headers['paypal-request-id'], 'shopnex-refund-rf_1')
    assert.equal(refunds[1]!.headers['paypal-request-id'], 'shopnex-refund-rf_1')
    assert.equal(pp.state.refunds.size, 1)
  })

  for (const status of ['FAILED', 'CANCELLED']) {
    test(`rejects the refund when PayPal reports it ${status.toLowerCase()}`, async () => {
      pp.state.refundStatus = status
      await run()
      assert.equal(sx.sessions.get('rf_1')!.status, 'rejected')
      assert.match(sx.sessions.get('rf_1')!.reason!, new RegExp(status.toLowerCase()))
    })
  }

  test('leaves the refund open while PayPal says it is pending: the webhook settles it', async () => {
    pp.state.refundStatus = 'PENDING'
    await run()
    assert.deepEqual(sx.calls, [])
    assert.equal(sx.sessions.get('rf_1')!.status, 'pending')
  })

  test('rejects a refund of a payment that has no PayPal capture', async () => {
    await run({ payment: { sessionId: 'ps_1', externalId: null } as never })
    assert.equal(pp.state.calls.length, 0)
    assert.equal(sx.sessions.get('rf_1')!.reason, 'No PayPal payment to refund')
  })

  test("rejects the refund with PayPal's reason when PayPal refuses (more than was paid, too old…)", async () => {
    pp.state.refundError = {
      status: 422,
      name: 'UNPROCESSABLE_ENTITY',
      issue: 'REFUND_AMOUNT_EXCEEDED',
      description: 'The refund amount must be less than or equal to the capture amount that has not yet been refunded.',
    }
    await run()
    assert.equal(sx.sessions.get('rf_1')!.status, 'rejected')
    assert.match(sx.sessions.get('rf_1')!.reason!, /less than or equal to the capture amount/)
  })

  test('does not throw when ShopNex cannot be told either', async () => {
    pp.state.refundError = { status: 500, name: 'INTERNAL_SERVER_ERROR', issue: 'X', description: 'boom' }
    sx.flags.down = true
    await assert.doesNotReject(run())
  })
})

test('PayPalError carries the status and the issue', () => {
  const e = new PayPalError(422, 'UNPROCESSABLE_ENTITY', 'no', 'DUPLICATE_INVOICE_ID')
  assert.equal(e.status, 422)
  assert.equal(e.issue, 'DUPLICATE_INVOICE_ID')
})
