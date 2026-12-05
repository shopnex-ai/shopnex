// Runs the steps of the runs that are due. One pass claims due rows (SKIP LOCKED, so several app instances can run side by side)
// and takes each as far as it goes: steps that finish at once follow each other, a wait puts the run to sleep in its row.
// A step is tried again with growing delays; a crash between a step and the save of its result repeats that step once
// (at least once, like webhook deliveries).
import { and, eq, inArray, lt, lte, ne, sql } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { automationRuns, automations, type Automation, type AutomationRun } from './automations.schema'
import { log } from './log'
import { indexSteps, type ActionStep } from './steps'
import { getPath, matches, render } from './template'

// Wait after the nth failed try of a step; one more failure after the last is final (5 tries over ~3h)
export const RETRY_DELAYS_S = [60, 5 * 60, 30 * 60, 2 * 3600]
// A claimed row is invisible to other workers this long; if this process dies mid-run it is picked up after it
const LEASE_MS = 120_000
const BATCH = 10
export const HTTP_TIMEOUT_MS = 10_000
// Finished runs are kept this long for the run log
export const RETENTION_MS = 30 * 24 * 3600_000

/** What the steps need from outside: given by the server (and by the tests), so the engine imports neither email nor the network */
export type EmailOutcome =
  { status: 'queued' | 'suppressed' | 'off' | 'missing' } | { status: 'invalid'; message: string }

export type FieldOutcome = { status: 'set' | 'unchanged' | 'missing' } | { status: 'invalid'; message: string }

/** What the engine asks of `fetch` (the server gives the global one, or one that connects only to checked addresses) */
export type HttpFetch = (
  url: URL,
  init: { method: string; headers: Record<string, string>; body: string; redirect: 'manual'; signal: AbortSignal },
) => Promise<Response>

export interface Deps {
  /** Queues one of the shop's custom emails for `to`, with the event to fill in (the email module renders it) */
  sendTemplate: (
    shopId: string,
    email: { templateId: string; to: string; event: unknown },
    conn: Conn,
  ) => Promise<EmailOutcome>
  /** Sets a custom field of a customer or an order. 'unchanged': it already had that value (nothing was written, so nothing was emitted) */
  setField: (
    shopId: string,
    field: { resource: 'customer' | 'order'; id: string; key: string; value: string | number | boolean },
    conn: Conn,
  ) => Promise<FieldOutcome>
  /** Throws for an address a step must not call (the platform's own network in multi-tenant mode) */
  assertUrl: (url: URL) => Promise<void>
  fetch: HttpFetch
}

/** A failure that another try cannot fix (no address to write to): the run stops there */
class StepError extends Error {}

// The customer or the order the event is about: a customer or an order event is about its own record, and an order carries its customer
function targetOf(resource: 'customer' | 'order', trigger: string, event: unknown) {
  const own = getPath(event, 'id')
  const id =
    resource === 'order'
      ? trigger.startsWith('order.')
        ? own
        : undefined
      : (getPath(event, 'customer.id') ?? (trigger.startsWith('customer.') ? own : undefined))
  return typeof id === 'string' ? id : undefined
}

async function runStep(step: ActionStep, run: AutomationRun, automation: Automation, deps: Deps, conn: Conn) {
  if (step.type === 'send_email') {
    const to = render(step.to, run.event).trim()
    if (!/^[^\s@]+@[^\s@]+$/.test(to)) throw new StepError(`"${to}" is not an email address`)
    const result = await deps.sendTemplate(run.shopId, { templateId: step.templateId, to, event: run.event }, conn)
    // Queued, or the person opted out (nothing to send, and not a failure); the rest cannot be fixed by trying again
    if (result.status === 'off') throw new StepError('Email is off: set it up under Settings → Email')
    if (result.status === 'missing') throw new StepError('The email was deleted: pick another one')
    if (result.status === 'invalid') throw new StepError(`The email does not render: ${result.message}`)
  } else if (step.type === 'set_field') {
    const id = targetOf(step.resource, automation.trigger, run.event)
    if (!id) throw new StepError(`This event has no ${step.resource} to set a field on`)
    const result = await deps.setField(
      run.shopId,
      { resource: step.resource, id, key: step.key, value: step.value },
      conn,
    )
    if (result.status === 'missing') throw new StepError(`The ${step.resource} no longer exists`)
    if (result.status === 'invalid') throw new StepError(result.message)
  } else if (step.type === 'http_request') {
    const url = new URL(step.url)
    await deps.assertUrl(url)
    const res = await deps.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ automation: { id: automation.id, name: automation.name }, event: run.event }),
      // A redirect isn't a success; following it would also bypass the address check
      redirect: 'manual',
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
    if (!res.ok) {
      const text = (await res.text().catch(() => '')).slice(0, 300)
      throw new Error(`${url.host} answered ${res.status}${text ? `: ${text}` : ''}`)
    }
  }
}

