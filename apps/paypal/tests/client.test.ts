import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { API, PayPalError, createClient } from '../src/client'
import { CREDS, fakePayPal } from './fake'

describe('the PayPal client', () => {
  test('asks for an access token once and reuses it', async () => {
    const pp = fakePayPal()
    await pp.client.getOrder('x').catch(() => {})
    await pp.client.getOrder('y').catch(() => {})
    assert.equal(pp.state.tokensIssued, 1)
    assert.equal(pp.state.calls.at(-1)!.headers.authorization, 'Bearer tok_1')
  })

  test('sandbox and live talk to different hosts', () => {
    assert.match(API.sandbox, /sandbox/)
    assert.doesNotMatch(API.live, /sandbox/)
  })

  test('rejected keys are named, not a bare failure', async () => {
    const pp = fakePayPal()
    pp.state.authRejected = true
    await assert.rejects(
      pp.client.check(),
      (e: unknown) => e instanceof PayPalError && /Client Authentication failed/.test(e.message),
    )
  })

  test('a PayPal error carries its name, status and first issue', async () => {
    const pp = fakePayPal()
    pp.state.refundError = {
      status: 422,
      name: 'UNPROCESSABLE_ENTITY',
      issue: 'REFUND_AMOUNT_EXCEEDED',
      description: 'too much',
    }
    await assert.rejects(
      pp.client.refundCapture('CAP_1', {}, 'r1'),
      (e: unknown) =>
        e instanceof PayPalError &&
        e.status === 422 &&
        e.name === 'UNPROCESSABLE_ENTITY' &&
        e.issue === 'REFUND_AMOUNT_EXCEEDED' &&
        e.message === 'too much',
    )
  })

  test('a token PayPal revoked early is replaced once and the call repeated', async () => {
    const pp = fakePayPal()
    let first = true
    const flaky = ((url: string | URL | Request, init?: RequestInit) => {
      if (first && String(url).includes('/v2/checkout/orders/')) {
        first = false
        return Promise.resolve(new Response('{}', { status: 401 }))
      }
      return pp.fetcher(url, init)
    }) as typeof fetch
    const client = createClient(CREDS, flaky)
    await client.getOrder('x').catch(() => {})
    assert.equal(pp.state.tokensIssued, 2)
  })
})
