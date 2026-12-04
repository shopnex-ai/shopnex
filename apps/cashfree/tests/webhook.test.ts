// The webhook: who may call it, what a signature proves, and which event settles what.
//
// Events are really signed with HMAC over the timestamp and raw body, because a fake that skipped that would not
// exercise the header handling the route depends on.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { beforeEach, test } from 'node:test'
import { ShopnexError, type ShopContext } from '@shopnex/app'
import { cashfreeWebhookRoutes, type WebhookDeps } from '../src/webhook'
import { refundIdFor, refundIdForOrder } from '../src/identity'
import type { PaymentEntity } from '../src/client'

const SECRET = 'cfsk_test_secret'
const INSTANCE = 'https://shop.example'
const SHOP = 'shop_1'
const SESSION = 'f937cc4d-b549-40c2-89ff-aa2929067878'
const REFUND_SESSION = 'a1111111-2222-4333-8444-555555555555'
const TOKEN = 'opaque-token'

let calls: string[]
let state: Map<string, { status: string; externalId?: string; reason?: string }>
let payments: PaymentEntity[]
let orderStatus: string
let fetchFails: boolean
let refundMap: Map<string, string>

const tags = (patch: Record<string, string> = {}) => ({
  snx_session: SESSION,
  snx_order: 'order_1',
  snx_instance: INSTANCE,
  snx_shop: SHOP,
  snx_amount: '123450',
  snx_currency: 'INR',
  ...patch,
})

const paymentEvent = (
  type: string,
  patch: {
    payment_status?: string
    order_status?: string
    order_amount?: number
    order_currency?: string
    payment_amount?: number
    order_tags?: Record<string, string> | null
    error_code?: string
  } = {},
) => ({
  type,
  data: {
    order: {
      order_id: 'snxf937cc4db54940c289ffaa2929067878',
      order_amount: patch.order_amount ?? 1234.5,
      order_currency: patch.order_currency ?? 'INR',
      order_tags: patch.order_tags === undefined ? tags() : patch.order_tags,
      ...(patch.order_status ? { order_status: patch.order_status } : {}),
    },
    payment: {
      cf_payment_id: '1453995084705707520',
      payment_status: patch.payment_status ?? 'SUCCESS',
      payment_amount: patch.payment_amount ?? 1234.5,
      payment_currency: 'INR',
      ...(patch.error_code ? { error_details: { error_code: patch.error_code } } : {}),
    },
  },
})

const refundEvent = (status: string, refundId = refundIdFor(REFUND_SESSION)) => ({
  type: 'REFUND_STATUS_WEBHOOK',
  // No data.order: Cashfree's refund webhook names the order only inside data.refund
  data: { refund: { refund_id: refundId, order_id: 'snx', refund_status: status, cf_refund_id: '11325632' } },
})

function sign(body: string, timestamp: number, secret = SECRET) {
  return createHmac('sha256', secret)
    .update(String(timestamp) + body)
    .digest('base64')
}

let now: number

/** Deliver an event the way Cashfree does: raw JSON, a timestamp, and a signature over both */
async function deliver(
  event: unknown,
  options: { token?: string | null; timestamp?: number; signature?: string; secret?: string } = {},
) {
  const body = typeof event === 'string' ? event : JSON.stringify(event)
  const timestamp = options.timestamp ?? now
  const signature = options.signature ?? sign(body, timestamp, options.secret)
  const query = options.token === null ? '' : `?t=${options.token ?? TOKEN}`
  const routes = cashfreeWebhookRoutes(deps())
  return routes.request(`/cashfree/webhook${query}`, {
    method: 'POST',
    body,
    headers: {
      'x-webhook-signature': signature,
      'x-webhook-timestamp': String(timestamp),
    },
  })
}

