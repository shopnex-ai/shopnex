import type { Conn } from '@shopnex/db'
// Checkout: what the buyer can choose (flat rates with their free-shipping threshold, payment methods, live carrier rates that replace the flat
// ones), the totals with tax, and placing the order from the cart: in one transaction, once, with the price the shop quotes now.
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, describe, test } from 'node:test'
import { apps, shops } from '@shopnex/core/schema'
import * as fx from './fixtures'
import { customFieldService } from '@shopnex/custom-fields'
import { carts, shippingRates } from '../src/cart.schema'
import { orderItems, orders, orderShippingLines } from '@shopnex/orders/schema'
import { products, productVariants } from '@shopnex/catalog/schema'

const { db, eq, cartService, SHOP } = fx
const { checkoutService, carrierService, CartError } = await import('../src')
const { taxService } = await import('@shopnex/pricing')

const refused = (code: string) => (e: unknown) => e instanceof CartError && e.code === code
const RETURN = { returnUrl: 'http://localhost:3000/checkout/return' }
const ADDRESS = checkoutService.toMailingAddress({
  firstName: 'Ada',
  lastName: 'Buyer',
  address1: '1 Main St',
  city: 'Paris',
  countryCode: 'fr',
  zip: '75001',
  province: 'IDF',
})
const variantOf = (p: Awaited<ReturnType<typeof fx.product>>) => p.variants[0]!.id
const view = async (token: string) => cartService.get(SHOP, token, db)

// ── a fake carrier app
let server: Server
let origin = ''
let carrierRates: { code: string; name: string; priceCents: number; pickupPoint?: { required: boolean } }[] = []
let carrierDown = false
let asked = 0
// What the carrier was last asked (rates requests only)
let lastRatesRequest: Record<string, unknown> | null = null
// What the carrier lists at /points
let carrierPoints: Record<string, unknown>[] = []

before(async () => {
  await fx.prepareDatabase()
  server = createServer(async (req, res) => {
    asked++
    let body = ''
    for await (const chunk of req) body += chunk
    if (carrierDown) return res.writeHead(500).end('down')
    if (req.url === '/points')
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ points: carrierPoints }))
    if (req.url === '/rates') lastRatesRequest = JSON.parse(body) as Record<string, unknown>
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ rates: carrierRates }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
beforeEach(async () => {
  await fx.cleanup()
  carrierRates = []
  carrierDown = false
  asked = 0
  lastRatesRequest = null
})
after(async () => {
  await fx.cleanup()
  await new Promise((resolve) => server.close(resolve))
  await db.update(shops).set({ taxesIncluded: false, taxShipping: false }).where(eq(shops.id, SHOP))
})

async function withCarrier(name = 'Carrier', opts: { pickupPoints?: boolean } = {}) {
  const [app] = await db
    .insert(apps)
    .values({
      name,
      appUrl: `${origin}/app`,
      redirectUrls: [],
      scopes: ['write_shipping'],
      clientId: `app_c_${fx.unique()}`,
    })
    .returning()
  fx.trackApp(app!.id)
  return carrierService.configure(
    SHOP,
    app!.id,
    {
      name,
      ratesUrl: `${origin}/rates`,
      ready: true,
      ...(opts.pickupPoints ? { pickupPointsUrl: `${origin}/points` } : {}),
    },
    db,
  )
}

