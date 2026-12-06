// Store policies: written from the shop's settings, one per handle, and a page the shop wrote at that handle takes its place.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { POLICIES, generate, type PolicyShop } from '../src/policies'

const { db, pageService, SHOP } = fx

before(fx.prepareDatabase)
beforeEach(fx.cleanup)
after(fx.cleanup)

const shop = (patch: Partial<PolicyShop> = {}): PolicyShop => ({
  id: 'shop-1',
  name: 'Linen & Co',
  language: 'en',
  legalName: null,
  businessAddress: null,
  taxId: null,
  supportEmail: null,
  returnWindowDays: null,
  shipToCountries: [],
  cookieBanner: false,
  customerAccounts: true,
  hiddenPolicies: [],
  createdAt: new Date('2026-01-01T00:00:00Z'),
  ...patch,
})

describe('the five policies', () => {
  test('a shop with nothing set up still gets all five, and none has a placeholder in it', () => {
    for (const { handle } of POLICIES) {
      const page = generate(shop(), handle)
      assert.ok(page, handle)
      assert.ok(page.bodyHtml.length > 40, handle)
      assert.doesNotMatch(page.bodyHtml, /\[[^\]]+\]|undefined|null/, handle)
    }
  })

  test('anything else at a handle is not a policy', () => {
    assert.equal(generate(shop(), 'about-us'), null)
  })

  test('a policy the shop switched off is gone, the others stay', () => {
    const s = shop({ hiddenPolicies: ['privacy-policy'] })
    assert.equal(generate(s, 'privacy-policy'), null)
    assert.ok(generate(s, 'refund-policy'))
  })

  test('the id is the same every time, and differs between shops and policies', () => {
    const a = generate(shop(), 'refund-policy')!
    assert.equal(generate(shop(), 'refund-policy')!.id, a.id)
    assert.notEqual(generate(shop({ id: 'shop-2' }), 'refund-policy')!.id, a.id)
    assert.notEqual(generate(shop(), 'privacy-policy')!.id, a.id)
    assert.match(a.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

describe('what the texts say follows the settings', () => {
  test('the refund policy promises a return window only when the shop set one', () => {
    assert.doesNotMatch(generate(shop(), 'refund-policy')!.bodyHtml, /within \d+ days/)
    assert.match(generate(shop({ returnWindowDays: 14 }), 'refund-policy')!.bodyHtml, /within 14 days/)
  })

  test('the support email is a link where there is one, and the line is left out where there is not', () => {
    const withEmail = generate(shop({ supportEmail: 'help@linen.test' }), 'contact-information')!.bodyHtml
    assert.match(withEmail, /mailto:help@linen\.test/)
    assert.doesNotMatch(generate(shop(), 'contact-information')!.bodyHtml, /mailto:/)
  })

  test('the contact page shows the legal name, the address and the tax number', () => {
    const html = generate(
      shop({ legalName: 'Linen GmbH', businessAddress: 'Example Street 1\n10115 Berlin', taxId: 'DE123456789' }),
      'contact-information',
    )!.bodyHtml
    assert.match(html, /Linen GmbH/)
    assert.match(html, /Example Street 1<br>10115 Berlin/)
    assert.match(html, /DE123456789/)
  })

  test('the shipping policy names the countries the shop ships to', () => {
    assert.match(generate(shop({ shipToCountries: ['DE', 'FR'] }), 'shipping-policy')!.bodyHtml, /Germany, France/)
    assert.match(generate(shop(), 'shipping-policy')!.bodyHtml, /addresses you can choose at checkout/)
  })

  test('the privacy policy follows the cookie banner and customer accounts', () => {
    const on = generate(shop({ cookieBanner: true }), 'privacy-policy')!.bodyHtml
    assert.match(on, /after you agree in the cookie banner/)
    assert.doesNotMatch(generate(shop(), 'privacy-policy')!.bodyHtml, /cookie banner/)
    assert.match(generate(shop(), 'privacy-policy')!.bodyHtml, /create an account/)
    assert.doesNotMatch(generate(shop({ customerAccounts: false }), 'privacy-policy')!.bodyHtml, /create an account/)
  })

  test('the privacy policy names the payments apps the shop takes payment through, once each', () => {
    const named = generate(shop(), 'privacy-policy', { paymentGateways: ['stripe', 'paypal', 'stripe'] })!.bodyHtml
    assert.match(named, /Stripe, Paypal processes your payment/)
    assert.match(named, /do not reach us/)
    const none = generate(shop(), 'privacy-policy')!.bodyHtml
    assert.doesNotMatch(none, /processes your payment|do not reach us/)
  })

  test('what the merchant typed is escaped', () => {
    const html = generate(shop({ name: '<script>x</script>', legalName: 'A & B' }), 'terms-of-service')!.bodyHtml
    assert.doesNotMatch(html, /<script>/)
    assert.match(html, /A &amp; B/)
  })
})

describe('a page of the shop at the same handle', () => {
  test('is found by usedHandles, hidden or not, so the generated text steps aside', async () => {
    await pageService.create(SHOP, { title: 'Refunds', handle: 'refund-policy', published: false }, db)
    await pageService.create(SHOP, { title: 'Privacy', handle: 'privacy-policy' }, db)
    const used = await pageService.usedHandles(
      SHOP,
      POLICIES.map((p) => p.handle),
      db,
    )
    assert.deepEqual([...used].sort(), ['privacy-policy', 'refund-policy'])
  })
})
