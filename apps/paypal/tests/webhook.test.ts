// PayPal webhook handling: PayPal verifies the delivery, then payments and refunds settle ShopNex sessions. Duplicate,
// out-of-order and foreign deliveries must never double-book or lose money.
import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import { paymentRef, refundRef } from '../src/identity'
import { WEBHOOK_EVENTS, webhookRoutes } from '../src/webhook'
import { INSTANCE, SHOP_ID, fakePayPal, fakeShopnex } from './fake'

let pp: ReturnType<typeof fakePayPal>
let sx: ReturnType<typeof fakeShopnex>
let hasConnection: boolean
let routes: ReturnType<typeof webhookRoutes>

const PAID_REF = () => paymentRef(SHOP_ID, 'ps_1', 2500, 'USD')
let seq = 0
const event = (type: string, resource: Record<string, unknown>) => ({ id: `WH-${++seq}`, event_type: type, resource })
const capture = (extra: Record<string, unknown> = {}) => ({
  id: 'CAP_1',
  status: 'COMPLETED',
  amount: { currency_code: 'USD', value: '25.00' },
  custom_id: PAID_REF(),
  ...extra,
})

const deliver = (payload: object, query = `instance=${INSTANCE}&shop=${SHOP_ID}`) =>
  routes.request(`/paypal/webhook?${query}`, {
    method: 'POST',
    body: JSON.stringify(payload),
    headers: {
      'paypal-auth-algo': 'SHA256withRSA',
      'paypal-cert-url': 'https://api.paypal.com/cert.pem',
      'paypal-transmission-id': 'tx_1',
      'paypal-transmission-sig': 'sig',
      'paypal-transmission-time': '2026-12-05T00:00:00Z',
    },
  })
const state = (id = 'ps_1') => sx.sessions.get(id)!

beforeEach(() => {
  pp = fakePayPal()
  sx = fakeShopnex()
  sx.sessions.set('ps_1', { status: 'pending' })
  sx.sessions.set('rf_1', { status: 'pending' })
  hasConnection = true
  routes = webhookRoutes({
    forShop: async (instance, shopId) => {
      if (instance !== INSTANCE || shopId !== SHOP_ID) throw new Error('not installed')
      return sx.shop
    },
    connection: async () => (hasConnection ? { webhookId: 'WH_SAVED', client: pp.client } : null),
  })
})

describe('webhook authenticity', () => {
  test('PayPal is asked to verify the delivery, with its headers and the webhook id the shop saved', async () => {
    await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))
    const call = pp.state.calls.find((c) => c.path === '/v1/notifications/verify-webhook-signature')!
    const body = call.body as Record<string, unknown>
    assert.equal(body.webhook_id, 'WH_SAVED')
    assert.equal(body.transmission_id, 'tx_1')
    assert.equal(body.transmission_sig, 'sig')
    assert.equal(body.cert_url, 'https://api.paypal.com/cert.pem')
    assert.equal((body.webhook_event as { event_type: string }).event_type, 'PAYMENT.CAPTURE.COMPLETED')
  })

  test('a delivery PayPal does not vouch for is refused without touching payments', async () => {
    pp.state.verifyResult = 'FAILURE'
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))).status, 400)
    assert.deepEqual(sx.calls, [])
  })

  test('PayPal being unreachable answers 5xx so PayPal sends it again', async () => {
    pp.state.verifyDown = true
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))).status, 503)
    assert.deepEqual(sx.calls, [])
  })

  test('unknown shops, shops without PayPal set up and a missing shop are refused', async () => {
    assert.equal(
      (await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()), 'instance=https://other.example.com&shop=x'))
        .status,
      400,
    )
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()), '')).status, 400)
    hasConnection = false
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))).status, 400)
  })

  test("events for another shop's or another system's payments are ignored", async () => {
    const other = capture({ custom_id: paymentRef('shop_2', 'ps_1', 2500, 'USD') })
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', other))).status, 204)
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture({ custom_id: 'order-1042' })))).status, 204)
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture({ custom_id: undefined })))).status, 204)
    assert.deepEqual(sx.calls, [])
  })

  test('other event types are acknowledged and ignored', async () => {
    assert.equal((await deliver(event('PAYMENT.CAPTURE.PENDING', capture()))).status, 204)
    assert.equal((await deliver(event('BILLING.SUBSCRIPTION.CREATED', {}))).status, 204)
    assert.deepEqual(sx.calls, [])
  })

  test('the app subscribes to the events that settle payments and refunds', () => {
    for (const e of [
      'CHECKOUT.ORDER.APPROVED',
      'PAYMENT.CAPTURE.COMPLETED',
      'PAYMENT.CAPTURE.DENIED',
      'PAYMENT.CAPTURE.DECLINED',
      'PAYMENT.CAPTURE.REFUNDED',
      'PAYMENT.REFUND.FAILED',
    ]) {
      assert.ok((WEBHOOK_EVENTS as readonly string[]).includes(e), e)
    }
  })
})

