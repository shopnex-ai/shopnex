import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { db } from '@shopnex/db'
import { createProcedures, pagination } from '@shopnex/rpc'
import * as automationService from './automations.service'
import { automationInput, automationOutput, automationRunOutput } from './automations.contract'

const { shopManager } = createProcedures()

const id = z.object({ id: z.uuid() })
const found = <T>(row: T | null) => {
  if (!row) throw new ORPCError('NOT_FOUND')
  return row
}

// Admin → Automations: owners and admins of the shop build them (an automation acts for the shop: emails, requests)
export const automations = {
  list: shopManager
    .route({ method: 'GET', path: '/admin/automations' })
    .output(z.array(automationOutput))
    .handler(({ context }) => automationService.list(context.shop.id, db)),
  get: shopManager
    .route({ method: 'GET', path: '/admin/automations/{id}' })
    .output(automationOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await automationService.get(context.shop.id, input.id, db))),
  create: shopManager
    .route({ method: 'POST', path: '/admin/automations' })
    .output(automationOutput)
    .input(automationInput)
    .handler(({ input, context }) => automationService.create(context.shop.id, input, db)),
  update: shopManager
    .route({ method: 'PATCH', path: '/admin/automations/{id}' })
    .output(automationOutput)
    .input(id.extend(automationInput.partial().shape))
    .handler(async ({ input: { id, ...patch }, context }) =>
      found(await automationService.update(context.shop.id, id, patch, db)),
    ),
  delete: shopManager
    .route({ method: 'DELETE', path: '/admin/automations/{id}' })
    .output(automationOutput)
    .input(id)
    .handler(async ({ input, context }) => found(await automationService.remove(context.shop.id, input.id, db))),
  runs: shopManager
    .route({ method: 'GET', path: '/admin/automations/{automationId}/runs' })
    .output(z.object({ items: z.array(automationRunOutput), total: z.number().int() }))
    .input(pagination.extend({ automationId: z.uuid() }))
    .handler(async ({ input, context }) => found(await automationService.listRuns(context.shop.id, input, db))),
}
