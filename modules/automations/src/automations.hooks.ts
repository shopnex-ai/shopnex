// Starts runs when an event is emitted. Listens to the hook of webhooks, so the event that a webhook would carry also starts
// the automations of the shop that wait for it (see defineHook in @shopnex/kit).
import { and, count, eq, gte, inArray } from 'drizzle-orm'
import { eventEmitted } from '@shopnex/webhooks'
import { automationRuns, automations } from './automations.schema'
import { log } from './log'
import { MAX_STARTS_PER_MINUTE } from './steps'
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
      // An automation whose own steps start it again (or another one that starts it) would fill the queue within
      // minutes: past the limit it is paused, and the run log says why
      const recent = await tx
        .select({ id: automationRuns.automationId, n: count() })
        .from(automationRuns)
        .where(
          and(
            inArray(
              automationRuns.automationId,
              started.map((a) => a.id),
            ),
            gte(automationRuns.createdAt, new Date(Date.now() - 60_000)),
          ),
        )
        .groupBy(automationRuns.automationId)
      const busy = new Set(recent.filter((r) => r.n >= MAX_STARTS_PER_MINUTE).map((r) => r.id))
      if (busy.size > 0) {
        const paused = started.filter((a) => busy.has(a.id))
        await tx
          .update(automations)
          .set({ active: false, updatedAt: new Date() })
          .where(
            inArray(
              automations.id,
              paused.map((a) => a.id),
            ),
          )
        await tx.insert(automationRuns).values(
          paused.map((a) => ({
            shopId,
            automationId: a.id,
            event,
            status: 'failed' as const,
            lastError: `Paused: it started ${MAX_STARTS_PER_MINUTE} runs within a minute. Check that its steps do not start it again, then turn it on.`,
          })),
        )
        log.warn({ shopId, automationIds: paused.map((a) => a.id) }, 'automation paused: too many runs')
      }
      const go = started.filter((a) => !busy.has(a.id))
      if (go.length === 0) return
      await tx
        .insert(automationRuns)
        .values(go.map((a) => ({ shopId, automationId: a.id, event, stepId: a.steps[0]?.id })))
    })
  } catch (error) {
    log.error({ err: error, shopId, topic }, 'could not start automations')
  }
})
