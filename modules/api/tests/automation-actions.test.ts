// The "set a custom field" step against a real in-memory database: it writes only when the value changes, says why it cannot, and
// stays inside the shop.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { shops } from '@shopnex/core/schema'

// Set before the modules load: @shopnex/db picks its database when it is first imported
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { customFieldService } = await import('@shopnex/custom-fields')
const { customerService } = await import('@shopnex/customers')
const { setField } = await import('../src/automation-actions')

const SHOP = 'default'
const OTHER = 'automation-actions-other'
let customerId = ''

before(async () => {
  await prepareDatabase()
  await db.insert(shops).values({ id: OTHER, name: 'Other', slug: OTHER }).onConflictDoNothing()
  await customFieldService.create(SHOP, { resource: 'customer', key: 'segment', label: 'Segment', type: 'text' }, db)
  await customFieldService.create(
    SHOP,
    { resource: 'customer', key: 'orders_count', label: 'Orders', type: 'number' },
    db,
  )
  customerId = (await customerService.create(SHOP, { email: 'ann@example.com', name: 'Ann' }, db)).id
})
after(() => {
  // The embedded database keeps the process alive
  setImmediate(() => process.exit())
})

const field = (key: string, value: string | number | boolean, id = customerId) => ({
  resource: 'customer' as const,
  id,
  key,
  value,
})
const segment = async () => (await customerService.getById(SHOP, customerId, db))!.customFields.segment

describe('setting a customer field', () => {
  test('sets it, and a second time with the same value changes nothing', async () => {
    assert.deepEqual(await setField(SHOP, field('segment', 'vip'), db), { status: 'set' })
    assert.equal(await segment(), 'vip')
    const before = (await customerService.getById(SHOP, customerId, db))!.updatedAt
    assert.deepEqual(await setField(SHOP, field('segment', 'vip'), db), { status: 'unchanged' })
    assert.deepEqual((await customerService.getById(SHOP, customerId, db))!.updatedAt, before)
  })

  test('a value of the wrong type, or for a field that does not exist, is said, not thrown', async () => {
    const wrongType = await setField(SHOP, field('orders_count', 'many'), db)
    assert.equal(wrongType.status, 'invalid')
    assert.match((wrongType as { message: string }).message, /expected a number/)
    const unknown = await setField(SHOP, field('nope', 'x'), db)
    assert.equal(unknown.status, 'invalid')
    assert.match((unknown as { message: string }).message, /no customer custom field "nope"/)
  })

  test('a customer that is gone, or belongs to another shop, is missing', async () => {
    assert.deepEqual(await setField(SHOP, field('segment', 'x', '00000000-0000-4000-8000-000000000000'), db), {
      status: 'missing',
    })
    assert.deepEqual(await setField(OTHER, field('segment', 'x'), db), { status: 'missing' })
    assert.equal(await segment(), 'vip')
  })

  test('an order that is gone is missing', async () => {
    const result = await setField(
      SHOP,
      { resource: 'order', id: '00000000-0000-4000-8000-000000000000', key: 'segment', value: 'x' },
      db,
    )
    assert.deepEqual(result, { status: 'missing' })
  })
})
