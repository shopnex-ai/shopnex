// The fields an automation can use for each event: what the condition picker offers, and what `{{ field }}` in a step can name.
// Read from the same schemas the docs and the e2e test check real payloads against (webhook-payloads.ts), so this list cannot say a
// field exists when the event does not carry it.
import { z } from 'zod'
import { AUTOMATION_TRIGGERS, type AutomationTrigger } from '@shopnex/automations/steps'
import { shopManager } from './orpc'
import { webhookPayloads } from './webhook-payloads'

export const FIELD_TYPES = ['string', 'number', 'boolean', 'date', 'enum'] as const
export type FieldType = (typeof FIELD_TYPES)[number]

export const automationFieldOutput = z.object({
  /** Dotted path into the event: `customer.name` */
  path: z.string(),
  type: z.enum(FIELD_TYPES),
  /** For `enum`: what the field can be */
  values: z.array(z.string()).optional(),
  /** A field that can be empty (a guest order has no customer) */
  nullable: z.boolean(),
})
export type AutomationField = z.infer<typeof automationFieldOutput>

interface JsonSchema {
  type?: string | string[]
  format?: string
  enum?: unknown[]
  properties?: Record<string, JsonSchema>
  anyOf?: JsonSchema[]
  oneOf?: JsonSchema[]
  items?: JsonSchema
}

// A schema that is "X or null" is X, nullable
function unwrap(schema: JsonSchema): { schema: JsonSchema; nullable: boolean } {
  const variants = schema.anyOf ?? schema.oneOf
  if (variants) {
    const nonNull = variants.filter((v) => v.type !== 'null')
    const [only] = nonNull
    if (only && nonNull.length === 1) return { schema: only, nullable: nonNull.length < variants.length }
    return { schema, nullable: false }
  }
  if (Array.isArray(schema.type)) {
    const nonNull = schema.type.filter((t) => t !== 'null')
    if (nonNull.length === 1)
      return { schema: { ...schema, type: nonNull[0] }, nullable: nonNull.length < schema.type.length }
  }
  return { schema, nullable: false }
}

// Plumbing a merchant has no use for in a condition
const INTERNAL = new Set(['shopId', 'userId', 'channelId'])

// What a single value can be compared as; undefined for lists and free-form objects (a condition compares one value)
function leaf(field: JsonSchema): Pick<AutomationField, 'type' | 'values'> | undefined {
  // An enum of text: what the field can be (anything else with `enum` is left out)
  const values = field.enum?.filter((v): v is string => typeof v === 'string')
  if (values?.length && values.length === field.enum?.length) return { type: 'enum', values }
  if (field.type === 'string') return { type: field.format === 'date-time' ? 'date' : 'string' }
  if (field.type === 'number' || field.type === 'integer') return { type: 'number' }
  if (field.type === 'boolean') return { type: 'boolean' }
  return undefined
}

function collect(schema: JsonSchema, prefix: string, inheritedNullable: boolean, out: AutomationField[]) {
  for (const [name, raw] of Object.entries(schema.properties ?? {})) {
    if (INTERNAL.has(name)) continue
    const { schema: field, nullable } = unwrap(raw)
    const path = `${prefix}${name}`
    const isNullable = nullable || inheritedNullable
    if (field.properties) {
      // An object: its own fields (`customer.name`), not the object itself
      collect(field, `${path}.`, isNullable, out)
      continue
    }
    const kind = leaf(field)
    if (kind) out.push({ path, ...kind, nullable: isNullable })
  }
}

const cache = new Map<AutomationTrigger, AutomationField[]>()

/** The fields the event of `trigger` carries, in the order its schema declares them */
export function fieldsOfTrigger(trigger: AutomationTrigger): AutomationField[] {
  const cached = cache.get(trigger)
  if (cached) return cached
  const json = z.toJSONSchema(webhookPayloads[trigger], {
    io: 'output',
    unrepresentable: 'any',
    // Dates are sent as ISO strings
    override: (ctx) => {
      if (ctx.zodSchema._zod.def.type === 'date') Object.assign(ctx.jsonSchema, { type: 'string', format: 'date-time' })
    },
  }) as JsonSchema
  const fields: AutomationField[] = []
  collect(json, '', false, fields)
  cache.set(trigger, fields)
  return fields
}

// Not in the automations module: it would have to import the payload schemas of orders, catalog and customers, which sit below it
export const automationFields = {
  fields: shopManager
    .route({ method: 'GET', path: '/admin/automation-fields' })
    .output(z.array(automationFieldOutput))
    .input(z.object({ trigger: z.enum(AUTOMATION_TRIGGERS) }))
    .handler(({ input }) => fieldsOfTrigger(input.trigger)),
}