function deps(patch: Partial<WebhookDeps> = {}): WebhookDeps {
  const shop = {
    instance: INSTANCE,
    shopId: SHOP,
    payments: {
      async resolve(id: string, externalId?: string) {
        calls.push(`resolve:${id}`)
        const current = state.get(id)
        // The module treats a resolve on a resolved session as a no-op, but a session it does not have is a 404
        if (current?.status === 'resolved') return
        if (!current) throw new ShopnexError(404, 'SESSION_NOT_FOUND', 'No such session')
        state.set(id, { status: 'resolved', externalId })
      },
      async reject(id: string, reason: string) {
        calls.push(`reject:${id}`)
        const current = state.get(id)
        // The module refuses to reject something already resolved
        if (current?.status === 'resolved')
          throw new ShopnexError(409, 'SESSION_CLOSED', 'This session was already resolved')
        if (!current) throw new ShopnexError(404, 'SESSION_NOT_FOUND', 'No such session')
        state.set(id, { status: 'rejected', reason })
      },
      async attemptFailed(id: string, reason: string) {
        calls.push(`attemptFailed:${id}`)
        const current = state.get(id)
        if (!current) throw new ShopnexError(404, 'SESSION_NOT_FOUND', 'No such session')
        // Only notes a reason; the session stays pending
        if (current.status === 'pending') state.set(id, { ...current, reason })
      },
      async configure() {},
    },
    data: {
      async get(key: string) {
        return (refundMap.has(key) ? Object.fromEntries(refundMap) : null) as never
      },
      async set() {},
      async delete() {},
      async getSecret() {
        return null
      },
      async setSecret() {},
    },
  } as unknown as ShopContext

  const client = {
    async fetchOrder() {
      if (fetchFails) throw new Error('Cashfree is down')
      return { order_status: orderStatus, order_tags: tags(), order_amount: 1234.5, order_currency: 'INR' }
    },
    async listPayments() {
      return payments
    },
    async listRefunds() {
      return []
    },
  }

  const base: WebhookDeps = {
    async forShop(instance, shopId) {
      if (instance !== INSTANCE || shopId !== SHOP) throw new Error('no such shop')
      return shop
    },
    async secretFor() {
      return SECRET
    },
    async clientFor() {
      return client as never
    },
    readToken(token) {
      if (token !== TOKEN) return null
      return { instance: INSTANCE, shopId: SHOP }
    },
  }
  return { ...base, ...patch }
}

beforeEach(() => {
  now = Date.now()
  calls = []
  state = new Map([[SESSION, { status: 'pending' }]])
  payments = [{ payment_status: 'SUCCESS', payment_amount: 1234.5, payment_currency: 'INR' }]
  orderStatus = 'ACTIVE'
  fetchFails = false
  refundMap = new Map()
})

// --- who may call it ---

test('a forged shop token is refused before any shop is looked up', async () => {
  let lookedUp = false
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'), {
    token: 'forged',
  })
  assert.equal(res.status, 400)
  // And with a token reader that would accept it, the route still refuses a missing token
  const routes = cashfreeWebhookRoutes(
    deps({
      async forShop() {
        lookedUp = true
        throw new Error('should not be reached')
      },
    }),
  )
  const missing = await routes.request('/cashfree/webhook', { method: 'POST', body: '{}' })
  assert.equal(missing.status, 400)
  assert.equal(lookedUp, false)
})

test('a valid signature settles the payment', async () => {
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`resolve:${SESSION}`])
  assert.equal(state.get(SESSION)!.status, 'resolved')
  assert.equal(state.get(SESSION)!.externalId, '1453995084705707520')
})

test('a wrong secret is refused', async () => {
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'), { signature: sign('x', now, 'wrong') })
  assert.equal(res.status, 401)
  assert.deepEqual(calls, [])
})

