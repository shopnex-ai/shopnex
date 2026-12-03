// Runs the steps of the runs that are due. One pass claims due rows (SKIP LOCKED, so several app instances can run side by side)
// and takes each as far as it goes: steps that finish at once follow each other, a wait puts the run to sleep in its row.
// A step is tried again with growing delays; a crash between a step and the save of its result repeats that step once
// (at least once, like webhook deliveries).
import { and, eq, inArray, lt, lte, ne, sql } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { automationRuns, automations, type Automation, type AutomationRun } from './automations.schema'
import { log } from './log'
import type { Step } from './steps'
import { render } from './template'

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

export interface Deps {
  /** Queues one of the shop's custom emails for `to`, with the event to fill in (the email module renders it) */
  sendTemplate: (
    shopId: string,
    email: { templateId: string; to: string; event: unknown },
    conn: Conn,
  ) => Promise<EmailOutcome>
  /** Throws for an address a step must not call (the platform's own network in multi-tenant mode) */
  assertUrl: (url: URL) => Promise<void>
  fetch: typeof fetch
}

/** A failure that another try cannot fix (no address to write to): the run stops there */
class StepError extends Error {}

async function runStep(step: Step, run: AutomationRun, automation: Automation, deps: Deps, conn: Conn) {
  if (step.type === 'send_email') {
    const to = render(step.to, run.event).trim()
    if (!/^[^\s@]+@[^\s@]+$/.test(to)) throw new StepError(`"${to}" is not an email address`)
    const result = await deps.sendTemplate(run.shopId, { templateId: step.templateId, to, event: run.event }, conn)
    // Queued, or the person opted out (nothing to send, and not a failure); the rest cannot be fixed by trying again
    if (result.status === 'off') throw new StepError('Email is off: set it up under Settings → Email')
    if (result.status === 'missing') throw new StepError('The email was deleted: pick another one')
    if (result.status === 'invalid') throw new StepError(`The email does not render: ${result.message}`)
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

async function claim(conn: Conn): Promise<AutomationRun[]> {
  return conn.transaction(async (tx) => {
    const due = await tx
      .select({ id: automationRuns.id })
      .from(automationRuns)
      .where(and(eq(automationRuns.status, 'pending'), lte(automationRuns.nextRunAt, sql`now()`)))
      .orderBy(automationRuns.nextRunAt)
      .limit(BATCH)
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
  let { stepIndex, attempts } = run
  // Steps that finish at once follow each other here; the loop ends in a wait, a failure or the end
  for (;;) {
    const step = automation.steps[stepIndex]
    if (!step) {
      await save(conn, run.id, { status: 'succeeded', stepIndex, attempts: 0, lastError: null })
      return
    }
    if (step.type === 'wait') {
      const nextRunAt = new Date(Date.now() + step.minutes * 60_000)
      stepIndex += 1
      await save(conn, run.id, { stepIndex, attempts: 0, nextRunAt, lastError: null })
      // A wait that ends the automation has nothing after it: finish now rather than wake up for nothing
      if (!automation.steps[stepIndex]) await save(conn, run.id, { status: 'succeeded' })
      return
    }
    try {
      await runStep(step, { ...run, stepIndex }, automation, deps, conn)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      attempts += 1
      const retryIn = error instanceof StepError ? undefined : RETRY_DELAYS_S[attempts - 1]
      if (retryIn === undefined) {
        await save(conn, run.id, { status: 'failed', stepIndex, attempts, lastError: message })
      } else {
        await save(conn, run.id, {
          stepIndex,
          attempts,
          lastError: message,
          nextRunAt: new Date(Date.now() + retryIn * 1000),
        })
      }
      return
    }
    stepIndex += 1
    attempts = 0
    await save(conn, run.id, { stepIndex, attempts, lastError: null })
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
