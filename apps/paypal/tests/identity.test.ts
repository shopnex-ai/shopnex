import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { invoiceId, paymentRef, readRef, refundRef } from '../src/identity'
import { readReturn, signReturn } from '../src/tokens'

describe('references', () => {
  test('a payment reference carries the shop, the session and the exact amount', () => {
    const custom = paymentRef('shop_1', 'ps_1', 1250, 'usd')
    assert.deepEqual(readRef(custom), { shopId: 'shop_1', sessionId: 'ps_1', value: '12.50', currency: 'USD' })
    assert.ok(custom.length <= 255)
  })

  test('a refund reference carries the shop and the refund session, and fits PayPal’s 127', () => {
    const custom = refundRef('11111111-2222-3333-4444-555555555555', '66666666-7777-8888-9999-000000000000')
    assert.deepEqual(readRef(custom), {
      shopId: '11111111-2222-3333-4444-555555555555',
      sessionId: '66666666-7777-8888-9999-000000000000',
    })
    assert.ok(custom.length <= 127)
  })

  test('something that is not ours reads as null', () => {
    for (const other of [
      undefined,
      '',
      'order-1042',
      'xyz|shop|ps',
      'snx|shop',
      'snx|shop|ps|12.50',
      'snx|a|b|1|USD|extra',
    ]) {
      assert.equal(readRef(other), null, String(other))
    }
  })

  test('the invoice id is readable, stable per order and different across shops', async () => {
    const a = await invoiceId('shop_1', 'order_1', 1042)
    assert.match(a, /^SNX-1042-[0-9a-f]{8}$/)
    assert.equal(await invoiceId('shop_1', 'order_1', 1042), a)
    assert.notEqual(await invoiceId('shop_2', 'order_1', 1042), a)
  })
})

describe('return tokens', () => {
  const key = 'snxk_test_key'
  const claims = { i: 'https://shop.example.com', s: 'shop_1', p: 'ps_1', r: 'https://shop.example.com/orders/1' }

  test('a token reads back what was signed', () => {
    assert.deepEqual(readReturn(key, signReturn(key, claims)), claims)
  })

  test('a token with another key, an altered body or a bad shape is refused', () => {
    const token = signReturn(key, claims)
    assert.equal(readReturn('snxk_other', token), null)
    const [, mac] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ ...claims, r: 'https://evil.example/' })).toString('base64url')
    assert.equal(readReturn(key, `${forged}.${mac}`), null)
    assert.equal(readReturn(key, 'nonsense'), null)
    assert.equal(readReturn(key, `${token}.extra`), null)
    assert.equal(readReturn(key, ''), null)
  })
})
