// Checkout fields over HTTP: the shop requires the buyer's phone (Settings → General → Checkout fields), the
// Storefront API's checkout options say so, and an order without a phone is refused by the server, through the API as
// through the hosted checkout. The shop's rules are put back as they were afterwards.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { eq } from 'drizzle-orm'
import { db } from '@shopnex/db'
import { Fixtures, SHOP, call, closeDb, ok, sellableVariants } from '../lib'
import { shops } from '@shopnex/core/schema'

const fx = new Fixtures()
let variant: { id: string; priceCents: number }
let rulesBefore: Pick<typeof shops.$inferSelect, 'checkoutPhone' | 'checkoutCompany' | 'checkoutAddress2'>

const rules = (set: Partial<typeof rulesBefore>) => db.update(shops).set(set).where(eq(shops.id, SHOP))

before(async () => {
  await fx.init()
  ;[variant] = (await sellableVariants(1)) as [typeof variant]
  const [shop] = await db
    .select({
      checkoutPhone: shops.checkoutPhone,
      checkoutCompany: shops.checkoutCompany,
      checkoutAddress2: shops.checkoutAddress2,
    })
    .from(shops)
    .where(eq(shops.id, SHOP))
  rulesBefore = shop!
})

after(async () => {
  if (rulesBefore) await rules(rulesBefore)
  await fx.cleanup()
  await closeDb()
})

describe('checkout fields', () => {
  test('a required phone is in the checkout options and enforced by complete', async () => {
    await rules({ checkoutPhone: 'required', checkoutCompany: 'optional', checkoutAddress2: 'hidden' })
    const cart = await fx.cart([{ merchandiseId: variant.id, quantity: 1 }])

    const options = ok(await call('GET', `/storefront/carts/${cart.id}/checkout-options`))
    assert.deepEqual(options.fields, { phone: 'required', company: 'optional', address2: 'hidden' })

    const address = { lastName: 'Tester', address1: '1 Main St', city: 'Somewhere', countryCode: 'US', province: 'NY' }
    const refused = await call('POST', `/storefront/carts/${cart.id}/complete`, {
      email: fx.email,
      shippingAddress: address,
    })
    assert.equal(refused.status, 400, JSON.stringify(refused.body))
    assert.equal(refused.body?.data?.code, 'CHECKOUT_FIELD_REQUIRED')

    const placed = await call('POST', `/storefront/carts/${cart.id}/complete`, {
      email: fx.email,
      shippingAddress: { ...address, phone: '+12125550100' },
    })
    const body = ok(placed)
    fx.order(body.orderId)
  })

  test('optional (the default) asks for nothing', async () => {
    await rules({ checkoutPhone: 'optional', checkoutCompany: 'optional', checkoutAddress2: 'optional' })
    const cart = await fx.cart([{ merchandiseId: variant.id, quantity: 1 }])
    ok(await fx.complete(cart.id, { countryCode: 'US', province: 'NY' }))
  })
})
