// Business logic only — no HTTP / oRPC / Hono imports in this module.
// Every query is scoped by shopId; there is deliberately no unscoped variant.
import { and, asc, eq, sql } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { CustomFieldError } from './custom-fields.errors'
import {
  customFieldDefinitions,
  type CustomFieldDefinition,
  type CustomFieldResource,
  type CustomFieldType,
} from './custom-fields.schema'
import { type CustomFieldValue, type CustomFieldValues } from './custom-fields.schema'

export interface CustomFieldInput {
  resource: CustomFieldResource
  key: string
  label: string
  type: CustomFieldType
  /** The allowed values of a `choice` field; required for it and refused for the other types */
  options?: string[]
  storefront?: boolean
}

// The key, resource and type are fixed once created (values already stored depend on them)
// Choices can be added, never removed (values already saved may use them)
export type CustomFieldPatch = Partial<Pick<CustomFieldDefinition, 'label' | 'storefront' | 'position' | 'options'>>

/** What a request sends: a value sets the field, null clears it, keys left out stay as they are */
export type CustomFieldUpdates = Record<string, CustomFieldValue | null>

export const MAX_TEXT = 1000

// The tables that hold each resource's values, by name: custom-fields sits below the modules that own them (products, orders and
// customers all call it), so it cannot import their tables. Every one has `shop_id` and `custom_fields`; a test per resource pins this.
const TABLE_OF = {
  product: 'products',
  order: 'orders',
  customer: 'customers',
} as const satisfies Record<CustomFieldResource, string>

export async function list(shopId: string, resource: CustomFieldResource | undefined, conn: Conn) {
  return conn
    .select()
    .from(customFieldDefinitions)
    .where(
      and(
        eq(customFieldDefinitions.shopId, shopId),
        resource ? eq(customFieldDefinitions.resource, resource) : undefined,
      ),
    )
    .orderBy(
      asc(customFieldDefinitions.resource),
      asc(customFieldDefinitions.position),
      asc(customFieldDefinitions.createdAt),
    )
}

const invalid = (message: string) => new CustomFieldError('INVALID_VALUE', message)

function cleanOptions(type: CustomFieldType, options: string[] | undefined) {
  const clean = [...new Set((options ?? []).map((o) => o.trim()).filter(Boolean))]
  if (type !== 'choice') {
    if (clean.length) throw invalid('Only a choice field has options')
    return clean
  }
  if (!clean.length) throw invalid('A choice field needs at least one option')
  if (clean.length > 50 || clean.some((o) => o.length > 100)) throw invalid('Up to 50 options of 100 characters')
  return clean
}

export async function create(shopId: string, input: CustomFieldInput, conn: Conn) {
  const existing = await list(shopId, input.resource, conn)
  const [row] = await conn
    .insert(customFieldDefinitions)
    .values({
      ...input,
      options: cleanOptions(input.type, input.options),
      shopId,
      position: existing.reduce((max, f) => Math.max(max, f.position), -1) + 1,
    })
    .onConflictDoNothing()
    .returning()
  if (!row)
    throw new CustomFieldError('KEY_TAKEN', `A ${input.resource} field with the key "${input.key}" already exists`)
  return row
}

// Null when not found
export async function update(shopId: string, id: string, patch: CustomFieldPatch, conn: Conn) {
  if (patch.options) {
    const [current] = await conn
      .select()
      .from(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.shopId, shopId), eq(customFieldDefinitions.id, id)))
    if (!current) return null
    const options = cleanOptions(current.type, patch.options)
    if (current.options.some((o) => !options.includes(o))) throw invalid('Options can be added but not removed')
    patch = { ...patch, options }
  }
  const [row] = await conn
    .update(customFieldDefinitions)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(customFieldDefinitions.shopId, shopId), eq(customFieldDefinitions.id, id)))
    .returning()
  return row ?? null
}

// Deletes the definition and the values stored under its key. Null when not found.
export async function remove(shopId: string, id: string, conn: Conn) {
  return conn.transaction(async (tx) => {
    const [row] = await tx
      .delete(customFieldDefinitions)
      .where(and(eq(customFieldDefinitions.shopId, shopId), eq(customFieldDefinitions.id, id)))
      .returning()
    if (!row) return null
    await tx.execute(sql`
      update ${sql.identifier(TABLE_OF[row.resource])}
      set custom_fields = custom_fields - ${row.key}::text
      where shop_id = ${shopId} and custom_fields ? ${row.key}::text`)
    return row
  })
}

