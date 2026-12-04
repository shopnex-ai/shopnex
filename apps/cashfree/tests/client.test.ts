// The provider client: what it sends, what it refuses to guess, and how a webhook is proven.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { beforeEach, mock, test } from 'node:test'
import {
  API_VERSION,
  CashfreeError,
  cashfreeClient,
  friendlyError,
  readAmountFromBody,
  verifyWebhook,
  type Credentials,
} from '../src/client'

const sandbox: Credentials = { environment: 'sandbox', clientId: 'test-id', clientSecret: 'test-secret' }
const production: Credentials = { ...sandbox, environment: 'production' }

type Call = { url: string; init: RequestInit & { headers: Record<string, string> } }
let calls: Call[] = []
let reply: { status: number; body?: unknown; text?: string }

/** Replaces fetch for one test: records the call and answers what the test asked for */
function serveFetch() {
  mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init as Call['init'] })
    const body = reply.text ?? JSON.stringify(reply.body ?? {})
    return new Response(body, { status: reply.status, headers: { 'content-type': 'application/json' } })
  })
}

beforeEach(() => {
  calls = []
  reply = { status: 200, body: {} }
  mock.restoreAll()
  serveFetch()
})

const client = cashfreeClient(sandbox)

test('every request carries the three auth headers, the pinned version and a JSON body', async () => {
  reply = { status: 200, body: { order_id: 'snxabc', payment_session_id: 'session_1' } }
  await client.createOrder({ order_id: 'snxabc', order_amount: '1.00', order_currency: 'INR' })
  const [call] = calls
  assert.ok(call, 'the request was made')
  assert.equal(call.url, 'https://sandbox.cashfree.com/pg/orders')
  assert.equal(call.init.method, 'POST')
  assert.equal(call.init.headers['x-api-version'], API_VERSION)
  assert.equal(call.init.headers['x-client-id'], 'test-id')
  assert.equal(call.init.headers['x-client-secret'], 'test-secret')
  assert.equal(call.init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(String(call.init.body)), {
    order_id: 'snxabc',
    order_amount: '1.00',
    order_currency: 'INR',
  })
})

test('production uses the production host and the same contract', async () => {
  await cashfreeClient(production).fetchOrder('snxabc')
  assert.equal(calls[0]!.url, 'https://api.cashfree.com/pg/orders/snxabc')
  assert.equal(calls[0]!.init.headers['x-api-version'], API_VERSION)
})

test('terminating an order sends TERMINATED, not TERMINATION_REQUESTED', async () => {
  // Cashfree answers 400 `order_status : should be TERMINATED. Value received: TERMINATION_REQUESTED` for the
  // state it reports back. Asserting the call alone would miss this; the body is what Cashfree reads.
  await client.terminateOrder('snxabc')
  assert.equal(calls[0]!.init.method, 'PATCH')
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { order_status: 'TERMINATED' })
})

test('a write sends x-idempotency-key when given one, and omits it otherwise', async () => {
  // Verified live: the same key with the same body replays Cashfree's answer (`x-idempotency-replayed: true`)
  // rather than answering 409. Without a test the header can silently disappear, which is how idempotencyKey()
  // was dead code before.
  await client.createOrder({ order_id: 'snxabc' }, '1c2d4b27-9e94-45b5-9f21-c7028f852db9')
  assert.equal(calls[0]!.init.headers['x-idempotency-key'], '1c2d4b27-9e94-45b5-9f21-c7028f852db9')

  calls = []
  await client.fetchOrder('snxabc')
  assert.equal('x-idempotency-key' in calls[0]!.init.headers, false, 'a read has nothing to replay')

  calls = []
  await client.createOrder({ order_id: 'snxabc' })
  assert.equal('x-idempotency-key' in calls[0]!.init.headers, false, 'a caller that passes no key sends none')
})

test('an order id is path-escaped so it cannot change the URL', async () => {
  await client.fetchOrder('snx/../admin')
  assert.equal(calls[0]!.url, 'https://sandbox.cashfree.com/pg/orders/snx%2F..%2Fadmin')
})

test('an error answer becomes a CashfreeError with its code and type', async () => {
  reply = { status: 409, body: { code: 'order_already_exists', type: 'invalid_request_error', message: 'dup' } }
  await assert.rejects(
    () => client.createOrder({}),
    (error: unknown) => {
      assert.ok(error instanceof CashfreeError)
      assert.equal(error.status, 409)
      assert.equal(error.code, 'order_already_exists')
      assert.equal(error.type, 'invalid_request_error')
      return true
    },
  )
})

test('a network failure is distinguishable from a refusal', async () => {
  mock.restoreAll()
  mock.method(globalThis, 'fetch', async () => {
    throw new DOMException('The operation timed out', 'TimeoutError')
  })
  await assert.rejects(
    () => client.fetchOrder('snxabc'),
    (error: unknown) => {
      assert.ok(error instanceof CashfreeError)
      assert.equal(error.status, 0)
      assert.equal(error.code, 'network_error')
      return true
    },
  )
})

test('an amount is read from the raw body as text, without a float', () => {
  const body = JSON.stringify({ data: { order: { order_amount: 12.34 } } })
  assert.equal(readAmountFromBody(body, 'order_amount'), '12.34')
  assert.equal(readAmountFromBody('{"order_amount":170}', 'order_amount'), '170')
  assert.equal(readAmountFromBody('{"order_amount":170.00}', 'order_amount'), '170.00')
  assert.equal(readAmountFromBody('{"payment_amount":900.5}', 'payment_amount'), '900.5')
})

