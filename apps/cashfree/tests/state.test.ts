// The bounded state: what is kept, what is evicted, and that a storage failure never fails a payment.
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import type { ShopContext } from '@shopnex/app'
import { LIMITS, ordersFor, refundSessionFor, rememberOrder, rememberRefundSession } from '../src/state'

type Store = Map<string, unknown>
let store: Store
let failWrites = false
let shop: ShopContext

const createdAt = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString()
const entry = (orderId: string, sessionId = `s-${orderId}`, n = 0) => ({ orderId, sessionId, createdAt: createdAt(n) })

beforeEach(() => {
  store = new Map()
  failWrites = false
  shop = {
    data: {
      async get(key: string) {
        return (store.get(key) as never) ?? null
      },
      async set(key: string, value: unknown) {
        if (failWrites) throw new Error('APP_DATA_TOO_LARGE: an app can keep at most 100 keys per shop')
        store.set(key, value)
      },
      async delete(key: string) {
        store.delete(key)
      },
      async getSecret() {
        return null
      },
      async setSecret() {},
    },
  } as unknown as ShopContext
})

test('an order is remembered and read back, oldest first', async () => {
  await rememberOrder(shop, 'o1', entry('snxa', 's1', 1))
  await rememberOrder(shop, 'o1', entry('snxb', 's2', 2))
  const orders = await ordersFor(shop, 'o1')
  assert.deepEqual(
    orders.map((o) => o.orderId),
    ['snxa', 'snxb'],
  )
})

test('a retried session does not add itself twice', async () => {
  await rememberOrder(shop, 'o1', entry('snxa', 's1', 1))
  await rememberOrder(shop, 'o1', entry('snxa', 's1', 1))
  assert.equal((await ordersFor(shop, 'o1')).length, 1)
})

test('two sessions of the same order are both kept, so the old one can be terminated', async () => {
  await rememberOrder(shop, 'o1', entry('snxa', 'session-1', 1))
  await rememberOrder(shop, 'o1', entry('snxb', 'session-2', 2))
  assert.deepEqual(
    (await ordersFor(shop, 'o1')).map((o) => o.sessionId),
    ['session-1', 'session-2'],
  )
})

test('the index is one key and evicts the oldest past its limit', async () => {
  for (let i = 0; i < LIMITS.orders + 5; i++) await rememberOrder(shop, `o${i}`, entry(`snx${i}`, `s${i}`, i))
  assert.equal(store.size, 1, 'all orders live in a single key')
  assert.deepEqual(await ordersFor(shop, 'o0'), [], 'the oldest order is gone')
  assert.equal((await ordersFor(shop, `o${LIMITS.orders + 4}`)).length, 1, 'the newest is kept')
})

test('a different order never sees another order’s Cashfree orders', async () => {
  await rememberOrder(shop, 'o1', entry('snxa', 's1', 1))
  assert.deepEqual(await ordersFor(shop, 'o2'), [])
})

test('a storage failure never throws into the payment route', async () => {
  failWrites = true
  await rememberOrder(shop, 'o1', entry('snxa')) // must not reject
  assert.deepEqual(await ordersFor(shop, 'o1'), [])
})

test('an unreadable value reads as empty rather than crashing', async () => {
  store.set('orders', { o1: 'not an array' } as unknown)
  const orders = await ordersFor(shop, 'o1')
  assert.deepEqual(orders, [])
})

test('a fan-out refund id is found through the forward map', async () => {
  await rememberRefundSession(shop, 'f937cc4db54940c289ffaa2929067878b', 'session-1')
  assert.equal(await refundSessionFor(shop, 'f937cc4db54940c289ffaa2929067878b'), 'session-1')
  assert.equal(await refundSessionFor(shop, 'unknown'), null)
})

test('the forward map is bounded and evicts the oldest', async () => {
  for (let i = 0; i < LIMITS.refunds + 3; i++) await rememberRefundSession(shop, `refund-${i}`, `session-${i}`)
  assert.equal(await refundSessionFor(shop, 'refund-0'), null)
  assert.equal(await refundSessionFor(shop, `refund-${LIMITS.refunds + 2}`), `session-${LIMITS.refunds + 2}`)
})

test('the two maps never overwrite each other', async () => {
  await rememberOrder(shop, 'o1', entry('snxa'))
  await rememberRefundSession(shop, 'refund-1', 'session-1')
  assert.equal(store.size, 2)
  assert.equal((await ordersFor(shop, 'o1')).length, 1)
  assert.equal(await refundSessionFor(shop, 'refund-1'), 'session-1')
})