describe('a captured payment', () => {
  test('completed resolves the session with the capture id', async () => {
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))).status, 204)
    assert.deepEqual(state(), { status: 'resolved', externalId: 'CAP_1' })
  })

  test('the same event delivered three times settles it once', async () => {
    for (let i = 0; i < 3; i++) assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))).status, 204)
    assert.equal(state().status, 'resolved')
  })

  test('denied or declined rejects the session', async () => {
    assert.equal((await deliver(event('PAYMENT.CAPTURE.DENIED', capture({ status: 'DENIED' })))).status, 204)
    assert.equal(state().status, 'rejected')
  })

  test('a late denial never un-pays a paid session', async () => {
    await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))
    assert.equal((await deliver(event('PAYMENT.CAPTURE.DENIED', capture()))).status, 204)
    assert.equal(state().status, 'resolved')
  })

  test('payment arriving after the session was rejected still marks it paid (the money is real)', async () => {
    await deliver(event('PAYMENT.CAPTURE.DENIED', capture()))
    assert.equal(state().status, 'rejected')
    await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))
    assert.equal(state().status, 'resolved')
  })

  test('a PAID event for a session ShopNex does not have fails loudly so PayPal retries, and succeeds once it is there', async () => {
    sx.sessions.delete('ps_1')
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))).status, 500)
    sx.sessions.set('ps_1', { status: 'pending' })
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))).status, 204)
    assert.equal(state().status, 'resolved')
  })

  test('a denial for a missing session is acknowledged', async () => {
    sx.sessions.delete('ps_1')
    assert.equal((await deliver(event('PAYMENT.CAPTURE.DENIED', capture()))).status, 204)
  })

  test('answers 5xx while ShopNex is down, and the retry settles the order', async () => {
    sx.flags.down = true
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))).status, 503)
    sx.flags.down = false
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))).status, 204)
    assert.equal(state().status, 'resolved')
  })
})

describe('a capture event that does not carry our custom_id', () => {
  /** What PayPal sends when the resource is minimal: the capture and the order it belongs to, nothing of ours */
  const bare = (orderId: string, extra: Record<string, unknown> = {}) =>
    event('PAYMENT.CAPTURE.COMPLETED', {
      id: 'CAP_1',
      status: 'COMPLETED',
      amount: { currency_code: 'USD', value: '25.00' },
      supplementary_data: { related_ids: { order_id: orderId } },
      ...extra,
    })
  const orderWith = async (customId: string) =>
    (
      await pp.client.createOrder(
        {
          purchase_units: [
            { custom_id: customId, invoice_id: 'SNX-1-aa', amount: { currency_code: 'USD', value: '25.00' } },
          ],
        },
        `rid-${++seq}`,
      )
    ).id

  test('is found through its order: the order has the custom_id we gave it, so the payment is not dropped', async () => {
    const id = await orderWith(PAID_REF())
    assert.equal((await deliver(bare(id))).status, 204)
    assert.deepEqual(state(), { status: 'resolved', externalId: 'CAP_1' })
  })

  test('the amount is still checked against what the order asked for', async () => {
    const id = await orderWith(PAID_REF())
    const wrong = bare(id, { amount: { currency_code: 'USD', value: '1.00' } })
    assert.equal((await deliver(wrong)).status, 500)
    assert.equal(state().status, 'pending')
  })

  test("an order of another system's, or of another shop, is not ours", async () => {
    assert.equal((await deliver(bare(await orderWith('order-1042')))).status, 204)
    assert.equal((await deliver(bare(await orderWith(paymentRef('shop_2', 'ps_1', 2500, 'USD'))))).status, 204)
    assert.deepEqual(sx.calls, [])
  })

  test('an order PayPal does not know is acknowledged, and one it cannot look up is sent again', async () => {
    assert.equal((await deliver(bare('NO_SUCH_ORDER'))).status, 204)
    const id = await orderWith(PAID_REF())
    pp.state.orderLookupDown = true
    assert.equal((await deliver(bare(id))).status, 503)
    pp.state.orderLookupDown = false
    assert.equal((await deliver(bare(id))).status, 204)
    assert.equal(state().status, 'resolved')
  })

  test('with neither a custom_id nor an order id there is nothing to look up', async () => {
    const before = pp.state.calls.length
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', { id: 'CAP_1', status: 'COMPLETED' }))).status, 204)
    assert.equal(
      pp.state.calls.slice(before).some((c) => c.path.startsWith('/v2/checkout/orders')),
      false,
    )
    assert.deepEqual(sx.calls, [])
  })
})

