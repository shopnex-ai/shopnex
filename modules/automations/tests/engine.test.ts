// From an emitted event to a finished run: who it starts for, what each step does, and how a run waits, retries and stops.
// Importing the database first picks the embedded one, so nothing here can touch a real database.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import { shops } from '@shopnex/core/schema'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'

const { db, prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
requireEmbeddedDatabase()
const { eq, inArray, sql } = await import('drizzle-orm')
const { emit } = await import('@shopnex/webhooks')
const { automationRuns, automations } = await import('../src/automations.schema')
const { RETRY_DELAYS_S, processDue } = await import('../src/engine')
await import('../src/automations.hooks')
type Deps = import('../src/engine').Deps
type Step = import('../src/steps').Step
type Condition = import('../src/steps').Condition

const SHOP = 'default'
const OTHER = 'automations-other-shop'

before(async () => {
  await prepareDatabase()
  await db.insert(shops).values({ id: OTHER, name: 'Other', slug: 'automations-other' }).onConflictDoNothing()
})
const cleanup = async () => {
  await db.delete(automations).where(inArray(automations.shopId, [SHOP, OTHER]))
}
beforeEach(cleanup)
after(cleanup)

async function automation(
  steps: Step[],
  patch: { active?: boolean; trigger?: 'order.created' | 'order.paid'; conditions?: Condition[]; shopId?: string } = {},
) {
  const [row] = await db
    .insert(automations)
    .values({
      shopId: patch.shopId ?? SHOP,
      name: 'Test',
      active: patch.active ?? true,
      trigger: patch.trigger ?? 'order.created',
      conditions: patch.conditions ?? [],
      steps,
    })
    .returning()
  return row!
}
const runsOf = (automationId: string) =>
  db.select().from(automationRuns).where(eq(automationRuns.automationId, automationId))
const makeDue = (id: string) =>
  db
    .update(automationRuns)
    .set({ nextRunAt: sql`now() - interval '1 second'` })
    .where(eq(automationRuns.id, id))

// Fakes for what the server gives the engine
const emails: { templateId: string; to: string; event: unknown }[] = []
const requests: { url: string; body: unknown }[] = []
const behavior = {
  email: 'queued' as 'queued' | 'suppressed' | 'off' | 'missing' | 'invalid',
  status: 200,
  blocked: false,
}
const deps: Deps = {
  sendTemplate: (_shop, email) => {
    if (behavior.email === 'invalid') return Promise.resolve({ status: 'invalid', message: 'unknown variable' })
    if (behavior.email === 'queued') emails.push(email)
    return Promise.resolve({ status: behavior.email })
  },
  assertUrl: () => (behavior.blocked ? Promise.reject(new Error('private network address')) : Promise.resolve()),
  fetch: ((url: URL, init: RequestInit) => {
    requests.push({ url: String(url), body: JSON.parse(init.body as string) })
    return Promise.resolve(new Response('nope', { status: behavior.status }))
  }) as typeof fetch,
}
beforeEach(() => {
  emails.length = 0
  requests.length = 0
  Object.assign(behavior, { email: 'queued', status: 200, blocked: false })
})

const event = { id: 'o1', totalCents: 12_500, email: 'ann@example.com', customer: { firstName: 'Ann' } }
const emit1 = (topic: 'order.created' | 'order.paid' = 'order.created', shopId = SHOP) =>
  emit(db, shopId, topic, () => event)
const TEMPLATE = '6f1c1d52-5d0b-4a49-9a64-6f1d1f0c2b11'
const mail: Step = { type: 'send_email', templateId: TEMPLATE, to: '{{ email }}' }

describe('starting runs', () => {
  test('an event starts a run for each active automation of the shop that waits for it, with the event as it was', async () => {
    const a = await automation([mail])
    const b = await automation([mail])
    await emit1()
    for (const x of [a, b]) {
      const [run] = await runsOf(x.id)
      assert.equal(run!.status, 'pending')
      assert.equal(run!.stepIndex, 0)
      assert.deepEqual(run!.event, event)
    }
  })

  test('not for a draft, another event, another shop, or a condition that does not hold', async () => {
    const draft = await automation([mail], { active: false })
    const other = await automation([mail], { trigger: 'order.paid' })
    const foreign = await automation([mail], { shopId: OTHER })
    const picky = await automation([mail], { conditions: [{ path: 'totalCents', op: 'gt', value: 99_999 }] })
    const fits = await automation([mail], { conditions: [{ path: 'totalCents', op: 'gt', value: 10_000 }] })
    await emit1()
    for (const x of [draft, other, foreign, picky]) assert.equal((await runsOf(x.id)).length, 0)
    assert.equal((await runsOf(fits.id)).length, 1)
  })

  test('the run is only kept if the transaction that emitted the event is (outbox)', async () => {
    const a = await automation([mail])
    await assert.rejects(
      db.transaction(async (tx) => {
        await emit(tx, SHOP, 'order.created', () => event)
        throw new Error('checkout failed')
      }),
      /checkout failed/,
    )
    assert.equal((await runsOf(a.id)).length, 0)
  })

  test('the payload is built once for the runs and the webhooks together', async () => {
    await automation([mail])
    let built = 0
    await emit(db, SHOP, 'order.created', () => ++built && event)
    assert.equal(built, 1)
  })
})

describe('running steps', () => {
  test('an email step hands the email module the template, the recipient filled in from the event, and the event', async () => {
    const a = await automation([mail])
    await emit1()
    assert.equal(await processDue(deps, db), 1)
    assert.deepEqual(emails, [{ templateId: TEMPLATE, to: 'ann@example.com', event }])
    const [run] = await runsOf(a.id)
    assert.equal(run!.status, 'succeeded')
    assert.equal(run!.stepIndex, 1)
  })

  test('steps that finish at once run in one pass, in order', async () => {
    const a = await automation([mail, { type: 'http_request', url: 'https://hooks.example.com/x' }, mail])
    await emit1()
    await processDue(deps, db)
    assert.equal(emails.length, 2)
    assert.equal(requests.length, 1)
    assert.equal(requests[0]!.url, 'https://hooks.example.com/x')
    assert.deepEqual(requests[0]!.body, { automation: { id: a.id, name: 'Test' }, event })
    assert.equal((await runsOf(a.id))[0]!.status, 'succeeded')
  })

  test('a wait puts the run to sleep, and it goes on after it, not before', async () => {
    const a = await automation([{ type: 'wait', minutes: 240 }, mail])
    await emit1()
    await processDue(deps, db)
    const [asleep] = await runsOf(a.id)
    assert.equal(asleep!.status, 'pending')
    assert.equal(asleep!.stepIndex, 1)
    const inMinutes = (asleep!.nextRunAt.getTime() - Date.now()) / 60_000
    assert.ok(inMinutes > 239 && inMinutes <= 240, `wakes in ${inMinutes} minutes`)
    assert.equal(await processDue(deps, db), 0)
    assert.equal(emails.length, 0)

    await makeDue(asleep!.id)
    await processDue(deps, db)
    assert.equal(emails.length, 1)
    assert.equal((await runsOf(a.id))[0]!.status, 'succeeded')
  })

  test('a wait with nothing after it ends the run now', async () => {
    const a = await automation([mail, { type: 'wait', minutes: 5 }])
    await emit1()
    await processDue(deps, db)
    assert.equal((await runsOf(a.id))[0]!.status, 'succeeded')
  })

  test('a recipient that is not an address stops the run at that step, without retries', async () => {
    const a = await automation([{ ...mail, to: '{{ nobody }}' }, mail])
    await emit1()
    await processDue(deps, db)
    const [run] = await runsOf(a.id)
    assert.equal(run!.status, 'failed')
    assert.equal(run!.stepIndex, 0)
    assert.match(run!.lastError!, /not an email address/)
    assert.equal(emails.length, 0)
  })

  test('email being off is said, not hidden, and is not retried', async () => {
    behavior.email = 'off'
    const a = await automation([mail])
    await emit1()
    await processDue(deps, db)
    const [run] = await runsOf(a.id)
    assert.equal(run!.status, 'failed')
    assert.equal(run!.attempts, 1)
    assert.match(run!.lastError!, /Email is off/)
  })

  test('someone who opted out is skipped, and the run goes on to the next step', async () => {
    behavior.email = 'suppressed'
    const a = await automation([mail, { type: 'http_request', url: 'https://hooks.example.com/x' }])
    await emit1()
    await processDue(deps, db)
    assert.equal(requests.length, 1)
    assert.equal((await runsOf(a.id))[0]!.status, 'succeeded')
  })

  test('an email that was deleted, or does not render, stops the run with the reason, without retries', async () => {
    for (const [email, reason] of [
      ['missing', /was deleted/],
      ['invalid', /does not render: unknown variable/],
    ] as const) {
      behavior.email = email
      const a = await automation([mail])
      await emit1()
      await processDue(deps, db)
      const run = (await runsOf(a.id))[0]!
      assert.equal(run.status, 'failed')
      assert.equal(run.attempts, 1)
      assert.match(run.lastError!, reason)
      await cleanup()
    }
  })
})

describe('failing and retrying', () => {
  test('a request that fails is tried again later, from the same step, and the earlier steps are not repeated', async () => {
    behavior.status = 500
    const a = await automation([mail, { type: 'http_request', url: 'https://hooks.example.com/x' }])
    await emit1()
    await processDue(deps, db)
    const [run] = await runsOf(a.id)
    assert.equal(run!.status, 'pending')
    assert.equal(run!.stepIndex, 1)
    assert.equal(run!.attempts, 1)
    assert.match(run!.lastError!, /answered 500/)
    const inS = (run!.nextRunAt.getTime() - Date.now()) / 1000
    assert.ok(inS > RETRY_DELAYS_S[0]! - 5 && inS <= RETRY_DELAYS_S[0]!)

    behavior.status = 200
    await makeDue(run!.id)
    await processDue(deps, db)
    assert.equal(emails.length, 1)
    assert.equal((await runsOf(a.id))[0]!.status, 'succeeded')
  })

  test('after the last try it fails for good and keeps the reason', async () => {
    behavior.status = 502
    const a = await automation([{ type: 'http_request', url: 'https://hooks.example.com/x' }])
    await emit1()
    for (let i = 0; i <= RETRY_DELAYS_S.length; i++) {
      const [run] = await runsOf(a.id)
      await makeDue(run!.id)
      await processDue(deps, db)
    }
    const [run] = await runsOf(a.id)
    assert.equal(run!.status, 'failed')
    assert.equal(run!.attempts, RETRY_DELAYS_S.length + 1)
    assert.match(run!.lastError!, /502/)
  })

  test('an address the instance refuses to call is a try that fails, and nothing is sent', async () => {
    behavior.blocked = true
    const a = await automation([{ type: 'http_request', url: 'http://10.0.0.1/x' }])
    await emit1()
    await processDue(deps, db)
    const [run] = await runsOf(a.id)
    assert.equal(run!.attempts, 1)
    assert.match(run!.lastError!, /private network/)
    assert.equal(requests.length, 0)
  })
})

describe('turning off and deleting', () => {
  test('a run of an automation that was turned off while it waited is cancelled, not run', async () => {
    const a = await automation([mail])
    await emit1()
    await db.update(automations).set({ active: false }).where(eq(automations.id, a.id))
    await processDue(deps, db)
    const [run] = await runsOf(a.id)
    assert.equal(run!.status, 'cancelled')
    assert.equal(emails.length, 0)
  })

  test('deleting an automation takes its runs with it', async () => {
    const a = await automation([mail])
    await emit1()
    await db.delete(automations).where(eq(automations.id, a.id))
    assert.equal((await runsOf(a.id)).length, 0)
  })
})
