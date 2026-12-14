// The fields the automation editor offers for an event: read from the schema of the webhook payload, so they are the ones the event
// carries, with the type each can be compared as.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

// Set before the modules load: @shopnex/db picks its database when it is first imported
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'

const { fieldsOfTrigger } = await import('../src/automation-fields')
const { AUTOMATION_TRIGGERS } = await import('@shopnex/automations/steps')

const byPath = (trigger: Parameters<typeof fieldsOfTrigger>[0]) =>
  new Map(fieldsOfTrigger(trigger).map((f) => [f.path, f]))

describe('fields of an event', () => {
  test('an order event offers its amounts as numbers, its text as strings, and its customer as nested paths', () => {
    const fields = byPath('order.created')
    assert.equal(fields.get('totalCents')?.type, 'number')
    assert.equal(fields.get('email')?.type, 'string')
    assert.equal(fields.get('currency')?.type, 'string')
    assert.equal(fields.get('customer.name')?.type, 'string')
    // A guest order has no customer, so what is under it can be empty
    assert.equal(fields.get('customer.name')?.nullable, true)
    assert.equal(fields.get('totalCents')?.nullable, false)
  })

  test('a field with a fixed set of values says which, so the editor can offer them', () => {
    const status = byPath('order.paid').get('financialStatus')
    assert.equal(status?.type, 'enum')
    assert.ok(status?.values?.includes('paid'))
    assert.ok(status?.values?.includes('pending'))
  })

  test('dates are dates, and lists and free-form objects are left out (a condition compares one value)', () => {
    const fields = byPath('order.created')
    assert.equal(fields.get('createdAt')?.type, 'date')
    for (const left of ['items', 'shippingLines', 'transactions', 'fulfillments', 'customFields', 'customer']) {
      assert.equal(fields.has(left), false, `${left} is not a value to compare`)
    }
    assert.ok([...fields.keys()].every((p) => !p.includes('[')))
  })

  test('ids that only the platform uses are not offered', () => {
    for (const trigger of AUTOMATION_TRIGGERS) {
      for (const f of fieldsOfTrigger(trigger))
        assert.doesNotMatch(f.path, /(^|\.)(shopId|userId|channelId)$/, `${trigger}.${f.path}`)
    }
    assert.equal(byPath('order.created').has('id'), true)
  })

  test('every trigger an automation can start from has fields, each with a known type and no duplicates', () => {
    for (const trigger of AUTOMATION_TRIGGERS) {
      const fields = fieldsOfTrigger(trigger)
      assert.ok(fields.length > 0, `${trigger} has no fields`)
      assert.equal(new Set(fields.map((f) => f.path)).size, fields.length, `${trigger} lists a field twice`)
      for (const f of fields) {
        assert.ok(['string', 'number', 'boolean', 'date', 'enum'].includes(f.type), `${trigger}.${f.path}`)
        if (f.type === 'enum') assert.ok(f.values && f.values.length > 0, `${trigger}.${f.path} has no values`)
      }
    }
  })

  test('the inventory event has its own fields, not an order’s', () => {
    const fields = byPath('inventory.updated')
    assert.equal(fields.get('inventoryQuantity')?.type, 'number')
    assert.equal(fields.get('inventoryQuantity')?.nullable, true)
    assert.equal(fields.get('reason')?.type, 'enum')
    assert.equal(fields.has('totalCents'), false)
  })
})
