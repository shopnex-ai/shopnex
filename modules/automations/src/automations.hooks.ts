// Starts runs when an event is emitted. Listens to the hook of webhooks, so the event that a webhook would carry also starts
// the automations of the shop that wait for it (see defineHook in @shopnex/kit).
import { and, eq } from 'drizzle-orm'
import { eventEmitted } from '@shopnex/webhooks'
import { automationRuns, automations } from './automations.schema'
import { log } from './log'
import { matches } from './template'

eventEmitted.on('automations.start', async (conn, { shopId, topic, data }) => {
  // Erasing a person's data must not start anything that copies it elsewhere
  if (topic === 'customer.erased') return
  // In a savepoint: a failure here must not abort the transaction of the order or checkout that emitted the event
  try {
    await conn.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(automations)
        .where(and(eq(automations.shopId, shopId), eq(automations.trigger, topic), eq(automations.active, true)))
      if (rows.length === 0) return
      // Through JSON: dates and the like become what a step will read later, whatever the payload was made of
      const event = JSON.parse(JSON.stringify(await data())) as unknown
      const started = rows.filter((a) => matches(a.conditions, event))
      if (started.length === 0) return
      await tx
        .insert(automationRuns)
        .values(started.map((a) => ({ shopId, automationId: a.id, event, stepId: a.steps[0]?.id })))
    })
  } catch (error) {
    log.error({ err: error, shopId, topic }, 'could not start automations')
  }
})
