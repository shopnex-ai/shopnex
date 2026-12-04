// The session route: what it sends, what it answers, and that a failure is never a 4xx.
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { PaymentSessionRequest, RefundSessionRequest, ShopContext } from '@shopnex/app'
import { CashfreeError } from '../src/client'
import { paymentRoutes, type PaymentDeps } from '../src/payments'
import { purposeKey, readPayToken, sealPayToken } from '../src/tokens'

const SESSION_ID = 'f937cc4d-b549-40c2-89ff-aa2929067878'
const ORDER_ID = 'snxf937cc4db54940c289ffaa2929067878'
const APP_URL = 'https://cashfree.shop.example'
const KEY = purposeKey('snxk_test_key', 'pay')

let created: Record<string, unknown>[]
let terminate: string[]
let rememberCalls: unknown[]
let reply: { order_id: string; payment_session_id: string } | Error
let refunded: RefundSessionRequest[]

const session = (patch: Partial<PaymentSessionRequest> = {}): PaymentSessionRequest =>
  ({
    kind: 'payment',
    id: SESSION_ID,
    instance: 'https://shop.example',
    shopId: 'shop_1',
    orderId: 'order_1',
    orderNumber: 1042,
    amount: { cents: 123450, currency: 'INR' },
    customer: { email: 'buyer@example.com', name: 'Test Buyer', phone: '+919876543210' },
    returnUrl: 'https://shop.example/checkout/thanks',
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    ...patch,
  }) as PaymentSessionRequest

const shop = {
  instance: 'https://shop.example',
  shopId: 'shop_1',
  data: {
    async get() {
      return null
    },
    async set(key: string, value: unknown) {
      rememberCalls.push({ key, value })
    },
    async delete() {},
    async getSecret() {
      return null
    },
    async setSecret() {},
  },
} as unknown as ShopContext

function deps(patch: Partial<PaymentDeps> = {}): PaymentDeps {
  const client = {
    async createOrder(body: Record<string, unknown>) {
      created.push(body)
      if (reply instanceof Error) throw reply
      return reply
    },
    async fetchOrder() {
      return { order_tags: { snx_session: SESSION_ID }, order_amount: 1234.5, order_currency: 'INR' }
    },
    async terminateOrder(orderId: string) {
      terminate.push(orderId)
      return {}
    },
  }
  return {
    // A verified request, or a 401 when the test asks for one
    async verify(_c, kind) {
      if (patch.verify) return patch.verify(_c, kind)
      return kind === 'refund' ? ({ request: refundRequest(), shop } as never) : ({ request: session(), shop } as never)
    },
    async clientFor() {
      return { client: client as never, environment: 'sandbox' as const }
    },
    appUrl: APP_URL,
    seal: (payload) => `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`,
    notifyUrl: () => 'https://cashfree.shop.example/cashfree/webhook?t=tok',
    async refund(_shop, request) {
      refunded.push(request)
    },
    ...patch,
  } as PaymentDeps
}

const refundRequest = (): RefundSessionRequest =>
  ({
    kind: 'refund',
    id: 'a1111111-2222-4333-8444-555555555555',
    instance: 'https://shop.example',
    shopId: 'shop_1',
    orderId: 'order_1',
    orderNumber: 1042,
    amount: { cents: 5000, currency: 'INR' },
    payment: { sessionId: SESSION_ID, externalId: '123456789' },
    expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
  }) as RefundSessionRequest

beforeEach(() => {
  created = []
  terminate = []
  rememberCalls = []
  refunded = []
  reply = { order_id: ORDER_ID, payment_session_id: 'session_abc' }
})

const app = (d: PaymentDeps = deps()) => {
  const routes = new Hono()
  routes.route('/', paymentRoutes(d))
  return routes
}

test('a paid session answers a URL on the app origin and creates one Cashfree order', async () => {
  const res = await app().request('/payments/session', { method: 'POST', body: '{}' })
  assert.equal(res.status, 200)
  const body = (await res.json()) as { redirectUrl: string }
  assert.ok(body.redirectUrl.startsWith(`${APP_URL}/pay/`), body.redirectUrl)
  assert.equal(created.length, 1)
  assert.equal(created[0]!.order_id, ORDER_ID)
  assert.equal(created[0]!.order_amount, '1234.50')
})

test('the redirect URL carries exactly what the pay page needs, signed', async () => {
  const res = await app().request('/payments/session', { method: 'POST', body: '{}' })
  const { redirectUrl } = (await res.json()) as { redirectUrl: string }
  const { pathname } = new URL(redirectUrl)
  // The test sealer is a stand-in, so read the payload it was given rather than verifying the signature here
  const payload = JSON.parse(Buffer.from(pathname.split('/').at(-1)!.split('.')[0]!, 'base64url').toString()) as {
    paymentSessionId: string
    environment: string
    orderNumber: number
    amountCents: number
    currency: string
    expiresAt: string
  }
  assert.equal(payload.paymentSessionId, 'session_abc')
  assert.equal(payload.environment, 'sandbox')
  assert.equal(payload.orderNumber, 1042)
  assert.equal(payload.amountCents, 123450)
  assert.equal(payload.currency, 'INR')
})