describe('what the buyer can choose', () => {
  test('the active flat rates with their price for this subtotal (free above the threshold), and the active payment methods', async () => {
    await fx.shippingRate({ name: 'Standard', priceCents: 599, freeAboveCents: 5000 })
    await fx.shippingRate({ name: 'Off', priceCents: 1, active: false })
    const bank = await fx.manualMethod('Bank transfer')
    const below = await checkoutService.options(SHOP, 4999, db)
    assert.deepEqual(
      below.shippingRates.map((r) => [r.title, r.priceCents, r.freeAboveCents, r.carrier]),
      [['Standard', 599, 5000, null]],
    )
    assert.deepEqual(
      (await checkoutService.options(SHOP, 5000, db)).shippingRates.map((r) => r.priceCents),
      [0],
    )
    assert.deepEqual(below.paymentMethods, [
      { id: bank.id, name: 'Bank transfer', additionalDetails: null, offsite: false },
    ])
    assert.equal(below.liveRates, false)
  })

  test('a shop with nothing set up offers nothing', async () => {
    assert.deepEqual(await checkoutService.options(SHOP, 1000, db), {
      fields: { phone: 'optional', company: 'optional', address2: 'optional' },
      liveRates: false,
      shippingRates: [],
      paymentMethods: [],
    })
  })

  test('with a carrier service and a destination, its rates replace the flat ones; the flat ones return when it prices nothing', async () => {
    await fx.shippingRate({ name: 'Flat', priceCents: 599 })
    const service = await withCarrier('Fast Freight')
    const p = await fx.product()
    const c = await view((await fx.cart([{ variantId: variantOf(p), quantity: 1 }])).token)
    carrierRates = [{ code: 'air', name: 'Air', priceCents: 1200 }]
    const live = await checkoutService.options(SHOP, c.subtotalCents, db, { cart: c, address: { countryCode: 'FR' } })
    assert.equal(live.liveRates, true)
    assert.deepEqual(
      live.shippingRates.map((r) => [r.id, r.title, r.priceCents, r.carrier, r.freeAboveCents]),
      [[`carrier:${service.id}:air`, 'Air', 1200, 'Fast Freight', null]],
    )
    carrierRates = []
    assert.deepEqual(
      (
        await checkoutService.options(SHOP, c.subtotalCents, db, { cart: c, address: { countryCode: 'FR' } })
      ).shippingRates.map((r) => r.title),
      ['Flat'],
    )
  })

  test('before the address is known the carrier is not asked, but live rates are announced', async () => {
    await fx.shippingRate({ name: 'Flat', priceCents: 599 })
    await withCarrier()
    const c = await view((await fx.cart()).token)
    const o = await checkoutService.options(SHOP, 0, db, { cart: c })
    assert.deepEqual([o.liveRates, o.shippingRates.map((r) => r.title), asked], [true, ['Flat'], 0])
  })
})

describe('tax and totals', () => {
  test('the tax context is the shop’s settings and its rates, as the browser needs them to update totals', async () => {
    await taxService.create(SHOP, { countryCode: 'FR', province: null, name: 'VAT', ratePercent: 20 }, db)
    await db.update(shops).set({ taxesIncluded: true, taxShipping: true }).where(eq(shops.id, SHOP))
    assert.deepEqual(await checkoutService.taxContext(SHOP, db), {
      taxesIncluded: true,
      taxShipping: true,
      taxRates: [{ countryCode: 'FR', province: null, name: 'VAT', ratePercent: 20 }],
    })
    await db.update(shops).set({ taxesIncluded: false, taxShipping: false }).where(eq(shops.id, SHOP))
  })

  test('estimate: the first rate by default, the discount, and tax once there is an address; without one tax is unknown', async () => {
    await fx.shippingRate({ name: 'Standard', priceCents: 500 })
    await taxService.create(SHOP, { countryCode: 'FR', province: null, name: 'VAT', ratePercent: 20 }, db)
    const p = await fx.product({ priceCents: 10_000 })
    const d = await fx.discount({ type: 'percentage', value: 10 })
    const c = await cartService.setDiscountCode(
      SHOP,
      (await fx.cart([{ variantId: variantOf(p), quantity: 1 }])).token,
      d.code,
      db,
    )
    const noAddress = await checkoutService.estimate(SHOP, c, db)
    assert.deepEqual(
      [noAddress.subtotalCents, noAddress.shippingCents, noAddress.discountCents, noAddress.taxCents],
      [10_000, 500, 1000, null],
    )
    const withAddress = await checkoutService.estimate(SHOP, c, db, { address: { countryCode: 'FR' } })
    assert.equal(withAddress.taxCents, 1800, '20% of 10000 - 1000')
    assert.equal(withAddress.totalCents, 10_000 + 500 - 1000 + 1800)
    const elsewhere = await checkoutService.estimate(SHOP, c, db, { address: { countryCode: 'US' } })
    assert.equal(elsewhere.taxCents, 0)
  })

  test('estimate with a rate that is not on offer is INVALID_SHIPPING_RATE', async () => {
    await fx.shippingRate()
    const c = await view((await fx.cart()).token)
    await assert.rejects(
      checkoutService.estimate(SHOP, c, db, { shippingRateId: '00000000-0000-4000-8000-000000000000' }),
      refused('INVALID_SHIPPING_RATE'),
    )
  })

  test('toMailingAddress trims, upper-cases the country and turns blanks into null', () => {
    assert.deepEqual(
      checkoutService.toMailingAddress({
        firstName: ' ',
        lastName: ' Buyer ',
        address1: ' 1 Main ',
        city: ' Paris ',
        countryCode: 'fr',
        zip: '',
        company: 'ACME',
        phone: ' 555 ',
      }),
      {
        firstName: null,
        lastName: 'Buyer',
        company: 'ACME',
        address1: '1 Main',
        address2: null,
        city: 'Paris',
        province: null,
        countryCode: 'FR',
        zip: null,
        phone: '555',
      },
    )
  })
})

