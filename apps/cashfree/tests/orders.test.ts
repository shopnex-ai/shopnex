// Orders: built with the amount ShopNex sent, reused only when they prove they are ours, and older ones stopped.
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import type { PaymentSessionRequest, ShopContext } from '@shopnex/app'
import { CashfreeError, type OrderEntity } from '../src/client'
import {
  createOrderFor,
  expiryFor,
  orderBelongsToSession,
  PLACEHOLDER_PHONE,
  phoneFor,
  terminateReplaced,
  type CreateOrderInput,
} from '../src/orders'
import { rememberOrder } from '../src/state'

const SESSION_ID = 'f937cc4d-b549-40c2-89ff-aa2929067878'
const ORDER_ID = 'snxf937cc4db54940c289ffaa2929067878'

let created: Record<string, unknown>[]
let reply: OrderEntity | Error | (() => OrderEntity)
let terminated: string[]
let existing: OrderEntity | Error

const session = (patch: Partial<PaymentSessionRequest> = {}): PaymentSessionRequest =>
  ({
    kind: 'payment',
    id: SESSION_ID,
    instance: 'https://shop.example',
    shopId: 'shop_1',
    orderId: 'order_1',
    orderNumber: '1042' as unknown as number,
    amount: { cents: 123450, currency: 'INR' },
    customer: { email: 'buyer@example.com', name: 'Test Buyer', phone: '+919876543210' },
    returnUrl: 'https://shop.example/checkout/thanks',
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    ...patch,
  }) as PaymentSessionRequest

const input = (patch: Partial<CreateOrderInput> = {}): CreateOrderInput => ({
  session: session(),
  shop: { instance: 'https://shop.example', shopId: 'shop_1' } as unknown as ShopContext,
  returnUrl: 'https://shop.example/checkout/thanks',
  notifyUrl: 'https://cashfree.example/cashfree/webhook?t=abc',
  ...patch,
})

const order = (patch: Partial<OrderEntity> = {}): OrderEntity => ({
  order_id: ORDER_ID,
  order_amount: 1234.5,
  order_currency: 'INR',
  order_status: 'ACTIVE',
  payment_session_id: 'session_1',
  order_tags: {
    snx_session: SESSION_ID,
    snx_order: 'order_1',
    snx_instance: 'https://shop.example',
    snx_shop: 'shop_1',
    snx_amount: '123450',
    snx_currency: 'INR',
  },
  ...patch,
})

const client = {
  async createOrder(body: Record<string, unknown>) {
    created.push(body)
    if (reply instanceof Error) throw reply
    if (typeof reply === 'function') return reply()
    return reply
  },
  async fetchOrder() {
    if (existing instanceof Error) throw existing
    return existing
  },
  async terminateOrder(orderId: string) {
    terminated.push(orderId)
    return order()
  },
} as never

let shop: ShopContext
let store: Map<string, unknown>

beforeEach(() => {
  created = []
  terminated = []
  reply = order()
  existing = order()
  store = new Map()
  shop = {
    instance: 'https://shop.example',
    shopId: 'shop_1',
    data: {
      async get(key: string) {
        return (store.get(key) as never) ?? null
      },
      async set(key: string, value: unknown) {
        store.set(key, value)
      },
      async delete() {},
      async getSecret() {
        return null
      },
      async setSecret() {},
    },
  } as unknown as ShopContext
})

test('a created order carries the amount as a decimal string, the tags, and both URLs', async () => {
  await createOrderFor(client, input())
  const body = created[0]!
  assert.equal(body.order_id, ORDER_ID)
  assert.equal(body.order_amount, '1234.50', 'the exact decimal Cashfree takes, from minor units')
  assert.equal(body.order_currency, 'INR')
  assert.equal(body.order_note, 'Order #1042')
  assert.deepEqual(body.order_tags, {
    snx_session: SESSION_ID,
    snx_order: 'order_1',
    snx_instance: 'https://shop.example',
    snx_shop: 'shop_1',
    snx_amount: '123450',
    snx_currency: 'INR',
  })
  assert.deepEqual(body.order_meta, {
    return_url: 'https://shop.example/checkout/thanks',
    notify_url: 'https://cashfree.example/cashfree/webhook?t=abc',
  })
  assert.equal((body.customer_details as Record<string, unknown>).customer_phone, '+919876543210')
})

