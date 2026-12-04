// The refund fan-out: capacity, allocation, what settles, and what a lost answer means.
//
// Fixtures use decimals because that is what Cashfree sends: `payment_amount: 41` is forty-one rupees, not forty-one
// paise. Every expectation here is in minor units, because that is what ShopNex stores.
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import type { RefundSessionRequest, ShopContext } from '@shopnex/app'
import { CashfreeError, type PaymentEntity, type RefundEntity } from '../src/client'
import { refundIdFor, refundIdForOrder } from '../src/identity'
import { allocate, capacityOf, refund, type RefundDeps } from '../src/refund'

const SESSION_ID = 'f937cc4d-b549-40c2-89ff-aa2929067878'
const REFUND_SESSION = 'a1111111-2222-4333-8444-555555555555'

let outcomes: string[]
let created: { orderId: string; body: Record<string, unknown> }[]
let payments: Record<string, PaymentEntity[]>
let refunds: Record<string, RefundEntity[]>
let scheduled: { delay: number; run: () => Promise<void> }[]
let createError: Error | null
let createReply: RefundEntity | null
let conflictOnCreate: boolean
let orderIds: string[]
let shop: ShopContext

const request = (patch: Partial<RefundSessionRequest> = {}): RefundSessionRequest =>
  ({
    kind: 'refund',
    id: REFUND_SESSION,
    instance: 'https://shop.example',
    shopId: 'shop_1',
    orderId: 'order_1',
    orderNumber: 1042,
    amount: { cents: 4100, currency: 'INR' },
    payment: { sessionId: SESSION_ID, externalId: '123456789' },
    expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    ...patch,
  }) as RefundSessionRequest

/** A SUCCESS payment of `rupees` rupees */
const paid = (rupees: number, status = 'SUCCESS'): PaymentEntity => ({
  cf_payment_id: '1453995084705707520',
  payment_status: status,
  payment_amount: rupees,
  payment_currency: 'INR',
})

/** A refund of `rupees` rupees */
const refunded = (rupees: number, status = 'SUCCESS', id = 'r1'): RefundEntity => ({
  cf_refund_id: '11325632',
  refund_id: id,
  order_id: 'snx',
  refund_amount: rupees,
  refund_currency: 'INR',
  refund_status: status,
})

beforeEach(() => {
  outcomes = []
  created = []
  scheduled = []
  payments = { snxf937cc4db54940c289ffaa2929067878: [paid(41)] }
  refunds = { snxf937cc4db54940c289ffaa2929067878: [] }
  orderIds = ['snxf937cc4db54940c289ffaa2929067878']
  createError = null
  createReply = null
  conflictOnCreate = false

  shop = {
    payments: {
      async resolve(id: string, externalId?: string) {
        outcomes.push(`resolve:${id}:${externalId ?? ''}`)
      },
      async reject(id: string, reason: string) {
        outcomes.push(`reject:${id}:${reason}`)
      },
      async attemptFailed() {},
      async configure() {},
    },
    // The fan-out remembers a second refund id in app data, so the fake needs it even when a test does not care
    data: {
      async get() {
        return null
      },
      async set() {},
      async delete() {},
      async getSecret() {
        return null
      },
      async setSecret() {},
    },
  } as unknown as ShopContext
})

function deps(patch: Partial<RefundDeps> = {}): RefundDeps {
  const client = {
    async listPayments(orderId: string) {
      return payments[orderId] ?? []
    },
    async listRefunds(orderId: string) {
      return refunds[orderId] ?? []
    },
    async createRefund(orderId: string, body: Record<string, unknown>) {
      created.push({ orderId, body })
      if (conflictOnCreate) throw new CashfreeError(409, 'refund_id_already_exists', 'invalid_request_error', 'dup')
      if (createError) throw createError
      return (
        createReply ?? {
          cf_refund_id: '9001',
          refund_id: String(body.refund_id),
          order_id: orderId,
          refund_amount: Number(body.refund_amount),
          refund_currency: 'INR',
          refund_status: 'SUCCESS',
        }
      )
    },
  }
  // Defaults first, the test's patch last: a partial override must not blank out the rest
  const base: RefundDeps = {
    async clientFor() {
      return client as never
    },
    schedule(delay, run) {
      scheduled.push({ delay, run })
    },
    async orders() {
      return orderIds
    },
  }
  return { ...base, ...patch }
}