test('missing signature headers are refused, never treated as unsigned', async () => {
  const routes = cashfreeWebhookRoutes(deps())
  const body = JSON.stringify(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'))
  const res = await routes.request(`/cashfree/webhook?t=${TOKEN}`, { method: 'POST', body })
  assert.equal(res.status, 401)
  assert.deepEqual(calls, [])
})

test('a tampered body is refused', async () => {
  const body = JSON.stringify(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'))
  const res = await deliver(body, { signature: sign(JSON.stringify({ tampered: true }), now) })
  assert.equal(res.status, 401)
  assert.deepEqual(calls, [])
})

test('a timestamp 90 minutes old is refused; one 45 minutes old is accepted', async () => {
  const old = now - 90 * 60_000
  assert.equal((await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'), { timestamp: old })).status, 401)
  assert.deepEqual(calls, [])

  const late = now - 45 * 60_000
  assert.equal((await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'), { timestamp: late })).status, 204)
})

test('a shop that cannot be reached answers 500, not 400', async () => {
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'), {})
  // A 400 would stop Cashfree's retries and drop money already taken
  const unreachable = await cashfreeWebhookRoutes(
    deps({
      async forShop() {
        throw new Error('the shop was uninstalled')
      },
    }),
  ).request(`/cashfree/webhook?t=${TOKEN}`, {
    method: 'POST',
    body: JSON.stringify(paymentEvent('PAYMENT_SUCCESS_WEBHOOK')),
    headers: {
      'x-webhook-signature': sign(JSON.stringify(paymentEvent('PAYMENT_SUCCESS_WEBHOOK')), now),
      'x-webhook-timestamp': String(now),
    },
  })
  assert.equal(res.status, 204)
  assert.equal(unreachable.status, 500)
})

test('a shop without a stored secret answers 500', async () => {
  const res = await cashfreeWebhookRoutes(
    deps({
      async secretFor() {
        return null
      },
    }),
  ).request(`/cashfree/webhook?t=${TOKEN}`, { method: 'POST', body: '{}' })
  assert.equal(res.status, 500)
})

// --- ownership ---

test('an order tagged for another shop is ignored', async () => {
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK', { order_tags: tags({ snx_shop: 'shop_2' }) }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [])
})

test('an order with no tags is ignored', async () => {
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK', { order_tags: null }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [])
})

// --- statuses ---

test('a duplicate delivery settles the order once', async () => {
  const event = paymentEvent('PAYMENT_SUCCESS_WEBHOOK')
  await deliver(event)
  await deliver(event)
  await deliver(event)
  assert.deepEqual(calls, [`resolve:${SESSION}`, `resolve:${SESSION}`, `resolve:${SESSION}`])
  assert.equal(state.get(SESSION)!.status, 'resolved')
})

test('a late success after a reject still resolves', async () => {
  state.set(SESSION, { status: 'rejected' })
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'))
  assert.equal(res.status, 204)
  assert.equal(state.get(SESSION)!.status, 'resolved')
})

test('an amount mismatch answers 500 and does not mark the order paid', async () => {
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK', { order_amount: 1 }))
  assert.equal(res.status, 500)
  assert.deepEqual(calls, [])
  assert.equal(state.get(SESSION)!.status, 'pending')
})

test('a currency mismatch answers 500 and does not mark the order paid', async () => {
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK', { order_currency: 'USD' }))
  assert.equal(res.status, 500)
  assert.deepEqual(calls, [])
})

test('payment_amount differing from order_amount is accepted: an offer is not a shortfall', async () => {
  // The buyer paid 1000 of a 1234.50 order because an offer funded the rest; the order is still fully paid
  const withOffer: PaymentEntity & { payment_offers: unknown } = {
    payment_status: 'SUCCESS',
    payment_amount: 1000,
    payment_currency: 'INR',
    payment_offers: [{ offer_id: 'o1' }],
  }
  payments = [withOffer]
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK', { payment_amount: 1000, order_amount: 1234.5 }))
  assert.equal(res.status, 204)
  assert.equal(state.get(SESSION)!.status, 'resolved')
})

test('a partial payment with no offer is refused, never booked as a full sale', async () => {
  payments = [{ payment_status: 'SUCCESS', payment_amount: 400, payment_currency: 'INR' }]
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK', { payment_amount: 400 }))
  assert.equal(res.status, 500)
  assert.deepEqual(calls, [])
})

test('a SUCCESS event carrying PENDING does not settle anything', async () => {
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK', { payment_status: 'PENDING' }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [])
  assert.equal(state.get(SESSION)!.status, 'pending')
})

test('FAILED on an open order is a failed attempt, not a dead one', async () => {
  const res = await deliver(paymentEvent('PAYMENT_FAILED_WEBHOOK', { payment_status: 'FAILED' }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`attemptFailed:${SESSION}`])
  assert.equal(state.get(SESSION)!.status, 'pending')
})

test('FAILED on an expired order rejects the session', async () => {
  const res = await deliver(
    paymentEvent('PAYMENT_FAILED_WEBHOOK', { payment_status: 'FAILED', order_status: 'EXPIRED' }),
  )
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`reject:${SESSION}`])
  assert.equal(state.get(SESSION)!.status, 'rejected')
})

test('a failure with no order_status reads the order to decide', async () => {
  orderStatus = 'TERMINATED'
  const res = await deliver(paymentEvent('PAYMENT_FAILED_WEBHOOK', { payment_status: 'FAILED' }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`reject:${SESSION}`])
})

test('a failure with no order_status and an unreadable order keeps the session open', async () => {
  fetchFails = true
  const res = await deliver(paymentEvent('PAYMENT_FAILED_WEBHOOK', { payment_status: 'FAILED' }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`attemptFailed:${SESSION}`])
  assert.equal(state.get(SESSION)!.status, 'pending', 'the safe direction: ShopNex’s expiry closes it')
})

test('USER_DROPPED on an open order is a failed attempt', async () => {
  const res = await deliver(paymentEvent('PAYMENT_USER_DROPPED_WEBHOOK', { payment_status: 'USER_DROPPED' }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`attemptFailed:${SESSION}`])
})

test('CANCELLED rejects: a late confirmation Cashfree reversed can never pay', async () => {
  const res = await deliver(paymentEvent('PAYMENT_FAILED_WEBHOOK', { payment_status: 'CANCELLED' }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`reject:${SESSION}`])
})

test('VOID rejects: a pre-auth released without capture never took the money', async () => {
  const res = await deliver(paymentEvent('PAYMENT_FAILED_WEBHOOK', { payment_status: 'VOID' }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`reject:${SESSION}`])
})

test('a charges webhook carrying SUCCESS is ignored, not booked as a second payment', async () => {
  const res = await deliver(paymentEvent('PAYMENT_CHARGES_WEBHOOK', { payment_status: 'SUCCESS' }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [])
})

test('an unknown event is acknowledged without noise', async () => {
  const res = await deliver({ type: 'SETTLEMENT_SUCCESS', data: {} })
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [])
})

test('an unrecognised payment status is acknowledged and left pending', async () => {
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK', { payment_status: 'FLAGGED' }))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [])
})

// --- refunds ---

test('a refund webhook with no data.order routes by its refund id', async () => {
  const res = await deliver(refundEvent('SUCCESS'))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`resolve:${REFUND_SESSION}`])
})

test('a refund cancelled rejects the refund session', async () => {
  const res = await deliver(refundEvent('CANCELLED'))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`reject:${REFUND_SESSION}`])
})