test('the amount is the one ShopNex sent, in the currency’s own precision', async () => {
  const jpy = input({
    session: session({ amount: { cents: 1234, currency: 'JPY' } }),
  })
  await createOrderFor(client, jpy)
  assert.equal(created[0]!.order_amount, '1234', 'yen has no minor unit to divide by')

  created = []
  const bhd = input({ session: session({ amount: { cents: 1235, currency: 'BHD' } }) })
  await createOrderFor(client, bhd)
  assert.equal(created[0]!.order_amount, '1.235')
})

test('order_expiry_time is whole seconds and never less than 15 minutes away', () => {
  const now = Date.UTC(2026, 11, 4, 12, 0, 0)
  assert.equal(expiryFor('2026-12-04T13:00:00.789Z', now), '2026-12-04T13:00:00Z', 'milliseconds are dropped')
  // A session handed back with two minutes left still gets a valid minimum, not an order that dies on arrival
  assert.equal(expiryFor('2026-12-04T12:02:00.000Z', now), '2026-12-04T12:15:00Z')
  // A nonsense date falls back to the minimum rather than an invalid ISO string
  assert.equal(expiryFor('not a date', now), '2026-12-04T12:15:00Z')
})

test('a rejected expiry retries once without the field rather than failing the payment', async () => {
  let attempts = 0
  const refusing = {
    async createOrder(body: Record<string, unknown>) {
      attempts++
      created.push(body)
      if (attempts === 1) {
        throw new CashfreeError(400, 'order_expiry_time_invalid', 'invalid_request_error', 'bad expiry')
      }
      return order()
    },
    async fetchOrder() {
      return order()
    },
    async terminateOrder() {
      return order()
    },
  } as never
  const result = await createOrderFor(refusing, input())
  assert.equal(result.payment_session_id, 'session_1')
  assert.equal(attempts, 2)
  assert.equal('order_expiry_time' in created[1]!, false, 'the retry leaves the field out')
})

test('a 409 is reused only when the existing order is ours and the amount matches', async () => {
  reply = new CashfreeError(409, 'order_already_exists', 'invalid_request_error', 'dup')
  const result = await createOrderFor(client, input())
  assert.equal(result.payment_session_id, 'session_1')
})

test('a 409 for an order with foreign tags fails rather than handing it to the buyer', async () => {
  reply = new CashfreeError(409, 'order_already_exists', 'invalid_request_error', 'dup')
  existing = order({ order_tags: {} })
  await assert.rejects(() => createOrderFor(client, input()), /belongs to another order/)
})

test('a 409 for an order with no tags at all fails', async () => {
  reply = new CashfreeError(409, 'order_already_exists', 'invalid_request_error', 'dup')
  existing = order({ order_tags: null })
  await assert.rejects(() => createOrderFor(client, input()), /belongs to another order/)
})

test('a 409 for an order with a different amount fails', async () => {
  reply = new CashfreeError(409, 'order_already_exists', 'invalid_request_error', 'dup')
  existing = order({ order_amount: 1 })
  await assert.rejects(() => createOrderFor(client, input()), /minor units/)
})

test('a 409 for an order in another currency fails', async () => {
  reply = new CashfreeError(409, 'order_already_exists', 'invalid_request_error', 'dup')
  existing = order({ order_currency: 'USD' })
  await assert.rejects(() => createOrderFor(client, input()), /in USD/)
})

test('an order that cannot be proven ours is refused with all three checks', () => {
  assert.equal(orderBelongsToSession(order(), session()), true)
  assert.match(String(orderBelongsToSession(order({ order_tags: null }), session())), /another order/)
  assert.match(String(orderBelongsToSession(order({ order_amount: 1 }), session())), /minor units/)
  assert.match(String(orderBelongsToSession(order({ order_currency: 'USD' }), session())), /in USD/)
})

test('a retried session does not create a second order', async () => {
  const first = await createOrderFor(client, input())
  // The second attempt is refused by Cashfree because the id already exists, and is reused
  reply = new CashfreeError(409, 'order_already_exists', 'invalid_request_error', 'dup')
  const second = await createOrderFor(client, input())
  assert.equal(second.payment_session_id, first.payment_session_id)
  assert.equal(new Set(created.map((body) => body.order_id)).size, 1, 'both attempts named the same order')
})

