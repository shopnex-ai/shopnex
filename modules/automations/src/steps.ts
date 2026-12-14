// What an automation is made of, as the API takes it and as it is stored (jsonb). Plain Zod, no database or server code.
import { z } from 'zod'
import { WEBHOOK_TOPICS, type WebhookTopic } from '@shopnex/webhooks/schema'

// Limits that keep an automation, and what it costs the instance, small
export const MAX_STEPS = 20
export const MAX_CONDITIONS = 10
export const MAX_WAIT_MINUTES = 30 * 24 * 60
export const MAX_AUTOMATIONS_PER_SHOP = 50
/** More runs than this started by one automation within a minute is a loop or a flood: the automation is paused */
export const MAX_STARTS_PER_MINUTE = 300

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

// Every step has an id that stays with it: a run that sleeps in a wait remembers the step it is at by that id, so adding or
// removing a step in an automation with runs in flight cannot make them repeat or skip one. A caller that leaves it out gets one.
const stepId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, 'A step id is letters, digits, - and _ (up to 40)')
const id = () => stepId.default(() => crypto.randomUUID())

// The recipient of a step may use `{{ path }}` for a field of the event (`{{ email }}`)
const text = (max: number) => z.string().max(max)

export const waitStep = z.object({
  id: id(),
  type: z.literal('wait'),
  minutes: z.number().int().min(1).max(MAX_WAIT_MINUTES),
})
export const sendEmailStep = z.object({
  id: id(),
  type: z.literal('send_email'),
  // One of the shop's custom emails (Settings → Notifications → Your own emails), where its Liquid is managed
  templateId: z.uuid('Pick an email'),
  // An address, or `{{ path }}` for one in the event (`{{ email }}`)
  to: text(300).min(1),
})
export const httpRequestStep = z.object({
  id: id(),
  type: z.literal('http_request'),
  url: z.url({ protocol: /^https?$/ }).max(2000),
  // The JSON body is { automation, event }: what happened, so the receiver needs no mapping
})
// Sets a custom field (Settings → Custom fields) of the customer or the order the event is about; how a flow tags, flags or sorts
export const setFieldStep = z.object({
  id: id(),
  type: z.literal('set_field'),
  resource: z.enum(['customer', 'order']),
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/, 'A field key is lower case letters, digits and _')
    .max(64),
  value: z.union([z.string().max(1000), z.number(), z.boolean()]),
})

/** The steps that do something: what a branch holds, and what a flat automation is made of */
export const actionStep = z.discriminatedUnion('type', [waitStep, sendEmailStep, httpRequestStep, setFieldStep])
export type ActionStep = z.infer<typeof actionStep>

// If the conditions hold, the steps of `then` run, otherwise those of `else`; either may be empty. Both then go on with what follows
// the branch. A branch does not hold another branch: one level covers what a merchant draws, and a run's place stays an id.
export const branchStep = z.object({
  id: id(),
  type: z.literal('branch'),
  conditions: z.array(conditionSchema).min(1, 'Add a condition').max(MAX_CONDITIONS),
  then: z.array(actionStep).max(MAX_STEPS),
  else: z.array(actionStep).max(MAX_STEPS),
})

export const stepSchema = z.discriminatedUnion('type', [
  waitStep,
  sendEmailStep,
  httpRequestStep,
  setFieldStep,
  branchStep,
])
export type Step = z.infer<typeof stepSchema>
export type BranchStep = z.infer<typeof branchStep>
export const STEP_TYPES = [
  'wait',
  'send_email',
  'http_request',
  'set_field',
  'branch',
] as const satisfies readonly Step['type'][]

/** Every step of the automation, branches' own steps included, in the order they are drawn */
export function allSteps(steps: readonly Step[]): Step[] {
  return steps.flatMap((s) => (s.type === 'branch' ? [s, ...s.then, ...s.else] : [s]))
}

export const stepsSchema = z
  .array(stepSchema)
  .min(1, 'Add at least one step')
  .superRefine((steps, ctx) => {
    const all = allSteps(steps)
    if (all.length > MAX_STEPS) ctx.addIssue({ code: 'custom', message: `At most ${MAX_STEPS} steps` })
    const seen = new Set<string>()
    for (const s of all) {
      if (seen.has(s.id)) ctx.addIssue({ code: 'custom', message: `Two steps share the id ${s.id}` })
      seen.add(s.id)
    }
  })
export const conditionsSchema = z.array(conditionSchema).max(MAX_CONDITIONS)

export interface StepNode {
  step: Step
  /** The step that follows it (the one after its branch, for the last of a branch's steps), or null at the end */
  next: string | null
}

/** Where each step leads: what a run needs to go from one to the next without walking the lists again */
export function indexSteps(steps: readonly Step[]): Map<string, StepNode> {
  const nodes = new Map<string, StepNode>()
  const link = (list: readonly Step[], after: string | null) => {
    list.forEach((step, i) => {
      const next = list[i + 1]?.id ?? after
      nodes.set(step.id, { step, next })
      if (step.type === 'branch') {
        link(step.then, next)
        link(step.else, next)
      }
    })
  }
  link(steps, null)
  return nodes
}