test('a refund still pending changes nothing', async () => {
  const res = await deliver(refundEvent('PENDING'))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [])
})

test('a fan-out refund id is found through the bounded map', async () => {
  const fanOut = refundIdForOrder(REFUND_SESSION, 'snxsecond')
  // state.ts keeps one key, `refunds`, holding id -> session; model that rather than one key per id
  const stored = { [fanOut]: REFUND_SESSION }
  const shop = await deps().forShop(INSTANCE, SHOP)
  const routes = cashfreeWebhookRoutes(
    deps({
      async forShop() {
        return {
          ...shop,
          data: {
            ...shop.data,
            async get(key: string) {
              return (key === 'refunds' ? stored : null) as never
            },
          },
        } as never
      },
    }),
  )
  const body = JSON.stringify(refundEvent('SUCCESS', fanOut))
  const res = await routes.request(`/cashfree/webhook?t=${TOKEN}`, {
    method: 'POST',
    body,
    headers: { 'x-webhook-signature': sign(body, now), 'x-webhook-timestamp': String(now) },
  })
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [`resolve:${REFUND_SESSION}`])
})

test('a refund naming no session this app knows is ignored', async () => {
  const res = await deliver(refundEvent('SUCCESS', 'refund_from_another_system'))
  assert.equal(res.status, 204)
  assert.deepEqual(calls, [])
})

test('a refund failed after the session was resolved answers 500 and says so', async () => {
  // The buyer was told they were refunded and Cashfree then did not repay them: a human must see this
  state.set(REFUND_SESSION, { status: 'resolved' })
  const res = await deliver(refundEvent('CANCELLED'))
  assert.equal(res.status, 500)
})

test('a refund success for an already-resolved session is acknowledged', async () => {
  state.set(REFUND_SESSION, { status: 'resolved' })
  const res = await deliver(refundEvent('SUCCESS'))
  assert.equal(res.status, 204)
})

// --- failures that must be loud ---

test('a paid event for an unknown session answers 500 so a human finds out', async () => {
  state.clear()
  const res = await deliver(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'))
  assert.equal(res.status, 500)
})

test('ShopNex being unavailable answers 503 so Cashfree retries', async () => {
  const shop = await deps().forShop(INSTANCE, SHOP)
  const failing = {
    ...shop,
    payments: {
      ...shop.payments,
      async resolve() {
        throw new ShopnexError(503, 'UNAVAILABLE', 'ShopNex is down')
      },
    },
  } as unknown as ShopContext
  const routes = cashfreeWebhookRoutes(
    deps({
      async forShop() {
        return failing
      },
    }),
  )
  const body = JSON.stringify(paymentEvent('PAYMENT_SUCCESS_WEBHOOK'))
  const res = await routes.request(`/cashfree/webhook?t=${TOKEN}`, {
    method: 'POST',
    body,
    headers: { 'x-webhook-signature': sign(body, now), 'x-webhook-timestamp': String(now) },
  })
  assert.equal(res.status, 503)
})

test('a paid event for a session already resolved by another path is acknowledged', async () => {
  const shop = await deps().forShop(INSTANCE, SHOP)
  const settled = {
    ...shop,
    payments: {
      ...shop.payments,
      async resolve() {
        throw new ShopnexError(409, 'SESSION_CLOSED', 'already resolved')
      },
      async reject() {
        throw new ShopnexError(409, 'SESSION_CLOSED', 'already resolved')
      },
    },
  } as unknown as ShopContext
  const routes = cashfreeWebhookRoutes(
    deps({
      async forShop() {
        return settled
      },
    }),
  )
  const body = JSON.stringify(
    paymentEvent('PAYMENT_FAILED_WEBHOOK', { payment_status: 'FAILED', order_status: 'EXPIRED' }),
  )
  const res = await routes.request(`/cashfree/webhook?t=${TOKEN}`, {
    method: 'POST',
    body,
    headers: { 'x-webhook-signature': sign(body, now), 'x-webhook-timestamp': String(now) },
  })
  assert.equal(res.status, 204)
})