// --- capacity ---

test('capacity is what was collected minus everything already promised back', () => {
  assert.equal(capacityOf([paid(41)], [], 'INR'), 4100)
  assert.equal(capacityOf([paid(41)], [refunded(10)], 'INR'), 3100)
  // PENDING and ONHOLD are money already spoken for, so they count against the cap
  assert.equal(capacityOf([paid(41)], [refunded(10, 'PENDING')], 'INR'), 3100)
  assert.equal(capacityOf([paid(41)], [refunded(10, 'ONHOLD')], 'INR'), 3100)
  // A cancelled or rejected refund gave nothing back
  assert.equal(capacityOf([paid(41)], [refunded(10, 'CANCELLED')], 'INR'), 4100)
  assert.equal(capacityOf([paid(41)], [refunded(10, 'REJECTED')], 'INR'), 4100)
})

test('a failed payment never counts as collected', () => {
  assert.equal(capacityOf([paid(41, 'FAILED'), paid(9)], [], 'INR'), 900)
})

test('the cap uses payment_amount, not order_amount, so an offer is respected', () => {
  // A ₹1000 order paid ₹900 because an offer funded the rest: only ₹900 can come back
  const payment: PaymentEntity = { ...paid(900), payment_amount: 900 }
  assert.equal(capacityOf([payment], [], 'INR'), 90000)
})

test('capacity never goes negative', () => {
  assert.equal(capacityOf([paid(1)], [refunded(1.5)], 'INR'), 0)
})

test('a currency with three decimals is capped in its own units', () => {
  const bhd = (fils: number): PaymentEntity => ({ ...paid(fils), payment_currency: 'BHD' })
  const bhdRefund = (fils: number): RefundEntity => ({ ...refunded(fils), refund_currency: 'BHD' })
  // 1.235 BHD is 1235 fils; 0.235 BHD comes back and 1.000 BHD is left
  assert.equal(capacityOf([bhd(1.235)], [bhdRefund(0.235)], 'BHD'), 1000)
})

test('a payment in another currency is not counted, rather than scaled by the wrong exponent', () => {
  // Converting a USD payment with BHD's three decimals would overstate it by a factor of ten
  const usd: PaymentEntity = { ...paid(10), payment_currency: 'USD' }
  const bhd: PaymentEntity = { ...paid(1), payment_currency: 'BHD' }
  assert.equal(capacityOf([usd, bhd], [], 'BHD'), 1000, 'only the BHD payment counts')
})

test('a refund in another currency is not counted against the cap', () => {
  const bhdRefund: RefundEntity = { ...refunded(0.5), refund_currency: 'BHD' }
  const usdRefund: RefundEntity = { ...refunded(5), refund_currency: 'USD' }
  assert.equal(capacityOf([{ ...paid(2), payment_currency: 'BHD' }], [bhdRefund, usdRefund], 'BHD'), 1500)
})

// --- allocation ---

test('a full refund of one order takes the same amount from it', () => {
  assert.deepEqual(allocate(5000, [4100, 900]), [4100, 900])
})

test('allocation fills the oldest order first', () => {
  assert.deepEqual(allocate(1000, [600, 600]), [600, 400])
  assert.deepEqual(allocate(100, [600, 600]), [100, 0])
})

test('allocation never asks for more than a request, even when capacity is larger', () => {
  assert.deepEqual(allocate(500, [4100]), [500])
})

// --- the fan-out ---

test('a full refund of one payment resolves the session with the cf_refund_id', async () => {
  await refund(deps(), shop, request())
  assert.equal(created.length, 1)
  assert.equal(created[0]!.body.refund_amount, '41.00', 'the exact decimal, from minor units')
  assert.deepEqual(outcomes, [`resolve:${REFUND_SESSION}:9001`])
})

test('the refund id is the session id in Cashfree’s alphabet', async () => {
  await refund(deps(), shop, request())
  assert.equal(created[0]!.body.refund_id, refundIdFor(REFUND_SESSION))
  assert.match(String(created[0]!.body.refund_id), /^[A-Za-z0-9]{3,40}$/)
})

