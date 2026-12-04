// The two tokens this app signs: the pay page's, and the shop's in a webhook URL.
import assert from 'node:assert/strict'
import { createHmac, hkdfSync } from 'node:crypto'
import { test } from 'node:test'
import { purposeKey, readPayToken, readShopToken, sealPayToken, sealShopToken, type PayPayload } from '../src/tokens'

const KEY = purposeKey('snxk_test_app_key_for_the_unit_tests_only', 'pay')
const OTHER = purposeKey('snxk_a_different_app_key', 'pay')
const WEBHOOK_KEY = purposeKey('snxk_test_app_key_for_the_unit_tests_only', 'webhook')

const payload = (patch: Partial<PayPayload> = {}): PayPayload => ({
  paymentSessionId: 'session_a1VXIPJo8',
  environment: 'sandbox',
  orderNumber: 1042,
  amountCents: 123450,
  currency: 'INR',
  returnUrl: 'https://shop.example/checkout/thanks',
  expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
  ...patch,
})

// --- the pay token ---

test('a token round-trips', () => {
  // One payload, sealed and read back: two calls to payload() are a millisecond apart, which is a different value
  const value = payload()
  assert.deepEqual(readPayToken(sealPayToken(value, KEY), KEY), value)
})

test('a tampered token is refused', () => {
  const token = sealPayToken(payload(), KEY)
  const [body, signature] = token.split('.')
  const tampered = `${body!.slice(0, -1)}${body!.at(-1) === 'A' ? 'B' : 'A'}.${signature}`
  assert.equal(readPayToken(tampered, KEY), null)
})

test('a token whose signature was edited is refused', () => {
  const token = sealPayToken(payload(), KEY)
  const [body] = token.split('.')
  assert.equal(readPayToken(`${body}.${'A'.repeat(43)}`, KEY), null)
})

test('a token signed with another key is refused', () => {
  assert.equal(readPayToken(sealPayToken(payload(), OTHER), KEY), null)
})

test('a token survives a new process with the same app key', () => {
  // The old app sealed with a random per-process key, so a deploy broke every live checkout
  const value = payload()
  const token = sealPayToken(value, purposeKey('snxk_production_app_key', 'pay'))
  assert.deepEqual(readPayToken(token, purposeKey('snxk_production_app_key', 'pay')), value)
})

test('a token past its expiry is refused', () => {
  const now = Date.now()
  const token = sealPayToken(payload({ expiresAt: new Date(now - 1_000).toISOString() }), KEY)
  assert.equal(readPayToken(token, KEY, now), null)
})

test('a token inside its expiry is accepted', () => {
  const now = Date.now()
  const token = sealPayToken(payload({ expiresAt: new Date(now + 60_000).toISOString() }), KEY)
  assert.notEqual(readPayToken(token, KEY, now), null)
})

test('a malformed token is refused rather than throwing', () => {
  for (const bad of ['', '.', 'not-a-token', 'a.b.c', '.onlysig']) {
    assert.equal(readPayToken(bad, KEY), null, JSON.stringify(bad))
  }
})

test('a signed token carrying the wrong shape is refused', () => {
  // A signature proves who made it, not that it is a payload
  const wrong = Buffer.from(JSON.stringify({ orderNumber: 'ten' }), 'utf8').toString('base64url')
  const signature = createHmac('sha256', KEY).update(wrong).digest('base64url')
  assert.equal(readPayToken(`${wrong}.${signature}`, KEY), null)
})

test('a return URL that is not http(s) is refused', () => {
  // The page follows this address, so a signed token must not be able to send a buyer to `javascript:`
  const wrong = Buffer.from(JSON.stringify({ ...payload(), returnUrl: 'javascript:alert(1)' }), 'utf8').toString(
    'base64url',
  )
  const signature = createHmac('sha256', KEY).update(wrong).digest('base64url')
  assert.equal(readPayToken(`${wrong}.${signature}`, KEY), null)
})

test('the pay key is not the secret-sealing key, and is not the webhook key', () => {
  const pay = purposeKey('snxk_same_secret', 'pay')
  const webhook = purposeKey('snxk_same_secret', 'webhook')
  const sealing = Buffer.from(
    hkdfSync('sha256', Buffer.from('snxk_same_secret'), Buffer.alloc(0), 'shopnex-app-data-v1', 32),
  )
  assert.equal(new Set([pay.toString('hex'), webhook.toString('hex'), sealing.toString('hex')]).size, 3)
})

// --- the shop token ---

test('a shop token round-trips', () => {
  const token = sealShopToken({ instance: 'https://shop.example', shopId: 'shop_1' }, WEBHOOK_KEY)
  assert.deepEqual(readShopToken(token, WEBHOOK_KEY), { instance: 'https://shop.example', shopId: 'shop_1' })
})

test('a forged shop token is refused before it can name a host', () => {
  // An unsigned token used to let anyone make the app do a token exchange against 169.254.169.254
  const forgedBody = Buffer.from(JSON.stringify({ i: 'http://169.254.169.254', s: 'x' })).toString('base64url')
  const signature = createHmac('sha256', WEBHOOK_KEY).update(forgedBody).digest('base64url')
  assert.equal(readShopToken(`${forgedBody}.${signature}`, purposeKey('another_key', 'webhook')), null)
})

test('a shop token signed with the pay key is not a shop token', () => {
  const token = sealShopToken({ instance: 'https://shop.example', shopId: 'shop_1' }, KEY)
  assert.equal(readShopToken(token, WEBHOOK_KEY), null)
})

test('a shop token naming something that is not an http origin is refused', () => {
  for (const instance of ['file:///etc/passwd', 'not a url', '169.254.169.254', 'ftp://x']) {
    const body = Buffer.from(JSON.stringify({ i: instance, s: 'shop_1' })).toString('base64url')
    const signature = createHmac('sha256', WEBHOOK_KEY).update(body).digest('base64url')
    assert.equal(readShopToken(`${body}.${signature}`, WEBHOOK_KEY), null, instance)
  }
})

test('a shop token is short enough for a notify_url inside Cashfree’s limit', () => {
  const token = sealShopToken({ instance: 'https://shop.example.com', shopId: 'a1b2c3d4e5f6g7h8' }, WEBHOOK_KEY)
  const url = `https://cashfree.shop.example.com/cashfree/webhook?t=${token}`
  // Cashfree documents return_url as at most 250 characters; notify_url is not given a limit, but staying under the
  // same figure keeps the URL well inside any proxy or provider limit.
  assert.ok(url.length < 250, `the webhook URL is ${url.length} characters`)
  assert.ok(!url.includes('%'), 'nothing is percent-encoded: Cashfree rejects a URL that contains an encoded scheme')
})
