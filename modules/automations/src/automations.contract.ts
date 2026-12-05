// The shapes of this module's API: what the Admin → Automations routes take and answer. Plain Zod, no oRPC or server code.
import { createSelectSchema } from 'drizzle-zod'
import { z } from 'zod'
import { automationRuns, automations } from './automations.schema'
import { AUTOMATION_TRIGGERS, conditionsSchema, stepsSchema } from './steps'

export const automationInput = z.object({
  name: z.string().trim().min(1, 'Give it a name').max(200),
  trigger: z.enum(AUTOMATION_TRIGGERS),
  conditions: conditionsSchema,
  steps: stepsSchema,
  active: z.boolean().optional(),
})

export const automationOutput = createSelectSchema(automations, {
  trigger: z.enum(AUTOMATION_TRIGGERS),
  conditions: conditionsSchema,
  steps: stepsSchema,
})

export const automationRunOutput = createSelectSchema(automationRuns)
