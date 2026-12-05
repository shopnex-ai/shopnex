// What each shop can do with the automations by id. Every route takes an id, and the Admin API answers "not found" for one
// that is not the shop's own: the service is where that is decided, so it is pinned here (the e2e isolation suite cannot attack
// staff-only routes, see PENDING in e2e/tests/tenant-isolation.test.ts).
// Importing the database first picks the embedded one, so nothing here can touch a real database.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { shops } from '@shopnex/core/schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { inArray } = await import('drizzle-orm')
const { automationRuns, automations } = await import('../src/automations.schema')
const service = await import('../src/automations.service')
const { MAX_AUTOMATIONS_PER_SHOP } = await import('../src/steps')

const SHOP = 'default'
const OTHER = 'automations-service-other-shop'
const input = {
  name: 'Thank big orders',
  trigger: 'order.created' as const,
  conditions: [],
  steps: [{ id: 'w1', type: 'wait' as const, minutes: 5 }],
}

before(async () => {
  await prepareDatabase()
  await db.insert(shops).values({ id: OTHER, name: 'Other', slug: 'automations-service-other' }).onConflictDoNothing()
})
const cleanup = async () => {
  await db.delete(automations).where(inArray(automations.shopId, [SHOP, OTHER]))
}
beforeEach(cleanup)
after(cleanup)

describe('an automation of another shop', () => {
  test('is not listed, read, edited, deleted or have its runs listed', async () => {
    const mine = await service.create(SHOP, input, db)
    const theirs = await service.create(OTHER, { ...input, name: 'Theirs' }, db)

    assert.deepEqual(
      (await service.list(SHOP, db)).map((a) => a.id),
      [mine.id],
    )
    assert.equal(await service.get(SHOP, theirs.id, db), null)
    assert.equal(await service.update(SHOP, theirs.id, { name: 'stolen', active: true }, db), null)
    assert.equal(await service.remove(SHOP, theirs.id, db), null)
    assert.equal(await service.listRuns(SHOP, { automationId: theirs.id, limit: 10, offset: 0 }, db), null)

    // Nothing of theirs changed
    const after = await service.get(OTHER, theirs.id, db)
    assert.equal(after?.name, 'Theirs')
    assert.equal(after?.active, false)
  })

  test('shows no runs to a shop that guesses its id, even when it has runs', async () => {
    const theirs = await service.create(OTHER, input, db)
    await db.insert(automationRuns).values({ shopId: OTHER, automationId: theirs.id, event: { id: 'o1' } })
    assert.equal((await service.listRuns(OTHER, { automationId: theirs.id, limit: 10, offset: 0 }, db))?.total, 1)
    assert.equal(await service.listRuns(SHOP, { automationId: theirs.id, limit: 10, offset: 0 }, db), null)
  })

  test('does not count towards the limit of another shop', async () => {
    await db
      .insert(automations)
      .values(Array.from({ length: MAX_AUTOMATIONS_PER_SHOP }, (_, i) => ({ ...input, shopId: OTHER, name: `A${i}` })))
    assert.equal((await service.create(SHOP, input, db)).shopId, SHOP)
    await assert.rejects(service.create(OTHER, input, db), /automations/)
  })
})