test('a refund larger than what was collected is refused with the figures, and nothing is sent', async () => {
  payments.snxf937cc4db54940c289ffaa2929067878 = [paid(41)]
  refunds.snxf937cc4db54940c289ffaa2929067878 = [refunded(10)]
  // ₹31 is left; ask for the whole ₹41 again
  await refund(deps(), shop, request({ amount: { cents: 4100, currency: 'INR' } }))
  assert.equal(created.length, 0, 'nothing was sent to Cashfree')
  assert.equal(outcomes.length, 1)
  assert.match(outcomes[0]!, /^reject:/)
  assert.match(outcomes[0]!, /₹41\.00/)
  assert.match(outcomes[0]!, /₹10\.00 has been refunded/)
  assert.match(outcomes[0]!, /cannot exceed ₹31\.00/)
})

test('an order paid twice is refunded across both provider orders', async () => {
  orderIds = ['snxfirst', 'snxsecond']
  payments = { snxfirst: [paid(10)], snxsecond: [paid(25)] }
  refunds = { snxfirst: [], snxsecond: [] }
  await refund(deps(), shop, request({ amount: { cents: 3500, currency: 'INR' } }))
  assert.deepEqual(
    created.map((c) => [c.orderId, c.body.refund_amount]),
    [
      ['snxfirst', '10.00'],
      ['snxsecond', '25.00'],
    ],
  )
  // Neither order is the one ShopNex's payment session names, so neither gets the plain invertible id: both are
  // hashed from their own order id, which is what keeps them stable if the allocation order changes.
  assert.equal(created[0]!.body.refund_id, refundIdForOrder(REFUND_SESSION, 'snxfirst'))
  assert.equal(created[1]!.body.refund_id, refundIdForOrder(REFUND_SESSION, 'snxsecond'))
  assert.equal(outcomes.length, 1)
  assert.match(outcomes[0]!, /^resolve:/)
})

test('the order ShopNex’s session names gets the plain invertible refund id', async () => {
  // The stable choice, not "whichever comes first": this id is read back by the refund webhook with no lookup.
  // Both orders must be spent from, so the requested amount exceeds the first one's capacity.
  orderIds = ['snxfirst', 'snxf937cc4db54940c289ffaa2929067878']
  payments = { snxfirst: [paid(10)], snxf937cc4db54940c289ffaa2929067878: [paid(25)] }
  refunds = { snxfirst: [], snxf937cc4db54940c289ffaa2929067878: [] }
  await refund(deps(), shop, request({ amount: { cents: 3500, currency: 'INR' } }))
  const byOrder = Object.fromEntries(created.map((c) => [c.orderId, c.body.refund_id]))
  assert.equal(byOrder['snxf937cc4db54940c289ffaa2929067878'], refundIdFor(REFUND_SESSION))
  assert.equal(byOrder['snxfirst'], refundIdForOrder(REFUND_SESSION, 'snxfirst'))
})

test('the plain id follows the named order even when it is allocated second', async () => {
  // Position must not decide it: swap which order has capacity to spend, and the same order still gets the plain id.
  orderIds = ['snxfirst', 'snxf937cc4db54940c289ffaa2929067878']
  payments = { snxfirst: [paid(30)], snxf937cc4db54940c289ffaa2929067878: [paid(5)] }
  refunds = { snxfirst: [], snxf937cc4db54940c289ffaa2929067878: [] }
  await refund(deps(), shop, request({ amount: { cents: 3500, currency: 'INR' } }))
  const byOrder = Object.fromEntries(created.map((c) => [c.orderId, c.body.refund_id]))
  assert.equal(byOrder['snxf937cc4db54940c289ffaa2929067878'], refundIdFor(REFUND_SESSION))
})

test('a refund that fits in the first order does not touch the second', async () => {
  orderIds = ['snxfirst', 'snxsecond']
  payments = { snxfirst: [paid(10)], snxsecond: [paid(25)] }
  refunds = { snxfirst: [], snxsecond: [] }
  await refund(deps(), shop, request({ amount: { cents: 900, currency: 'INR' } }))
  assert.deepEqual(
    created.map((c) => c.orderId),
    ['snxfirst'],
  )
})

