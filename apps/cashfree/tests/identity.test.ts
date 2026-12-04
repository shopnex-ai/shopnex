// Provider ids: deterministic, legal for Cashfree, and readable back where that matters.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cashfreeOrderId, idempotencyKey, refundIdFor, refundIdForOrder, sessionIdFromRefundId } from '../src/identity'

const SESSION = 'f937cc4d-b549-40c2-89ff-aa2929067878'

test('the order id is deterministic, legal and lossless', () => {
  const id = cashfreeOrderId(SESSION)
  assert.equal(id, 'snxf937cc4db54940c289ffaa2929067878')
  assert.equal(id.length, 35)
  assert.match(id, /^[A-Za-z0-9_-]{3,45}$/)
  assert.equal(cashfreeOrderId(SESSION), id)
})

test('two session ids differing in the middle never collide', () => {
  // The discarded implementation kept the first 22 and last 4 characters, dropping 24 bits of a UUID and
  // colliding after a few thousand sessions. Keeping the whole id is what makes this pass.
  const a = cashfreeOrderId('8ddd1100-0000-4000-8000-000000009999')
  const b = cashfreeOrderId('8ddd1100-0000-4000-8000-00ffffff9999')
  assert.notEqual(a, b)
})

test('different sessions never share an order id', () => {
  const ids = new Set<string>()
  for (let i = 0; i < 500; i++) ids.add(cashfreeOrderId(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`))
  assert.equal(ids.size, 500)
})

test('the first refund id is the session id and inverts back', () => {
  const refund = refundIdFor(SESSION)
  assert.equal(refund, 'f937cc4db54940c289ffaa2929067878')
  assert.match(refund, /^[A-Za-z0-9]{3,40}$/)
  assert.equal(sessionIdFromRefundId(refund), SESSION)
})

test('a fan-out refund id is legal, distinct, and does not pretend to invert', () => {
  const second = refundIdForOrder(SESSION, 'snxsecond')
  const third = refundIdForOrder(SESSION, 'snxthird')
  assert.match(second, /^[A-Za-z0-9]{3,40}$/)
  assert.match(third, /^[A-Za-z0-9]{3,40}$/)
  assert.equal(new Set([refundIdFor(SESSION), second, third]).size, 3)
  assert.equal(sessionIdFromRefundId(second), null)
})

test('an uppercase refund id from a provider is still read back', () => {
  assert.equal(sessionIdFromRefundId('F937CC4DB54940C289FFAA2929067878'), SESSION)
})

test('an id that is not a session id reads as null rather than a guess', () => {
  assert.equal(sessionIdFromRefundId('refund_sampleorder0413'), null)
  assert.equal(sessionIdFromRefundId(''), null)
  assert.equal(sessionIdFromRefundId('f937cc4db54940c289ffaa292906787'), null)
})

test('a session id with no hex characters is refused instead of producing a bad id', () => {
  assert.throws(() => refundIdFor('not-a-uuid'), /32-character session id/)
})

test('the same provider order always gets the same refund id, whatever the allocation order', () => {
  // The id must not depend on a position in the candidate list: if the set changes between two attempts on the same
  // refund, a positional id would name a different refund for the same order and Cashfree would create a second one.
  const a = refundIdForOrder(SESSION, 'snxalpha')
  const b = refundIdForOrder(SESSION, 'snxbeta')
  assert.equal(refundIdForOrder(SESSION, 'snxalpha'), a)
  assert.notEqual(a, b)
  assert.equal(refundIdForOrder(SESSION, 'snxbeta'), b)
})

test('idempotency keys are UUID-shaped and stable', () => {
  const key = idempotencyKey('order', SESSION)
  assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(key, idempotencyKey('order', SESSION))
})

test('an order key and a refund key for the same session differ', () => {
  assert.notEqual(idempotencyKey('order', SESSION), idempotencyKey('refund', SESSION))
})

test('two different operations never share an idempotency key', () => {
  const keys = new Set([
    idempotencyKey('order', SESSION),
    idempotencyKey('refund', SESSION),
    idempotencyKey('order', `${SESSION}x`),
  ])
  assert.equal(keys.size, 3)
})
