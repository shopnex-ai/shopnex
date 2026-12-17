// Abandoned checkouts as data: the `checkout.abandoned` webhook (once per checkout, after the shop's delay, whether or not the reminder
// emails are on) and the admin list.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { carts } from '@shopnex/cart/schema'
import { webhookDeliveries, webhookEndpoints } from '@shopnex/webhooks/schema'

const { db, eq, SHOP, OTHER_SHOP } = fx
const { abandonedCartService, announceAbandonedCheckouts } = await import('../src')
const abandonedCheckoutService = await import('../src/abandoned-checkouts')

type Sent = { id: string; email: string; recoveryUrl: string; subtotalCents: number; items: { title: string }[] }
async function hook() {
  const [endpoint] = await db
    .insert(webhookEndpoints)
    .values({ shopId: SHOP, url: 'https://example.com/hook', topics: ['checkout.abandoned'], secret: 'whsec_x' })
    .returning()
  return async () =>
    (await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.endpointId, endpoint!.id))).map(
      (d) => (JSON.parse(d.body) as { type: string; data: Sent }).data,
    )
}

before(async () => {
  await fx.prepareDatabase()
  await fx.otherShop()
})
beforeEach(async () => {
  await db.delete(webhookEndpoints).where(eq(webhookEndpoints.shopId, SHOP))
  await fx.cleanup()
})
after(async () => {
  await db.delete(webhookEndpoints).where(eq(webhookEndpoints.shopId, SHOP))
  await fx.cleanup()
})

describe('checkout.abandoned', () => {
  test('sent once when a checkout with an email has been quiet for the delay (an hour unless the shop changed it)', async () => {
    const sent = await hook()
    const c = await fx.cart({ idleMinutes: 90, email: 'shopper@example.test' })
    assert.equal(await announceAbandonedCheckouts(db), 1)
    const [payload, ...rest] = await sent()
    assert.equal(rest.length, 0)
    assert.equal(payload?.id, c.id)
    assert.equal(payload?.email, 'shopper@example.test')
    assert.equal(payload?.recoveryUrl.endsWith(`/checkout/${c.token}`), true)
    assert.equal(payload?.items[0]?.title, 'Linen shirt')
    assert.equal((payload?.subtotalCents ?? 0) > 0, true)
    assert.equal(await announceAbandonedCheckouts(db), 0, 'a second pass finds nothing to do')
    assert.equal((await sent()).length, 1)
  })

  test('the reminder emails need not be on; the delay is the one of the emails when the shop set it', async () => {
    const sent = await hook()
    await abandonedCartService.updateSettings(SHOP, { enabled: false, delayMinutes: 180 }, db)
    await fx.cart({ idleMinutes: 90 })
    assert.equal(await announceAbandonedCheckouts(db), 0, 'not yet: three hours')
    await fx.cart({ idleMinutes: 200 })
    assert.equal(await announceAbandonedCheckouts(db), 1)
    assert.equal((await sent()).length, 1)
  })

  test('never for a checkout without an email, without anything in it, already ordered, or too old to be news', async () => {
    const sent = await hook()
    await fx.cart({ idleMinutes: 90, email: null })
    await fx.cart({ idleMinutes: 90, lines: 0 })
    await fx.cart({ idleMinutes: 90, status: 'completed' })
    await fx.cart({ idleMinutes: 60 * 24 * 5 })
    await fx.cart({ idleMinutes: 30 })
    assert.equal(await announceAbandonedCheckouts(db), 0)
    assert.deepEqual(await sent(), [])
  })

  test('a checkout is announced once even when the buyer comes back and leaves again', async () => {
    const sent = await hook()
    const c = await fx.cart({ idleMinutes: 90 })
    await announceAbandonedCheckouts(db)
    await db
      .update(carts)
      .set({ updatedAt: new Date(Date.now() - 90 * 60_000) })
      .where(eq(carts.id, c.id))
    assert.equal(await announceAbandonedCheckouts(db), 0)
    assert.equal((await sent()).length, 1)
  })
})

describe('the admin list', () => {
  test('lists the announced checkouts of the shop, newest first; a checkout that became an order is recovered', async () => {
    await hook()
    const open = await fx.cart({ idleMinutes: 90 })
    const other = await fx.cart({ idleMinutes: 100 })
    await fx.cart({ idleMinutes: 10 })
    await announceAbandonedCheckouts(db)
    await db.update(carts).set({ status: 'completed' }).where(eq(carts.id, other.id))

    const all = await abandonedCheckoutService.list(SHOP, { limit: 20, offset: 0 }, db)
    assert.equal(all.total, 2)
    // The checkout announced last comes first
    assert.deepEqual(
      all.items.map((i) => [i.id, i.recovered]),
      [
        [open.id, false],
        [other.id, true],
      ],
    )
    assert.deepEqual(
      (await abandonedCheckoutService.list(SHOP, { recovered: false, limit: 20, offset: 0 }, db)).items.map(
        (i) => i.id,
      ),
      [open.id],
    )
    assert.deepEqual(
      (await abandonedCheckoutService.list(SHOP, { recovered: true, limit: 20, offset: 0 }, db)).items.map((i) => i.id),
      [other.id],
    )
    assert.equal((await abandonedCheckoutService.list(OTHER_SHOP, { limit: 20, offset: 0 }, db)).total, 0)
    assert.equal((await abandonedCheckoutService.get(SHOP, open.id, db))?.id, open.id)
    assert.equal(await abandonedCheckoutService.get(OTHER_SHOP, open.id, db), null)
  })
})