test('a duplicate refund answer is fetched and reused, not treated as a failure', async () => {
  // Capacity must exist before the call: the app checks the cap first, then discovers the duplicate on create
  conflictOnCreate = true
  let listed = 0
  const duplicate = deps({
    async clientFor() {
      return {
        async listPayments() {
          return [paid(41)]
        },
        async listRefunds() {
          listed++
          // The first read (the cap) sees nothing; the second (after the 409) finds the earlier refund
          return listed === 1 ? [] : [refunded(41, 'SUCCESS', refundIdFor(REFUND_SESSION))]
        },
        async createRefund() {
          throw new CashfreeError(409, 'refund_id_already_exists', 'invalid_request_error', 'dup')
        },
      } as never
    },
  })
  await refund(duplicate, shop, request())
  assert.equal(outcomes.length, 1)
  assert.match(outcomes[0]!, /^resolve:/)
})

test('PENDING leaves the session pending and the injected scheduler re-checks it', async () => {
  createReply = { ...refunded(41, 'PENDING'), cf_refund_id: '9001', refund_id: refundIdFor(REFUND_SESSION) }
  await refund(deps(), shop, request())
  assert.deepEqual(outcomes, [], 'a pending refund is not a settled one')
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0]!.delay, 60_000)

  refunds.snxf937cc4db54940c289ffaa2929067878 = [refunded(41, 'SUCCESS', refundIdFor(REFUND_SESSION))]
  await scheduled[0]!.run()
  // The re-check reads the refund from Cashfree, so the external id is the one Cashfree reports for it
  assert.deepEqual(outcomes, [`resolve:${REFUND_SESSION}:11325632`])
})

test('PENDING then CANCELLED rejects the session', async () => {
  createReply = { ...refunded(41, 'PENDING'), refund_id: refundIdFor(REFUND_SESSION) }
  await refund(deps(), shop, request())
  assert.deepEqual(outcomes, [])
  refunds.snxf937cc4db54940c289ffaa2929067878 = [refunded(41, 'CANCELLED', refundIdFor(REFUND_SESSION))]
  await scheduled[0]!.run()
  assert.equal(outcomes.length, 1)
  assert.match(outcomes[0]!, /^reject:/)
  assert.match(outcomes[0]!, /CANCELLED/)
})

test('ONHOLD is re-checked, because Cashfree never sends a webhook for it', async () => {
  createReply = { ...refunded(41, 'ONHOLD'), refund_id: refundIdFor(REFUND_SESSION) }
  await refund(deps(), shop, request())
  assert.deepEqual(outcomes, [])
  refunds.snxf937cc4db54940c289ffaa2929067878 = [refunded(41, 'SUCCESS', refundIdFor(REFUND_SESSION))]
  await scheduled[0]!.run()
  assert.match(outcomes[0]!, /^resolve:/)
})

test('a timeout whose refund does exist is reported by its status, not as a failure', async () => {
  // Cashfree took the refund but the answer was lost. Capacity must exist before the call, and the lookup after the
  // timeout is what proves the refund exists.
  createError = new CashfreeError(0, 'network_error', 'api_connection_error', 'timeout')
  let listed = 0
  const lost = deps({
    async clientFor() {
      return {
        async listPayments() {
          return [paid(41)]
        },
        async listRefunds() {
          listed++
          // The first read is the cap check; the second is the lookup after the timeout
          return listed === 1 ? [] : [refunded(41, 'SUCCESS', refundIdFor(REFUND_SESSION))]
        },
        async createRefund() {
          throw new CashfreeError(0, 'network_error', 'api_connection_error', 'timeout')
        },
      } as never
    },
  })
  await refund(lost, shop, request())
  assert.deepEqual(outcomes, [`resolve:${REFUND_SESSION}:11325632`])
})

test('a timeout whose refund does not exist rejects the session', async () => {
  createError = new CashfreeError(0, 'network_error', 'api_connection_error', 'timeout')
  refunds.snxf937cc4db54940c289ffaa2929067878 = []
  await refund(deps(), shop, request())
  assert.equal(outcomes.length, 1)
  assert.match(outcomes[0]!, /^reject:/)
  assert.match(outcomes[0]!, /could not be reached/)
})