describe('paid amount', () => {
  test('less, more, another currency or no amount at all is refused: nothing resolves and the endpoint fails', async () => {
    for (const amount of [
      { currency_code: 'USD', value: '24.99' },
      { currency_code: 'USD', value: '25.01' },
      { currency_code: 'EUR', value: '25.00' },
      undefined,
    ]) {
      assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture({ amount })))).status, 500)
    }
    assert.deepEqual(sx.calls, [])
    assert.equal((await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture()))).status, 204)
    assert.equal(state().status, 'resolved')
  })

  test('PayPal spelling 25.0 for 25.00 is the same amount', async () => {
    assert.equal(
      (await deliver(event('PAYMENT.CAPTURE.COMPLETED', capture({ amount: { currency_code: 'USD', value: '25.0' } }))))
        .status,
      204,
    )
    assert.equal(state().status, 'resolved')
  })
})

describe('an approval the buyer never came back from', () => {
  const approved = (id: string) =>
    event('CHECKOUT.ORDER.APPROVED', { id, status: 'APPROVED', purchase_units: [{ custom_id: PAID_REF() }] })

  async function approvedOrder() {
    const res = await pp.client.createOrder(
      {
        purchase_units: [
          { custom_id: PAID_REF(), invoice_id: 'SNX-1-aa', amount: { currency_code: 'USD', value: '25.00' } },
        ],
      },
      'shopnex-payment-ps_1',
    )
    pp.approve(res.id)
    return res.id
  }

  test('is captured from the webhook and the session resolved', async () => {
    const id = await approvedOrder()
    assert.equal((await deliver(approved(id))).status, 204)
    assert.equal(state().status, 'resolved')
    assert.equal(pp.state.calls.filter((c) => c.path.endsWith('/capture')).length, 1)
  })

  test('the return page and the webhook racing capture once', async () => {
    const id = await approvedOrder()
    await deliver(approved(id))
    await deliver(approved(id))
    assert.equal(pp.state.calls.filter((c) => c.path.endsWith('/capture')).length, 1)
    assert.equal(state().status, 'resolved')
  })

  test('a captured amount that differs fails the endpoint and leaves the order unpaid', async () => {
    const id = await approvedOrder()
    pp.state.captureAmount = { currency_code: 'USD', value: '1.00' }
    assert.equal((await deliver(approved(id))).status, 500)
    assert.equal(state().status, 'pending')
  })
})

describe('a refund that was pending', () => {
  const refundResource = (status: string, extra: Record<string, unknown> = {}) => ({
    id: 'REF_1',
    status,
    custom_id: refundRef(SHOP_ID, 'rf_1'),
    ...extra,
  })

  test('completing resolves the refund with the PayPal refund id', async () => {
    assert.equal((await deliver(event('PAYMENT.CAPTURE.REFUNDED', refundResource('COMPLETED')))).status, 204)
    assert.deepEqual(state('rf_1'), { status: 'resolved', externalId: 'REF_1' })
  })

  test('failing rejects it, with the reason PayPal gives', async () => {
    const res = await deliver(
      event('PAYMENT.REFUND.FAILED', refundResource('FAILED', { status_details: { reason: 'ECHECK' } })),
    )
    assert.equal(res.status, 204)
    assert.equal(state('rf_1').status, 'rejected')
    assert.match(state('rf_1').reason!, /failed: ECHECK/)
  })

  test('a failure event rejects it even if the resource still says pending', async () => {
    await deliver(event('PAYMENT.REFUND.FAILED', refundResource('PENDING')))
    assert.equal(state('rf_1').status, 'rejected')
  })

  test('the same event twice settles it once', async () => {
    await deliver(event('PAYMENT.CAPTURE.REFUNDED', refundResource('COMPLETED')))
    assert.equal((await deliver(event('PAYMENT.CAPTURE.REFUNDED', refundResource('COMPLETED')))).status, 204)
    assert.equal(state('rf_1').status, 'resolved')
  })

  test('a failure for a refund already booked as paid back fails loudly, so the buyer is not forgotten', async () => {
    sx.sessions.set('rf_1', { status: 'resolved', externalId: 'REF_1' })
    assert.equal((await deliver(event('PAYMENT.REFUND.FAILED', refundResource('FAILED')))).status, 500)
    assert.equal(state('rf_1').status, 'resolved')
  })

  test("a refund made in PayPal's own dashboard, or for another shop, is not ours to settle", async () => {
    assert.equal(
      (await deliver(event('PAYMENT.CAPTURE.REFUNDED', refundResource('COMPLETED', { custom_id: undefined })))).status,
      204,
    )
    assert.equal(
      (
        await deliver(
          event('PAYMENT.CAPTURE.REFUNDED', refundResource('COMPLETED', { custom_id: refundRef('shop_2', 'rf_1') })),
        )
      ).status,
      204,
    )
    assert.deepEqual(sx.calls, [])
  })

  test('answers 5xx while ShopNex is down, and the retry settles it', async () => {
    sx.flags.down = true
    assert.equal((await deliver(event('PAYMENT.CAPTURE.REFUNDED', refundResource('COMPLETED')))).status, 503)
    sx.flags.down = false
    assert.equal((await deliver(event('PAYMENT.CAPTURE.REFUNDED', refundResource('COMPLETED')))).status, 204)
    assert.equal(state('rf_1').status, 'resolved')
  })
})
