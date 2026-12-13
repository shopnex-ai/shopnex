// A customer's export and erasure only cover the columns somebody remembered. This fails when a column that looks like
// personal data (an email, a phone number, an address, an IP address) appears in a table that is not accounted for
// below, so adding one forces a decision: handle it in modules/privacy/src/privacy.ts, or say here why not.
// It reads the schema only: no server, no database.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { existsSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as core from '@shopnex/core/schema'

// The foundation tables, and the ones a module owns (modules/<name>/src/*.schema.ts): a table cannot leave the check by moving
const modulesDir = fileURLToPath(new URL('../../modules/', import.meta.url))
const moduleSchemaFiles = readdirSync(modulesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(`${modulesDir}${entry.name}/src`))
  .flatMap((entry) =>
    readdirSync(`${modulesDir}${entry.name}/src`)
      .filter((file) => file.endsWith('.schema.ts'))
      .map((file) => `${modulesDir}${entry.name}/src/${file}`),
  )
const moduleSchemas = await Promise.all(
  moduleSchemaFiles.map((file) => import(file) as Promise<Record<string, unknown>>),
)
const schema: Record<string, unknown> = Object.assign({}, core, ...moduleSchemas)

const LOOKS_PERSONAL = /email|phone|address|ip_address|user_agent|first_name|last_name/

/** Exported by `privacyService.exportData` and removed or anonymized by `privacyService.erase` */
const HANDLED: Record<string, string> = {
  'customers.email': 'the record: deleted',
  'customers.phone': 'the record: deleted',
  'orders.email': 'anonymized, the order stays as a record',
  'orders.phone': 'anonymized',
  'orders.shipping_address': 'anonymized; the country and region stay for tax',
  'orders.billing_address': 'anonymized; the country and region stay for tax',
  'carts.email': 'cleared',
  'customer_login_codes.email':
    'deleted with the customer; a hashed code that lives ten minutes, so it is not exported',
  'gift_cards.recipient_email': 'cleared: the card keeps its balance and loses who it was for',
  'user.email': "the storefront login: deleted with the customer unless it is staff's or another shop's",
  'session.ip_address': "deleted with the login's sessions",
  'session.user_agent': "deleted with the login's sessions",
}

/** Looks personal and is deliberately not erased with a customer */
const LEFT_ALONE: Record<string, string> = {
  'email_suppressions.email': 'the unsubscribe list stays after an erasure: it is how a "no" is honoured',
  'shop_invitations.email': 'an invitation to join the staff, not a customer',
  'shops.checkout_address2': "the shop's rule (hidden, optional or required) for the buyer's field, not a buyer's data",
  'shops.checkout_phone': "the shop's rule (hidden, optional or required) for the buyer's field, not a buyer's data",
  'shops.business_address': "the business's own address, printed on its invoices",
  'user.email_verified': 'a flag, personal data only together with the email next to it',
}

function personalColumns() {
  const found = new Set<string>()
  for (const value of Object.values(schema)) {
    let table: ReturnType<typeof getTableConfig>
    try {
      table = getTableConfig(value as never)
    } catch {
      continue // not a table (a type, an enum, a helper)
    }
    for (const column of table.columns) {
      if (LOOKS_PERSONAL.test(column.name)) found.add(`${table.name}.${column.name}`)
    }
  }
  return found
}

describe('personal data columns', () => {
  test('every column that looks like personal data is handled by the export and erasure, or left alone on purpose', () => {
    const known = new Set([...Object.keys(HANDLED), ...Object.keys(LEFT_ALONE)])
    const unknown = [...personalColumns()].filter((c) => !known.has(c))
    assert.deepEqual(
      unknown,
      [],
      `New columns that look like personal data: ${unknown.join(', ')}. Add them to the export and the erasure in ` +
        'modules/privacy/src/privacy.ts and list them in HANDLED here, or list them in LEFT_ALONE with the reason.',
    )
  })

  test('nothing listed here is gone from the schema', () => {
    const found = personalColumns()
    const stale = [...Object.keys(HANDLED), ...Object.keys(LEFT_ALONE)].filter((c) => !found.has(c))
    assert.deepEqual(stale, [], `Listed but no longer in the schema (remove them): ${stale.join(', ')}`)
  })

  test('a column is not both handled and left alone', () => {
    assert.deepEqual(
      Object.keys(HANDLED).filter((c) => c in LEFT_ALONE),
      [],
    )
  })
})