test('a body without the field reads as null rather than a wrong amount', () => {
  assert.equal(readAmountFromBody('{"order_amount":null}', 'order_amount'), null)
  assert.equal(readAmountFromBody('{"payment_amount":900}', 'order_amount'), null)
  assert.equal(readAmountFromBody('', 'order_amount'), null)
})

test('a field named like another cannot be mistaken for it', () => {
  // payment_amount must not be read as order_amount by a sloppy substring match
  const body = '{"payment_amount":900,"order_amount":1000}'
  assert.equal(readAmountFromBody(body, 'order_amount'), '1000')
  assert.equal(readAmountFromBody(body, 'payment_amount'), '900')
})

const sign = (timestamp: string, body: string, secret = 'secret') =>
  createHmac('sha256', secret)
    .update(timestamp + body)
    .digest('base64')

test('a webhook signature is HMAC over the timestamp and the exact body', () => {
  const body = '{"a":1}'
  const timestamp = '1700000000000'
  const now = Number(timestamp)
  assert.equal(verifyWebhook({ body, signature: sign(timestamp, body), timestamp, secret: 'secret', now }), true)
  // One byte different and the signature no longer matches: this is why the raw body is used
  assert.equal(
    verifyWebhook({ body: `${body} `, signature: sign(timestamp, body), timestamp, secret: 'secret', now }),
    false,
  )
  assert.equal(
    verifyWebhook({ body, signature: sign(timestamp, body, 'other'), timestamp, secret: 'secret', now }),
    false,
  )
})

test('missing headers are refused, never treated as unsigned', () => {
  const body = '{"a":1}'
  assert.equal(verifyWebhook({ body, signature: undefined, timestamp: '1700000000000', secret: 'secret' }), false)
  assert.equal(
    verifyWebhook({ body, signature: sign('1700000000000', body), timestamp: undefined, secret: 'secret' }),
    false,
  )
  assert.equal(verifyWebhook({ body, signature: '', timestamp: '', secret: 'secret' }), false)
})

test('a webhook older than an hour is refused, and one 45 minutes old is accepted', () => {
  const body = '{"a":1}'
  const now = 1_800_000_000_000
  const old = String(now - 90 * 60_000)
  const late = String(now - 45 * 60_000)
  assert.equal(verifyWebhook({ body, signature: sign(old, body), timestamp: old, secret: 'secret', now }), false)
  assert.equal(verifyWebhook({ body, signature: sign(late, body), timestamp: late, secret: 'secret', now }), true)
})

test('a timestamp far in the future is refused', () => {
  const body = '{"a":1}'
  const now = 1_800_000_000_000
  const future = String(now + 30 * 60_000)
  assert.equal(verifyWebhook({ body, signature: sign(future, body), timestamp: future, secret: 'secret', now }), false)
})

test('keys are accepted only on a genuine order_not_found answer', async () => {
  reply = { status: 400, body: { code: 'order_not_found', type: 'invalid_request_error' } }
  assert.deepEqual(await client.checkCredentials(), { ok: true })

  reply = { status: 404, body: { code: 'order_get_not_found', type: 'invalid_request_error' } }
  assert.deepEqual(await client.checkCredentials(), { ok: true })

  reply = { status: 401, body: { code: 'authentication_error', type: 'authentication_error' } }
  assert.deepEqual(await client.checkCredentials(), { ok: false, reason: 'rejected' })

  reply = { status: 403, body: { code: 'authentication_error' } }
  assert.deepEqual(await client.checkCredentials(), { ok: false, reason: 'rejected' })

  // The discarded app counted any non-401 answer as "the keys work", so a broken gateway marked a shop ready
  reply = { status: 500, body: { code: 'internal_error' } }
  assert.deepEqual(await client.checkCredentials(), { ok: false, reason: 'unreachable' })

  reply = { status: 429, body: { code: 'request_failed', type: 'rate_limit_error' } }
  assert.deepEqual(await client.checkCredentials(), { ok: false, reason: 'unreachable' })

  reply = { status: 404, body: { code: 'request_failed' } }
  assert.deepEqual(await client.checkCredentials(), { ok: false, reason: 'unreachable' })
})

test('a gateway that cannot be reached is not "the keys are good"', async () => {
  mock.restoreAll()
  mock.method(globalThis, 'fetch', async () => {
    throw new DOMException('The operation timed out', 'TimeoutError')
  })
  assert.deepEqual(await client.checkCredentials(), { ok: false, reason: 'unreachable' })
})

test('a failure is explained without leaking the gateway’s own words', () => {
  assert.match(friendlyError(new CashfreeError(0, 'network_error', 'x', 'boom')), /could not be reached/)
  assert.match(friendlyError(new CashfreeError(401, 'authentication_error', 'x', 'bad key')), /keys/)
  assert.match(friendlyError(new CashfreeError(429, 'request_failed', 'x', 'slow down')), /busy/)
  assert.match(friendlyError(new CashfreeError(400, 'order_amount_invalid', 'x', 'nope')), /amount/)
  // The raw description does not reach the buyer
  assert.doesNotMatch(friendlyError(new CashfreeError(400, 'request_failed', 'x', 'INTERNAL SQL ERROR')), /SQL/)
})