// Round-robin over shops: the first due run of every shop, then the second of every shop, and so on, up to BATCH. One shop
// that queues thousands of runs takes its share of each pass, not all of it. A lone shop still gets the whole batch.
async function claim(conn: Conn): Promise<AutomationRun[]> {
  return conn.transaction(async (tx) => {
    const ranked = tx
      .select({
        id: automationRuns.id,
        nextRunAt: automationRuns.nextRunAt,
        rank: sql<number>`row_number() over (partition by ${automationRuns.shopId} order by ${automationRuns.nextRunAt})`.as(
          'rank',
        ),
      })
      .from(automationRuns)
      .where(and(eq(automationRuns.status, 'pending'), lte(automationRuns.nextRunAt, sql`now()`)))
      .as('ranked')
    const candidates = await tx
      .select({ id: ranked.id })
      .from(ranked)
      .orderBy(ranked.rank, ranked.nextRunAt)
      .limit(BATCH)
    if (candidates.length === 0) return []
    // Locked only now (a window cannot be locked), and checked again: another worker may have taken some meanwhile
    const due = await tx
      .select({ id: automationRuns.id })
      .from(automationRuns)
      .where(
        and(
          inArray(
            automationRuns.id,
            candidates.map((c) => c.id),
          ),
          eq(automationRuns.status, 'pending'),
          lte(automationRuns.nextRunAt, sql`now()`),
        ),
      )
      .for('update', { skipLocked: true })
    if (due.length === 0) return []
    return tx
      .update(automationRuns)
      .set({ nextRunAt: sql`now() + ${LEASE_MS} * interval '1 millisecond'` })
      .where(
        inArray(
          automationRuns.id,
          due.map((d) => d.id),
        ),
      )
      .returning()
  })
}

const save = (conn: Conn, id: string, patch: Partial<typeof automationRuns.$inferInsert>) =>
  conn
    .update(automationRuns)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(automationRuns.id, id))

async function advance(run: AutomationRun, automation: Automation | undefined, deps: Deps, conn: Conn) {
  if (!automation?.active) {
    await save(conn, run.id, {
      status: 'cancelled',
      lastError: automation ? 'Automation turned off' : 'Automation deleted',
    })
    return
  }
  const nodes = indexSteps(automation.steps)
  const start = run.stepId ?? automation.steps[0]?.id
  if (!start || !nodes.has(start)) {
    // The step this run was waiting at was removed from the automation
    await save(conn, run.id, { status: 'cancelled', lastError: 'The automation was changed: this step was removed' })
    return
  }
  let current: string = start
  let attempts = run.attempts
  const finish = () => save(conn, run.id, { status: 'succeeded', stepId: null, attempts: 0, lastError: null })
  // Steps that finish at once follow each other here; the loop ends in a wait, a failure or the end
  for (;;) {
    const { step, next } = nodes.get(current)!
    if (step.type === 'wait') {
      // A wait that ends the automation has nothing after it: finish now rather than wake up for nothing
      if (!next) return finish()
      const nextRunAt = new Date(Date.now() + step.minutes * 60_000)
      await save(conn, run.id, { stepId: next, attempts: 0, nextRunAt, lastError: null })
      return
    }
    if (step.type === 'branch') {
      // The steps of the side that holds, then what follows the branch (a side may be empty)
      const side = matches(step.conditions, run.event) ? step.then : step.else
      const first = side[0]?.id ?? next
      if (!first) return finish()
      current = first
      continue
    }
    try {
      await runStep(step, { ...run, stepId: current }, automation, deps, conn)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      attempts += 1
      const retryIn = error instanceof StepError ? undefined : RETRY_DELAYS_S[attempts - 1]
      if (retryIn === undefined) {
        await save(conn, run.id, { status: 'failed', stepId: current, attempts, lastError: message })
      } else {
        await save(conn, run.id, {
          stepId: current,
          attempts,
          lastError: message,
          nextRunAt: new Date(Date.now() + retryIn * 1000),
        })
      }
      return
    }
    if (!next) return finish()
    current = next
    attempts = 0
    await save(conn, run.id, { stepId: current, attempts, lastError: null })
  }
}

/** One pass: runs what is due. Returns how many runs it took. */
export async function processDue(deps: Deps, conn: Conn) {
  const runs = await claim(conn)
  if (runs.length === 0) return 0
  const ids = [...new Set(runs.map((r) => r.automationId))]
  const rows = await conn.select().from(automations).where(inArray(automations.id, ids))
  const byId = new Map(rows.map((a) => [a.id, a]))
  await Promise.all(
    runs.map((run) =>
      advance(run, byId.get(run.automationId), deps, conn).catch((error) =>
        // The row keeps its lease, so it is tried again once that runs out
        log.error({ err: error, runId: run.id }, 'automation run failed unexpectedly'),
      ),
    ),
  )
  return runs.length
}

export const BATCH_SIZE = BATCH

export async function pruneFinished(conn: Conn) {
  await conn
    .delete(automationRuns)
    .where(and(ne(automationRuns.status, 'pending'), lt(automationRuns.updatedAt, new Date(Date.now() - RETENTION_MS))))
}