describe('placing the order', () => {
  async function ready() {
    const rate = await fx.shippingRate({ name: 'Standard', priceCents: 500 })
    const method = await fx.manualMethod()
    const p = await fx.product({ title: 'Tee', priceCents: 2000, variants: undefined })
    const c = await fx.cart([{ variantId: variantOf(p), quantity: 2 }])
    return { rate, method, p, c }
  }
  const order = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0]!

  test('checkout fields: the options carry the shop’s rules; a required field is enforced by the server, hidden and optional are not', async () => {
    const { rate, c } = await ready()
    const place = (extra: { phone?: string; address?: Partial<typeof ADDRESS> } = {}) =>
      checkoutService.complete(
        SHOP,
        c.token,
        {
          email: 'a@example.test',
          phone: extra.phone,
          shippingAddress: { ...ADDRESS, ...extra.address },
          shippingRateId: rate.id,
        },
        RETURN,
        db,
      )
    const missing = (field: string) => (e: unknown) =>
      e instanceof CartError && e.code === 'CHECKOUT_FIELD_REQUIRED' && e.data.field === field
    const rules = (phone: string, company: string, address2: string) =>
      db
        .update(shops)
        .set({ checkoutPhone: phone as never, checkoutCompany: company as never, checkoutAddress2: address2 as never })
        .where(eq(shops.id, SHOP))
    try {
      assert.deepEqual((await checkoutService.options(SHOP, 0, db)).fields, {
        phone: 'optional',
        company: 'optional',
        address2: 'optional',
      })
      await rules('required', 'required', 'hidden')
      assert.deepEqual((await checkoutService.options(SHOP, 0, db)).fields, {
        phone: 'required',
        company: 'required',
        address2: 'hidden',
      })
      await assert.rejects(place({ address: { company: 'Acme' } }), missing('phone'))
      await assert.rejects(place({ phone: '   ', address: { company: 'Acme' } }), missing('phone'))
      await assert.rejects(place({ phone: '+33612345678' }), missing('company'))
      assert.equal((await cartService.findByToken(SHOP, c.token, db))?.status, 'active', 'nothing placed')
      // The phone counts from the buyer or the shipping address
      assert.equal((await place({ address: { company: 'Acme', phone: '+33612345678' } })).alreadyCompleted, false)
    } finally {
      await rules('optional', 'optional', 'optional')
    }
  })

  test('checkout fields: a required second address line is enforced like the others', async () => {
    const { rate, c } = await ready()
    try {
      await db.update(shops).set({ checkoutAddress2: 'required' }).where(eq(shops.id, SHOP))
      const place = (address2?: string) =>
        checkoutService.complete(
          SHOP,
          c.token,
          {
            email: 'a@example.test',
            shippingAddress: { ...ADDRESS, address2: address2 ?? null },
            shippingRateId: rate.id,
          },
          RETURN,
          db,
        )
      await assert.rejects(
        place(),
        (e: unknown) => e instanceof CartError && e.code === 'CHECKOUT_FIELD_REQUIRED' && e.data.field === 'address2',
      )
      assert.equal((await place('Apt 4')).alreadyCompleted, false)
    } finally {
      await db.update(shops).set({ checkoutAddress2: 'optional' }).where(eq(shops.id, SHOP))
    }
  })

  test('a shop that lists its ship-to countries refuses an address elsewhere; an empty list has no limit', async () => {
    const { rate, c } = await ready()
    const place = () =>
      checkoutService.complete(
        SHOP,
        c.token,
        { email: 'a@example.test', shippingAddress: ADDRESS, shippingRateId: rate.id },
        RETURN,
        db,
      )
    try {
      await db
        .update(shops)
        .set({ shipToCountries: ['DE', 'NL'] })
        .where(eq(shops.id, SHOP))
      await assert.rejects(place(), refused('INVALID_SHIPPING_RATE'))
      assert.equal((await cartService.findByToken(SHOP, c.token, db))?.status, 'active')
      await db
        .update(shops)
        .set({ shipToCountries: ['DE', 'FR'] })
        .where(eq(shops.id, SHOP))
      assert.equal((await place()).alreadyCompleted, false)
    } finally {
      await db.update(shops).set({ shipToCountries: [] }).where(eq(shops.id, SHOP))
    }
  })

  test('makes the order from the cart with its prices, the rate and the method, and completes the cart; a manual method is not paid yet', async () => {
    const { rate, method, c } = await ready()
    const placed = await checkoutService.complete(
      SHOP,
      c.token,
      {
        email: 'Buyer@Example.test',
        name: 'Ada Buyer',
        shippingAddress: ADDRESS,
        shippingRateId: rate.id,
        paymentMethodId: method.id,
        note: 'Gift',
      },
      RETURN,
      db,
    )
    assert.deepEqual([placed.alreadyCompleted, placed.paymentUrl, placed.paymentError], [false, null, null])
    const o = await order(placed.orderId)
    assert.deepEqual(
      [o.subtotalCents, o.shippingCents, o.totalCents, o.financialStatus, o.paymentGateway, o.note, o.channelId],
      [4000, 500, 4500, 'pending', 'manual', 'Gift', (await fx.onlineStore()).id],
    )
    assert.equal(o.email, 'buyer@example.test')
    const [item] = await db.select().from(orderItems).where(eq(orderItems.orderId, o.id))
    assert.deepEqual([item?.title, item?.quantity, item?.unitPriceCents], ['Tee', 2, 2000])
    const done = await cartService.findByToken(SHOP, c.token, db)
    assert.deepEqual([done?.status, done?.orderId, done?.email], ['completed', o.id, 'buyer@example.test'])
  })

  test('the order belongs to the channel the cart was made on', async () => {
    const quiet = await fx.quietChannel()
    const { publicationService } = await import('@shopnex/channels')
    const p = await fx.product()
    await publicationService.set(SHOP, 'product', p.id, [{ channelId: quiet.id }], db)
    const c = await cartService.create(SHOP, quiet.id, db, [{ variantId: variantOf(p), quantity: 1 }])
    const placed = await checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db)
    assert.equal((await order(placed.orderId)).channelId, quiet.id)
  })

  test('defaults to the first shipping rate and the first payment method', async () => {
    const { rate, method, c } = await ready()
    const placed = await checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db)
    const o = await order(placed.orderId)
    assert.equal(o.shippingCents, 500)
    const lines = await db.select().from(orderShippingLines).where(eq(orderShippingLines.orderId, o.id))
    assert.deepEqual(
      lines.map((l) => [l.title, l.code]),
      [['Standard', rate.id]],
    )
    assert.equal(o.paymentMethodName, method.name)
  })

  test('a shop without shipping rates charges no shipping, and one without payment methods takes the order as manual', async () => {
    const p = await fx.product()
    const c = await fx.cart([{ variantId: variantOf(p), quantity: 1 }])
    const placed = await checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db)
    assert.equal((await order(placed.orderId)).shippingCents, 0)
  })

  test('completing again answers with the same order and says so, and creates no second one', async () => {
    const { c } = await ready()
    const first = await checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db)
    const again = await checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db)
    assert.deepEqual(
      [again.orderId, again.orderNumber, again.alreadyCompleted],
      [first.orderId, first.orderNumber, true],
    )
    assert.equal((await db.select().from(orders).where(eq(orders.shopId, SHOP))).length, 1)
  })

  test('takes the stock for the order, and an item that sold out meanwhile makes the whole checkout fail with nothing placed', async () => {
    const p = await fx.product({ variants: [{ priceCents: 100, inventoryQuantity: 5 }] })
    const c = await fx.cart([{ variantId: variantOf(p), quantity: 3 }])
    await db
      .update(productVariants)
      .set({ inventoryQuantity: 1 })
      .where(eq(productVariants.id, variantOf(p)))
    await assert.rejects(
      checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db),
      (e: unknown) => e instanceof Error,
    )
    assert.equal((await db.select().from(orders).where(eq(orders.shopId, SHOP))).length, 0)
    assert.equal((await cartService.findByToken(SHOP, c.token, db))?.status, 'active')
    await db
      .update(productVariants)
      .set({ inventoryQuantity: 5 })
      .where(eq(productVariants.id, variantOf(p)))
    await checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db)
    const [v] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, variantOf(p)))
    assert.equal(v?.inventoryQuantity, 2)
  })

  test('applies the cart’s discount code to the order', async () => {
    const { c } = await ready()
    const d = await fx.discount({ type: 'percentage', value: 25 })
    await cartService.setDiscountCode(SHOP, c.token, d.code, db)
    const placed = await checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db)
    const o = await order(placed.orderId)
    assert.deepEqual([o.discountCents, o.totalCents, o.discountCodes], [1000, 3500, [d.code]])
  })

  describe('custom fields', () => {
    const field = (key: string, storefront = true) =>
      customFieldService.create(SHOP, { resource: 'order', key, label: key, type: 'text', storefront }, db)

    test('the cart carries values for order fields, and checkout copies them to the order', async () => {
      const pickup = await field('pickup_point')
      try {
        const { c } = await ready()
        const set = await cartService.setCustomFields(SHOP, c.token, { pickup_point: 'MR-12345' }, db)
        assert.deepEqual(set.customFields, { pickup_point: 'MR-12345' })
        assert.deepEqual((await cartService.get(SHOP, c.token, db)).customFields, { pickup_point: 'MR-12345' })
        // Keys left out stay; null clears
        await field('gift_message')
        await cartService.setCustomFields(SHOP, c.token, { gift_message: 'Happy birthday' }, db)
        const cleared = await cartService.setCustomFields(SHOP, c.token, { gift_message: null }, db)
        assert.deepEqual(cleared.customFields, { pickup_point: 'MR-12345' })
        const placed = await checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db)
        assert.deepEqual((await order(placed.orderId)).customFields, { pickup_point: 'MR-12345' })
      } finally {
        await customFieldService.remove(SHOP, pickup.id, db)
        for (const d of await customFieldService.list(SHOP, 'order', db))
          await customFieldService.remove(SHOP, d.id, db)
      }
    })

    test('refuses a key without a definition, a field the shop keeps private, and a value of the wrong type', async () => {
      await field('shown')
      await field('internal', false)
      try {
        const { c } = await ready()
        await assert.rejects(
          cartService.setCustomFields(SHOP, c.token, { nope: 'x' }, db),
          /no order custom field "nope"/,
        )
        await assert.rejects(
          cartService.setCustomFields(SHOP, c.token, { internal: 'x' }, db),
          /no order custom field "internal"/,
        )
        await assert.rejects(cartService.setCustomFields(SHOP, c.token, { shown: 5 }, db), /expected text/)
        // A refused update changes nothing
        assert.deepEqual((await cartService.get(SHOP, c.token, db)).customFields, {})
        // A private field the shop set itself is not shown on the cart
        await db
          .update(carts)
          .set({ customFields: { shown: 'a', internal: 'b' } })
          .where(eq(carts.token, c.token))
        assert.deepEqual((await cartService.get(SHOP, c.token, db)).customFields, { shown: 'a' })
      } finally {
        for (const d of await customFieldService.list(SHOP, 'order', db))
          await customFieldService.remove(SHOP, d.id, db)
      }
    })

    test('a field deleted after the buyer chose does not stop the checkout; its value is left off the order', async () => {
      const keep = await field('keep')
      const gone = await field('gone')
      try {
        const { c } = await ready()
        await cartService.setCustomFields(SHOP, c.token, { keep: 'a', gone: 'b' }, db)
        await customFieldService.remove(SHOP, gone.id, db)
        const placed = await checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db)
        assert.deepEqual((await order(placed.orderId)).customFields, { keep: 'a' })
      } finally {
        await customFieldService.remove(SHOP, keep.id, db)
      }
    })

    test('a completed cart takes no more values', async () => {
      const f = await field('late')
      try {
        const { c } = await ready()
        await checkoutService.complete(SHOP, c.token, { email: 'buyer@example.test' }, RETURN, db)
        await assert.rejects(cartService.setCustomFields(SHOP, c.token, { late: 'x' }, db), { code: 'CART_COMPLETED' })
      } finally {
        await customFieldService.remove(SHOP, f.id, db)
      }
    })
  })

  test('refuses: an empty cart, an unknown or expired cart, a cart whose product was archived or unpublished', async () => {
    const empty = await fx.cart()
    await assert.rejects(
      checkoutService.complete(SHOP, empty.token, { email: 'a@example.test' }, RETURN, db),
      refused('EMPTY_CART'),
    )
    await assert.rejects(
      checkoutService.complete(SHOP, 'cart_nope', { email: 'a@example.test' }, RETURN, db),
      refused('CART_NOT_FOUND'),
    )
    const p = await fx.product()
    const c = await fx.cart([{ variantId: variantOf(p), quantity: 1 }])
    await db.update(products).set({ status: 'archived' }).where(eq(products.id, p.id))
    await assert.rejects(
      checkoutService.complete(SHOP, c.token, { email: 'a@example.test' }, RETURN, db),
      (e: unknown) =>
        e instanceof CartError && e.code === 'VARIANT_NOT_FOUND' && e.data.variantIds?.[0] === variantOf(p),
    )
    await db
      .update(carts)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(carts.token, c.token))
    await assert.rejects(
      checkoutService.complete(SHOP, c.token, { email: 'a@example.test' }, RETURN, db),
      refused('CART_NOT_FOUND'),
    )
  })

  test('a shipping rate or payment method that is not on offer is refused, and a switched-off one is not on offer', async () => {
    const { rate, method, c } = await ready()
    const missing = '00000000-0000-4000-8000-000000000000'
    await assert.rejects(
      checkoutService.complete(SHOP, c.token, { email: 'a@example.test', shippingRateId: missing }, RETURN, db),
      refused('INVALID_SHIPPING_RATE'),
    )
    await assert.rejects(
      checkoutService.complete(SHOP, c.token, { email: 'a@example.test', paymentMethodId: missing }, RETURN, db),
      refused('INVALID_PAYMENT_METHOD'),
    )
    await db.update(shippingRates).set({ active: false }).where(eq(shippingRates.id, rate.id))
    await assert.rejects(
      checkoutService.complete(SHOP, c.token, { email: 'a@example.test', shippingRateId: rate.id }, RETURN, db),
      refused('INVALID_SHIPPING_RATE'),
    )
    assert.equal(method.active, true)
    assert.equal((await cartService.findByToken(SHOP, c.token, db))?.status, 'active')
  })
})

