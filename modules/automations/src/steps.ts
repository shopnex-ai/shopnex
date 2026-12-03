// What an automation is made of, as the API takes it and as it is stored (jsonb). Plain Zod, no database or server code.
import { z } from 'zod'
import { WEBHOOK_TOPICS, type WebhookTopic } from '@shopnex/webhooks/schema'

// Limits that keep an automation, and what it costs the instance, small
export const MAX_STEPS = 20
export const MAX_CONDITIONS = 10
export const MAX_WAIT_MINUTES = 30 * 24 * 60
export const MAX_AUTOMATIONS_PER_SHOP = 50

export const TRIGGER_TOPICS = WEBHOOK_TOPICS
// `customer.erased` is how a shop deletes someone's data: nothing may react to it by writing that data somewhere else
export const AUTOMATION_TRIGGERS = WEBHOOK_TOPICS.filter(
  (t): t is Exclude<WebhookTopic, 'customer.erased'> => t !== 'customer.erased',
)
export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number]

export const CONDITION_OPERATORS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'exists'] as const
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number]

// A field of the event, as a dotted path (`customer.email`, `totalCents`), compared with a value. `exists` takes none.
export const conditionSchema = z.object({
  path: z.string().trim().min(1).max(200),
  op: z.enum(CONDITION_OPERATORS),
  value: z.union([z.string().max(500), z.number(), z.boolean()]).optional(),
})
export type Condition = z.infer<typeof conditionSchema>

// The recipient of a step may use `{{ path }}` for a field of the event (`{{ email }}`)
const text = (max: number) => z.string().max(max)

export const waitStep = z.object({
  type: z.literal('wait'),
  minutes: z.number().int().min(1).max(MAX_WAIT_MINUTES),
})
export const sendEmailStep = z.object({
  type: z.literal('send_email'),
  // One of the shop's custom emails (Settings → Notifications → Your own emails), where its Liquid is managed
  templateId: z.uuid('Pick an email'),
  // An address, or `{{ path }}` for one in the event (`{{ email }}`)
  to: text(300).min(1),
})
export const httpRequestStep = z.object({
  type: z.literal('http_request'),
  url: z.url({ protocol: /^https?$/ }).max(2000),
  // The JSON body is { automation, event }: what happened, so the receiver needs no mapping
})

export const stepSchema = z.discriminatedUnion('type', [waitStep, sendEmailStep, httpRequestStep])
export type Step = z.infer<typeof stepSchema>
export const STEP_TYPES = ['wait', 'send_email', 'http_request'] as const satisfies readonly Step['type'][]

export const stepsSchema = z.array(stepSchema).min(1, 'Add at least one step').max(MAX_STEPS)
export const conditionsSchema = z.array(conditionSchema).max(MAX_CONDITIONS)