test('a refund rejected by Cashfree rejects with a sentence, not its raw description', async () => {
  createError = new CashfreeError(400, 'refund_amount_invalid', 'invalid_request_error', 'INTERNAL SQL DETAIL')
  await refund(deps(), shop, request())
  assert.equal(outcomes.length, 1)
  assert.match(outcomes[0]!, /^reject:/)
  assert.doesNotMatch(outcomes[0]!, /SQL/)
})

test('a refund that cannot read Cashfree is not reported as failed', async () => {
  // Cashfree being unreadable says nothing about whether a refund happened. Telling staff it failed invites a
  // second refund, and the buyer is repaid twice. The session stays pending and the re-check tries again.
  const unreadable = deps({
    async clientFor() {
      return {
        async listPayments() {
          throw new CashfreeError(0, 'network_error', 'api_connection_error', 'timeout')
        },
        async listRefunds() {
          throw new CashfreeError(0, 'network_error', 'api_connection_error', 'timeout')
        },
        async createRefund() {
          throw new Error('should not be reached: nothing is issued without knowing the capacity')
        },
      } as never
    },
  })
  await refund(unreadable, shop, request())
  assert.deepEqual(outcomes, [], 'no outcome is claimed while Cashfree could not be read')
  assert.equal(created.length, 0, 'no refund is issued on an unread capacity')
  assert.equal(scheduled.length, 1, 'it is re-checked instead of being called a failure')
})

test('a null payment.sessionId still refunds from the index rather than deriving an empty order id', async () => {
  await refund(deps(), shop, request({ payment: { sessionId: null, externalId: '123' } }))
  assert.equal(created.length, 1)
})

test('no provider orders at all is refused with a message that says where to refund', async () => {
  orderIds = []
  await refund(deps(), shop, request())
  assert.equal(created.length, 0)
  assert.match(outcomes[0]!, /Cashfree dashboard/)
})

test('a partly settled refund rejects and names exactly what settled', async () => {
  orderIds = ['snxfirst', 'snxsecond']
  payments = { snxfirst: [paid(10)], snxsecond: [paid(25)] }
  refunds = { snxfirst: [], snxsecond: [] }
  let call = 0
  const partial = deps({
    async clientFor() {
      return {
        async listPayments(orderId: string) {
          return payments[orderId] ?? []
        },
        async listRefunds(orderId: string) {
          return refunds[orderId] ?? []
        },
        async createRefund(orderId: string, body: Record<string, unknown>) {
          created.push({ orderId, body })
          call++
          // The first order settles, the second is refused
          if (call === 1) return { ...refunded(10), cf_refund_id: '1', order_id: orderId }
          return { ...refunded(25, 'REJECTED'), cf_refund_id: '2', order_id: orderId }
        },
      } as never
    },
  })
  await refund(partial, shop, request({ amount: { cents: 3500, currency: 'INR' } }))
  assert.equal(outcomes.length, 1)
  assert.match(outcomes[0]!, /^reject:/)
  assert.match(outcomes[0]!, /Part of this refund settled/)
  assert.match(outcomes[0]!, /₹10\.00/)
  assert.match(outcomes[0]!, /Cashfree dashboard/)
})

test('a session already resolved is not reported as a failure again', async () => {
  const closed = {
    ...shop,
    payments: {
      async resolve() {},
      async reject() {
        throw Object.assign(new Error('This session was already resolved'), { status: 409 })
      },
      async attemptFailed() {},
      async configure() {},
    },
  } as unknown as ShopContext
  createReply = { ...refunded(41, 'CANCELLED'), refund_id: refundIdFor(REFUND_SESSION) }
  // Must not throw: a terminal failure after a resolve is ShopNex's own answer
  await refund(deps(), closed, request())
})

test('capacity across two orders adds up, so a full refund of both is allowed', async () => {
  orderIds = ['snxfirst', 'snxsecond']
  payments = { snxfirst: [paid(10)], snxsecond: [paid(25)] }
  refunds = { snxfirst: [refunded(2)], snxsecond: [] }
  await refund(deps(), shop, request({ amount: { cents: 3300, currency: 'INR' } }))
  assert.deepEqual(
    created.map((c) => c.body.refund_amount),
    ['8.00', '25.00'],
  )
})