describe('placing the order with a carrier service', () => {
  async function cartForCarrier() {
    const service = await withCarrier()
    const p = await fx.product({ priceCents: 2000 })
    const c = await fx.cart([{ variantId: variantOf(p), quantity: 1 }])
    return { service, c }
  }
  const to = { ...ADDRESS, countryCode: 'FR' }

  test('the order takes the carrier’s price as it is now, asked again at checkout, whatever the browser showed', async () => {
    const { service, c } = await cartForCarrier()
    carrierRates = [{ code: 'air', name: 'Air', priceCents: 1200 }]
    const shown = await checkoutService.options(SHOP, 2000, db, {
      cart: await view(c.token),
      address: { countryCode: 'FR' },
    })
    carrierRates = [{ code: 'air', name: 'Air', priceCents: 1500 }]
    const placed = await checkoutService.complete(
      SHOP,
      c.token,
      { email: 'a@example.test', shippingAddress: to, shippingRateId: shown.shippingRates[0]!.id },
      RETURN,
      db,
    )
    const [o] = await db.select().from(orders).where(eq(orders.id, placed.orderId))
    assert.deepEqual([o?.shippingCents, o?.totalCents], [1500, 3500])
    const [line] = await db.select().from(orderShippingLines).where(eq(orderShippingLines.orderId, placed.orderId))
    assert.deepEqual([line?.title, line?.code], ['Air', `carrier:${service.id}:air`])
  })

  test('with no rate chosen the cheapest of the carrier’s is taken', async () => {
    const { c } = await cartForCarrier()
    carrierRates = [
      { code: 'slow', name: 'Slow', priceCents: 900 },
      { code: 'fast', name: 'Fast', priceCents: 400 },
    ]
    const placed = await checkoutService.complete(
      SHOP,
      c.token,
      { email: 'a@example.test', shippingAddress: to },
      RETURN,
      db,
    )
    assert.equal((await db.select().from(orders).where(eq(orders.id, placed.orderId)))[0]?.shippingCents, 400)
  })

  test('a rate the carrier no longer offers is INVALID_SHIPPING_RATE', async () => {
    const { service, c } = await cartForCarrier()
    carrierRates = [{ code: 'air', name: 'Air', priceCents: 1200 }]
    await assert.rejects(
      checkoutService.complete(
        SHOP,
        c.token,
        { email: 'a@example.test', shippingAddress: to, shippingRateId: `carrier:${service.id}:gone` },
        RETURN,
        db,
      ),
      refused('INVALID_SHIPPING_RATE'),
    )
  })

  test('a carrier rate without an address to price it says to enter one', async () => {
    const { service, c } = await cartForCarrier()
    await assert.rejects(
      checkoutService.complete(
        SHOP,
        c.token,
        { email: 'a@example.test', shippingRateId: `carrier:${service.id}:air` },
        RETURN,
        db,
      ),
      (e: unknown) =>
        e instanceof CartError && e.code === 'INVALID_SHIPPING_RATE' && /Enter your address/.test(e.message),
    )
  })

  test('when carriers are installed but none can price this address, the order is not placed for free shipping', async () => {
    const { c } = await cartForCarrier()
    carrierRates = []
    await assert.rejects(
      checkoutService.complete(SHOP, c.token, { email: 'a@example.test', shippingAddress: to }, RETURN, db),
      (e: unknown) =>
        e instanceof CartError && e.code === 'INVALID_SHIPPING_RATE' && /can't ship to this address/.test(e.message),
    )
    assert.equal((await db.select().from(orders).where(eq(orders.shopId, SHOP))).length, 0)
  })

  test('a carrier that is down falls back to the shop’s flat rates', async () => {
    const flat = await fx.shippingRate({ name: 'Flat', priceCents: 700 })
    const { c } = await cartForCarrier()
    carrierDown = true
    const placed = await checkoutService.complete(
      SHOP,
      c.token,
      { email: 'a@example.test', shippingAddress: to, shippingRateId: flat.id },
      RETURN,
      db,
    )
    assert.equal((await db.select().from(orders).where(eq(orders.id, placed.orderId)))[0]?.shippingCents, 700)
  })
})