function check(def: CustomFieldDefinition, value: CustomFieldValue): CustomFieldValue {
  const bad = (why: string) => new CustomFieldError('INVALID_VALUE', `Custom field "${def.key}" (${def.type}): ${why}`)
  switch (def.type) {
    case 'text': {
      if (typeof value !== 'string') throw bad('expected text')
      if (value.length > MAX_TEXT) throw bad(`at most ${String(MAX_TEXT)} characters`)
      return value
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) throw bad('expected a number')
      return value
    }
    case 'boolean': {
      if (typeof value !== 'boolean') throw bad('expected true or false')
      return value
    }
    case 'choice': {
      if (typeof value !== 'string' || !def.options.includes(value)) {
        throw bad(`expected one of: ${def.options.join(', ')}`)
      }
      return value
    }
    case 'file':
      return checkFile(value, bad)
  }
}

// The URL an upload (Admin API: files) answers with
function checkFile(value: CustomFieldValue, bad: (why: string) => CustomFieldError): string {
  if (typeof value !== 'string' || value.length > 2000) throw bad('expected the URL of an uploaded file')
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw bad('expected an absolute http(s) URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw bad('expected an absolute http(s) URL')
  return value
}

/**
 * The values a record ends up with after `updates` are applied to its `current` ones: each value is checked against
 * the field's type, null clears a field, and a key without a definition is rejected.
 */
export async function merge(
  shopId: string,
  resource: CustomFieldResource,
  updates: CustomFieldUpdates,
  current: CustomFieldValues = {},
  conn: Conn,
): Promise<CustomFieldValues> {
  const keys = Object.keys(updates)
  if (!keys.length) return current
  const defs = new Map((await list(shopId, resource, conn)).map((d) => [d.key, d]))
  const next = new Map(Object.entries(current))
  for (const key of keys) {
    const def = defs.get(key)
    if (!def) throw new CustomFieldError('INVALID_VALUE', `There is no ${resource} custom field "${key}"`)
    const value = updates[key]
    if (value === null || value === undefined) next.delete(key)
    else next.set(key, check(def, value))
  }
  return Object.fromEntries(next)
}

/**
 * `merge` for a buyer on the storefront: only fields shown on the storefront can be set, so a visitor can't write to
 * the merchant's internal ones. Anything else is refused like a key without a definition.
 */
export async function mergeFromStorefront(
  shopId: string,
  resource: CustomFieldResource,
  updates: CustomFieldUpdates,
  current: CustomFieldValues = {},
  conn: Conn,
): Promise<CustomFieldValues> {
  const keys = Object.keys(updates)
  if (!keys.length) return current
  const open = new Set((await list(shopId, resource, conn)).filter((d) => d.storefront).map((d) => d.key))
  for (const key of keys) {
    if (!open.has(key)) throw new CustomFieldError('INVALID_VALUE', `There is no ${resource} custom field "${key}"`)
  }
  return merge(shopId, resource, updates, current, conn)
}

/** `values` without the keys that have no definition any more (a field deleted since they were saved) */
export async function dropUndefined(
  shopId: string,
  resource: CustomFieldResource,
  values: CustomFieldValues,
  conn: Conn,
): Promise<CustomFieldValues> {
  if (!Object.keys(values).length) return values
  const keys = new Set((await list(shopId, resource, conn)).map((d) => d.key))
  return Object.fromEntries(Object.entries(values).filter(([key]) => keys.has(key)))
}

/** The fields themes and the Storefront API may show for `resource`: storefront-visible definitions, non-empty values */
export async function storefrontView(
  shopId: string,
  resource: CustomFieldResource,
  conn: Conn,
): Promise<(values: CustomFieldValues) => CustomFieldValues> {
  const keys = (await list(shopId, resource, conn)).filter((d) => d.storefront).map((d) => d.key)
  return (values) =>
    Object.fromEntries(
      keys.flatMap((key) => {
        const value = values[key]
        return value === undefined ? [] : [[key, value]]
      }),
    )
}

/**
 * Conditions for filtering a list by custom field values: "key:value" pairs, all of which must match. With
 * `storefrontOnly`, a key that is not shown on the storefront matches nothing, so private values can't be probed.
 */
export async function parseFilters(
  shopId: string,
  resource: CustomFieldResource,
  pairs: string[],
  opts: { storefrontOnly?: boolean } = {},
  conn: Conn,
): Promise<Record<string, string>> {
  if (!pairs.length) return {}
  const defs = new Map(
    (await list(shopId, resource, conn)).filter((d) => !opts.storefrontOnly || d.storefront).map((d) => [d.key, d]),
  )
  const filters: Record<string, string> = {}
  for (const pair of pairs) {
    const at = pair.indexOf(':')
    const key = pair.slice(0, at)
    if (at < 1 || !defs.has(key)) throw invalid(`There is no ${resource} custom field to filter by in "${pair}"`)
    filters[key] = pair.slice(at + 1)
  }
  return filters
}