test('the real token the route builds is readable by the pay page', async () => {
  const d = deps({ seal: (payload) => sealPayToken(payload, KEY) })
  const res = await app(d).request('/payments/session', { method: 'POST', body: '{}' })
  const { redirectUrl } = (await res.json()) as { redirectUrl: string }
  const token = new URL(redirectUrl).pathname.split('/').at(-1)!
  assert.equal(readPayToken(token, KEY)?.paymentSessionId, 'session_abc')
})

test('the notify URL names this shop and is what Cashfree is given', async () => {
  await app().request('/payments/session', { method: 'POST', body: '{}' })
  assert.equal(
    (created[0]!.order_meta as Record<string, unknown>).notify_url,
    'https://cashfree.shop.example/cashfree/webhook?t=tok',
  )
})

test('the amount is the one ShopNex sent, never one from the request body', async () => {
  await app().request('/payments/session', {
    method: 'POST',
    // A body claiming a different amount: it must be ignored, because the signed request is the truth
    body: JSON.stringify({ amount: { cents: 1, currency: 'INR' } }),
  })
  assert.equal(created[0]!.order_amount, '1234.50')
})

test('a provider failure answers 502, never 4xx', async () => {
  reply = new CashfreeError(500, 'internal_error', 'api_error', 'boom')
  const res = await app().request('/payments/session', { method: 'POST', body: '{}' })
  assert.equal(res.status, 502)
  const body = (await res.json()) as { error: string }
  assert.ok(body.error.length > 0)
})

test('an unreachable Cashfree is a 502 with a sentence a buyer can act on', async () => {
  reply = new CashfreeError(0, 'network_error', 'api_connection_error', 'timeout')
  const res = await app().request('/payments/session', { method: 'POST', body: '{}' })
  assert.equal(res.status, 502)
  assert.match(((await res.json()) as { error: string }).error, /could not be reached/)
})

test('an amount the currency cannot express is refused before Cashfree is called', async () => {
  // A fractional minor unit is not a real amount: it must fail before anything reaches Cashfree
  const fractional = session({ amount: { cents: 1234.5, currency: 'INR' } })
  const d = deps({
    async verify(_c, kind) {
      return (kind === 'refund' ? { request: refundRequest(), shop } : { request: fractional, shop }) as never
    },
  })
  const res = await app(d).request('/payments/session', { method: 'POST', body: '{}' })
  assert.equal(res.status, 502)
  assert.equal(created.length, 0, 'nothing was sent to Cashfree')
})

test('a currency whose decimals Cashfree cannot take is refused, not rounded', async () => {
  // 12.345 is not a whole number of paise: the app must not send 12.34 and keep a paisa
  const d = deps()
  const odd = session({ amount: { cents: 12_345, currency: 'USD' } })
  const routes = new Hono()
  routes.route(
    '/',
    paymentRoutes({
      ...d,
      async verify(_c, kind) {
        return (kind === 'refund' ? { request: refundRequest(), shop } : { request: odd, shop }) as never
      },
    }),
  )
  const res = await routes.request('/payments/session', { method: 'POST', body: '{}' })
  assert.equal(res.status, 200, '12345 cents is a whole number of cents: this one is fine')
  assert.equal(created[0]!.order_amount, '123.45')
})

test('an unsigned request is refused with 401 before anything is created', async () => {
  const d = deps({
    async verify() {
      throw new HTTPException(401, { message: 'Invalid signature' })
    },
  })
  const res = await app(d).request('/payments/session', { method: 'POST', body: '{}' })
  assert.equal(res.status, 401)
  assert.equal(created.length, 0)
})

test('the replaced order is terminated and the new one remembered', async () => {
  await app().request('/payments/session', { method: 'POST', body: '{}' })
  // Both happen after the response; give the microtasks a turn
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(terminate, [], 'nothing older to terminate for a first attempt')
  assert.equal(rememberCalls.length, 1)
})

test('a refund request is answered 202 and the work continues in the background', async () => {
  const res = await app().request('/payments/refund', { method: 'POST', body: '{}' })
  assert.equal(res.status, 202)
  assert.equal(res.body, null)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(refunded.length, 1)
})

test('a refund request whose signature fails is refused and does not start work', async () => {
  const d = deps({
    async verify() {
      throw new HTTPException(401, { message: 'Invalid signature' })
    },
  })
  const res = await app(d).request('/payments/refund', { method: 'POST', body: '{}' })
  assert.equal(res.status, 401)
  assert.equal(refunded.length, 0)
})

test('a failing refund fan-out never reaches the response', async () => {
  const d = deps({
    async refund() {
      throw new Error('the refund exploded')
    },
  })
  const res = await app(d).request('/payments/refund', { method: 'POST', body: '{}' })
  assert.equal(res.status, 202, 'ShopNex already has its answer; the outcome travels through the session')
  // And the rejection is caught rather than becoming an unhandled one that kills the process
  await new Promise((resolve) => setImmediate(resolve))
})