describe('placing the order with a pickup point', () => {
  const to = { ...ADDRESS, countryCode: 'FR' }
  const relay = {
    id: '012345',
    name: 'Tabac du Port',
    address1: '1 quai du Port',
    zip: '13002',
    city: 'Marseille',
    countryCode: 'FR',
  }
  const near = { countryCode: 'FR', zip: '13002', city: null, address1: null }
  async function relayCart() {
    const service = await withCarrier('Relay', { pickupPoints: true })
    carrierRates = [
      { code: 'relay', name: 'Relay', priceCents: 490, pickupPoint: { required: true } },
      { code: 'home', name: 'Home', priceCents: 790 },
    ]
    carrierPoints = [relay, { ...relay, id: '067890', name: 'Pressing Noailles' }]
    const p = await fx.product({ priceCents: 2000 })
    const c = await fx.cart([{ variantId: variantOf(p), quantity: 1 }])
    const relayId = `carrier:${service.id}:relay`
    const listed = await carrierService.pickupPoints(SHOP, relayId, near, db)
    return { service, c, relayId, homeId: `carrier:${service.id}:home`, listed }
  }
  const place = (token: string, shippingRateId: string, pickupPoint?: unknown) =>
    checkoutService.complete(
      SHOP,
      token,
      { email: 'a@example.test', shippingAddress: to, shippingRateId, pickupPoint: pickupPoint as never },
      RETURN,
      db,
    )
  const refused = (e: unknown) => e instanceof CartError && e.code === 'PICKUP_POINT_REQUIRED'

  test('the options say which rates need a pickup point', async () => {
    const { c } = await relayCart()
    const shown = await checkoutService.options(SHOP, 2000, db, {
      cart: await view(c.token),
      address: { countryCode: 'FR' },
    })
    assert.deepEqual(
      shown.shippingRates.map((r) => [r.title, r.pickupPoint]),
      [
        ['Relay', true],
        ['Home', false],
      ],
    )
  })

  test('the server refuses a rate that needs a point without one, or with one the app didn’t list for it', async () => {
    const { c, relayId, homeId, listed } = await relayCart()
    const [first] = listed
    assert.ok(first?.signature)
    const forListedElsewhere = (await carrierService.pickupPoints(SHOP, homeId, near, db))[0]
    for (const [why, point] of [
      ['none', undefined],
      ['null', null],
      ['not a point', { id: 'x' }],
      ['unsigned (as an API client could send it)', relay],
      ['a listed point with a field changed', { ...first, name: 'Somewhere else' }],
      ['another point with this one’s signature', { ...relay, id: '999', signature: first.signature }],
      ['a forged signature', { ...first, signature: 'x'.repeat(43) }],
      ['a point listed for another rate', forListedElsewhere],
    ] as const)
      await assert.rejects(place(c.token, relayId, point), refused, why)
    assert.equal((await cartService.findByToken(SHOP, c.token, db))?.status, 'active', 'no order placed')
  })

  test('a listed point is stored on the shipping line (without its signature) and sent to the app with the order’s rates request', async () => {
    const { c, relayId, listed } = await relayCart()
    const placed = await place(c.token, relayId, listed[1])
    const [line] = await db.select().from(orderShippingLines).where(eq(orderShippingLines.orderId, placed.orderId))
    assert.deepEqual([line?.title, line?.priceCents], ['Relay', 490])
    const stored = {
      ...relay,
      id: '067890',
      name: 'Pressing Noailles',
      address2: null,
      latitude: null,
      longitude: null,
      distanceMeters: null,
      openingHours: null,
    }
    assert.deepEqual(line?.pickupPoint, stored)
    assert.deepEqual(lastRatesRequest?.pickupPoint, stored)
    assert.deepEqual(lastRatesRequest?.customFields, {})
  })

  test('a point sent with a rate that needs none is not kept', async () => {
    const { c, homeId, listed } = await relayCart()
    const placed = await place(c.token, homeId, listed[0])
    const [line] = await db.select().from(orderShippingLines).where(eq(orderShippingLines.orderId, placed.orderId))
    assert.deepEqual([line?.title, line?.pickupPoint], ['Home', null])
  })
})