test('terminate is called for older orders of the same ShopNex order', async () => {
  await rememberOrder(shop, 'order_1', { orderId: 'snxold', sessionId: 's-old', createdAt: '2026-01-01T00:00:00.000Z' })
  await terminateReplaced(client, shop, 'order_1', 'snxnew')
  assert.deepEqual(terminated, ['snxold'])
})

test('terminate never touches the order being created', async () => {
  await rememberOrder(shop, 'order_1', { orderId: 'snxnew', sessionId: 's-new', createdAt: '2026-01-01T00:00:00.000Z' })
  await terminateReplaced(client, shop, 'order_1', 'snxnew')
  assert.deepEqual(terminated, [])
})

test('terminate never touches another order’s attempts', async () => {
  await rememberOrder(shop, 'order_2', { orderId: 'snxother', sessionId: 's-2', createdAt: '2026-01-01T00:00:00.000Z' })
  await terminateReplaced(client, shop, 'order_1', 'snxnew')
  assert.deepEqual(terminated, [])
})

test('a failed terminate does not stop the new order', async () => {
  await rememberOrder(shop, 'order_1', { orderId: 'snxold', sessionId: 's-old', createdAt: '2026-01-01T00:00:00.000Z' })
  const failing = {
    async createOrder() {
      return order()
    },
    async fetchOrder() {
      return order()
    },
    async terminateOrder() {
      throw new CashfreeError(500, 'internal_error', 'api_error', 'boom')
    },
  } as never
  await terminateReplaced(failing, shop, 'order_1', 'snxnew') // must not throw
})

test('an already-terminated or missing order is not an error', async () => {
  await rememberOrder(shop, 'order_1', { orderId: 'snxold', sessionId: 's-old', createdAt: '2026-01-01T00:00:00.000Z' })
  for (const status of [404, 409]) {
    const gone = {
      async createOrder() {
        return order()
      },
      async fetchOrder() {
        return order()
      },
      async terminateOrder() {
        throw new CashfreeError(status, 'order_not_found', 'invalid_request_error', 'gone')
      },
    } as never
    await terminateReplaced(gone, shop, 'order_1', 'snxnew')
  }
})

test('a phone is sent for every order, because Cashfree requires one', () => {
  assert.equal(phoneFor('+919876543210'), '+919876543210')
  assert.equal(phoneFor('9876543210'), '9876543210')
  assert.equal(phoneFor('98765 43210'), '9876543210')
  // An international number keeps its country code, which Cashfree accepts when it starts with +
  assert.equal(phoneFor('+1 415 555 0100'), '+14155550100')
  assert.equal(phoneFor('+44 7700 900123'), '+447700900123')
  // Eleven digits with no country code is not an Indian number: a declared placeholder, never a sliced stranger's
  assert.equal(phoneFor('07700 900123'), PLACEHOLDER_PHONE)
  assert.equal(phoneFor('+1 415 555 0100 ext 12'), PLACEHOLDER_PHONE)
  assert.equal(phoneFor('call me'), PLACEHOLDER_PHONE)
  // No phone at all is the common case, and it must still produce an order
  assert.equal(phoneFor(''), PLACEHOLDER_PHONE)
  assert.equal(phoneFor(null), PLACEHOLDER_PHONE)
  assert.equal(phoneFor(undefined), PLACEHOLDER_PHONE)
})

test('an order with no phone at all still carries a valid customer_phone', async () => {
  // Cashfree rejects an order without one (customer_phone_missing), so the field is never omitted
  await createOrderFor(client, input({ session: session({ customer: { email: 'b@example.com', name: null } }) }))
  const details = created[0]!.customer_details as Record<string, unknown>
  assert.equal(details.customer_phone, PLACEHOLDER_PHONE)
})

test('a long name is truncated rather than refused by Cashfree', async () => {
  const long = 'x'.repeat(200)
  await createOrderFor(client, input({ session: session({ customer: { email: 'b@example.com', name: long } }) }))
  const details = created[0]!.customer_details as Record<string, unknown>
  assert.equal(String(details.customer_name).length, 100)
})
