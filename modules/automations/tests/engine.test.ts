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
const { MAX_STARTS_PER_MINUTE } = await import('../src/steps')
await import('../src/automations.hooks')
type Deps = import('../src/engine').Deps
type Step = import('../src/steps').Step
type ActionStep = import('../src/steps').ActionStep
// A step as a test writes it: its id is made from its place unless it names one (a branch's steps always do)
type StepIn = { [K in Step['type']]: Omit<Extract<Step, { type: K }>, 'id'> & { id?: string } }[Step['type']]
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
  steps: StepIn[],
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
      steps: steps.map((s, i) => ({ id: `s${i}`, ...s }) as Step),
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

const makeDueAll = (automationId: string) =>
  db
    .update(automationRuns)
    .set({ nextRunAt: sql`now() - interval '1 second'` })
    .where(eq(automationRuns.automationId, automationId))

// Fakes for what the server gives the engine
const emails: { templateId: string; to: string; event: unknown }[] = []
const requests: { url: string; body: unknown }[] = []
const fields: { resource: string; id: string; key: string; value: unknown }[] = []
const behavior = {
  field: 'set' as 'set' | 'unchanged' | 'missing' | 'invalid',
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
  setField: (_shop, field) => {
    if (behavior.field === 'invalid') return Promise.resolve({ status: 'invalid', message: 'expected a number' })
    if (behavior.field === 'set') fields.push(field)
    return Promise.resolve({ status: behavior.field })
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
  fields.length = 0
  Object.assign(behavior, { email: 'queued', field: 'set', status: 200, blocked: false })
})

const event = { id: 'o1', totalCents: 12_500, email: 'ann@example.com', customer: { firstName: 'Ann' } }
const emit1 = (topic: 'order.created' | 'order.paid' = 'order.created', shopId = SHOP) =>
  emit(db, shopId, topic, () => event)
const TEMPLATE = '6f1c1d52-5d0b-4a49-9a64-6f1d1f0c2b11'
const mail: StepIn = { type: 'send_email', templateId: TEMPLATE, to: '{{ email }}' }
const hook = (path = 'x'): StepIn => ({ type: 'http_request', url: `https://hooks.example.com/${path}` })

describe('starting runs', () => {
  test('an event starts a run for each active automation of the shop that waits for it, with the event as it was', async () => {
    const a = await automation([mail])
    const b = await automation([mail])
    await emit1()
    for (const x of [a, b]) {
      const [run] = await runsOf(x.id)
      assert.equal(run!.status, 'pending')
      assert.equal(run!.stepId, 's0')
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

describe('limits', () => {
  const fill = (a: { id: string; shopId: string }, n: number) =>
    db.insert(automationRuns).values(
      Array.from({ length: n }, () => ({
        shopId: a.shopId,
        automationId: a.id,
        event,
        status: 'succeeded' as const,
      })),
    )

  test('an automation that starts more than the limit within a minute is paused, with the reason in its runs', async () => {
    const looping = await automation([mail])
    const fine = await automation([mail])
    await fill(looping, MAX_STARTS_PER_MINUTE)
    await emit1()
    const [row] = await db.select().from(automations).where(eq(automations.id, looping.id))
    assert.equal(row!.active, false)
    const runs = await runsOf(looping.id)
    assert.equal(runs.filter((r) => r.status === 'pending').length, 0, 'it started nothing more')
    assert.match(runs.find((r) => r.status === 'failed')!.lastError ?? '', /^Paused: /)
    // another automation on the same event is not held back by it
    assert.equal((await runsOf(fine.id)).filter((r) => r.status === 'pending').length, 1)
  })

  test('just under the limit still starts runs', async () => {
    const a = await automation([mail])
    await fill(a, MAX_STARTS_PER_MINUTE - 1)
    await emit1()
    const [row] = await db.select().from(automations).where(eq(automations.id, a.id))
    assert.equal(row!.active, true)
    assert.equal((await runsOf(a.id)).filter((r) => r.status === 'pending').length, 1)
  })

  test('runs from before the last minute do not count', async () => {
    const a = await automation([mail])
    await fill(a, MAX_STARTS_PER_MINUTE)
    await db
      .update(automationRuns)
      .set({ createdAt: sql`now() - interval '2 minutes'` })
      .where(eq(automationRuns.automationId, a.id))
    await emit1()
    assert.equal((await runsOf(a.id)).filter((r) => r.status === 'pending').length, 1)
  })

  test('a shop with a long queue does not keep another shop waiting: each pass takes turns between shops', async () => {
    const busy = await automation([hook()])
    const quiet = await automation([hook()], { shopId: OTHER })
    // The busy shop's runs are all older than the quiet shop's
    await db.insert(automationRuns).values(
      Array.from({ length: 40 }, () => ({
        shopId: busy.shopId,
        automationId: busy.id,
        event,
        stepId: 's0',
        nextRunAt: sql`now() - interval '1 hour'` as unknown as Date,
      })),
    )
    await db
      .insert(automationRuns)
      .values(Array.from({ length: 3 }, () => ({ shopId: quiet.shopId, automationId: quiet.id, event, stepId: 's0' })))
    await makeDueAll(quiet.id)
    assert.equal(await processDue(deps, db), 10)
    assert.equal((await runsOf(quiet.id)).filter((r) => r.status === 'succeeded').length, 3)
    assert.equal((await runsOf(busy.id)).filter((r) => r.status === 'succeeded').length, 7)
  })

  test('a shop alone still gets the whole pass', async () => {
    const a = await automation([hook()])
    await db
      .insert(automationRuns)
      .values(Array.from({ length: 25 }, () => ({ shopId: a.shopId, automationId: a.id, event, stepId: 's0' })))
    assert.equal(await processDue(deps, db), 10)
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
    assert.equal(run!.stepId, null)
  })

  test('steps that finish at once run in one pass, in order', async () => {
    const a = await automation([mail, hook(), mail])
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
    assert.equal(asleep!.stepId, 's1')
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
    const a = await automation([{ ...mail, to: '{{ nobody }}' } as StepIn, mail])
    await emit1()
    await processDue(deps, db)
    const [run] = await runsOf(a.id)
    assert.equal(run!.status, 'failed')
    assert.equal(run!.stepId, 's0')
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
    const a = await automation([mail, hook()])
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

const when = (path: string, op: 'gt' | 'lt', value: number): Condition[] => [{ path, op, value }]
const big = when('totalCents', 'gt', 10_000)
const step = (id: string, extra: object = {}) =>
  ({ ...hook(id), id, ...extra }) as Extract<Step, { type: 'http_request' }>
const calls = () => requests.map((r) => r.url.split('/').pop())

describe('branches', () => {
  const branch = (conditions: Condition[], then: ActionStep[], otherwise: ActionStep[]): StepIn => ({
    type: 'branch',
    id: 'b',
    conditions,
    then,
    else: otherwise,
  })

  test('the steps of the side that holds run, then what follows the branch; the other side does not', async () => {
    await automation([hook('first'), branch(big, [step('yes1'), step('yes2')], [step('no1')]), hook('last')])
    await emit1()
    await processDue(deps, db)
    assert.deepEqual(calls(), ['first', 'yes1', 'yes2', 'last'])

    requests.length = 0
    await cleanup()
    await automation([
      branch(when('totalCents', 'gt', 99_999), [step('yes1')], [step('no1'), step('no2')]),
      hook('last'),
    ])
    await emit1()
    await processDue(deps, db)
    assert.deepEqual(calls(), ['no1', 'no2', 'last'])
  })

  test('a side may be empty, and a branch may end the automation', async () => {
    const a = await automation([branch(big, [], [step('no1')]), hook('last')])
    await emit1()
    await processDue(deps, db)
    assert.deepEqual(calls(), ['last'])
    assert.equal((await runsOf(a.id))[0]!.status, 'succeeded')

    requests.length = 0
    await cleanup()
    const b = await automation([branch(big, [], [])])
    await emit1()
    await processDue(deps, db)
    assert.deepEqual(calls(), [])
    assert.equal((await runsOf(b.id))[0]!.status, 'succeeded')
  })

  test('the conditions read the event, so an event without the field takes the other side', async () => {
    await automation([branch(when('nothing.here', 'gt', 1), [step('yes1')], [step('no1')])])
    await emit1()
    await processDue(deps, db)
    assert.deepEqual(calls(), ['no1'])
  })

  test('a wait inside a branch sleeps there and resumes with the next step of that side, then the rest', async () => {
    const a = await automation([
      branch(big, [step('yes1'), { type: 'wait', id: 'w', minutes: 60 }, step('yes2')], [step('no1')]),
      hook('last'),
    ])
    await emit1()
    await processDue(deps, db)
    const [asleep] = await runsOf(a.id)
    assert.equal(asleep!.stepId, 'yes2')
    assert.deepEqual(calls(), ['yes1'])
    await makeDue(asleep!.id)
    await processDue(deps, db)
    assert.deepEqual(calls(), ['yes1', 'yes2', 'last'])
    assert.equal((await runsOf(a.id))[0]!.status, 'succeeded')
  })

  test('a wait that ends a side goes on after the branch', async () => {
    const a = await automation([branch(big, [{ type: 'wait', id: 'w', minutes: 5 }], []), hook('last')])
    await emit1()
    await processDue(deps, db)
    const [asleep] = await runsOf(a.id)
    assert.equal(asleep!.stepId, 's1')
    await makeDue(asleep!.id)
    await processDue(deps, db)
    assert.deepEqual(calls(), ['last'])
  })
})

describe('editing an automation with runs in flight', () => {
  const sleeper = () =>
    automation([
      { type: 'wait', minutes: 60 },
      { ...hook('after'), id: 'after' },
    ])
  const edit = (id: string, steps: Step[]) => db.update(automations).set({ steps }).where(eq(automations.id, id))

  test('a step added before the one a run waits at is not run by it, and the run still goes on at its step', async () => {
    const a = await sleeper()
    await emit1()
    await processDue(deps, db)
    const [asleep] = await runsOf(a.id)
    await edit(a.id, [step('new'), { id: 's0', type: 'wait', minutes: 60 }, step('after')])
    await makeDue(asleep!.id)
    await processDue(deps, db)
    assert.deepEqual(calls(), ['after'])
  })

  test('removing the step a run waits at cancels it, with the reason', async () => {
    const a = await sleeper()
    await emit1()
    await processDue(deps, db)
    const [asleep] = await runsOf(a.id)
    await edit(a.id, [{ id: 's0', type: 'wait', minutes: 60 }, step('other')])
    await makeDue(asleep!.id)
    await processDue(deps, db)
    const [run] = await runsOf(a.id)
    assert.equal(run!.status, 'cancelled')
    assert.match(run!.lastError!, /was removed/)
    assert.deepEqual(calls(), [])
  })
})

describe('setting a custom field', () => {
  const set = (resource: 'customer' | 'order'): StepIn => ({
    type: 'set_field',
    resource,
    key: 'segment',
    value: 'vip',
  })
  const withCustomer = { ...event, customer: { id: 'cust-1', firstName: 'Ann' } }

  test("a customer field is set on the event's customer, an order field on the order", async () => {
    await automation([set('customer'), set('order')])
    await emit(db, SHOP, 'order.created', () => withCustomer)
    await processDue(deps, db)
    assert.deepEqual(fields, [
      { resource: 'customer', id: 'cust-1', key: 'segment', value: 'vip' },
      { resource: 'order', id: 'o1', key: 'segment', value: 'vip' },
    ])
  })

  test('a customer event is about its own customer', async () => {
    await automation([set('customer')], { trigger: 'customer.created' as never })
    await emit(db, SHOP, 'customer.created', () => ({ id: 'cust-9', email: 'a@b.co' }))
    await processDue(deps, db)
    assert.deepEqual(fields, [{ resource: 'customer', id: 'cust-9', key: 'segment', value: 'vip' }])
  })

  test('a field that already has the value is not a failure, and the run goes on', async () => {
    behavior.field = 'unchanged'
    const a = await automation([set('customer'), hook()])
    await emit(db, SHOP, 'order.created', () => withCustomer)
    await processDue(deps, db)
    assert.equal(requests.length, 1)
    assert.equal((await runsOf(a.id))[0]!.status, 'succeeded')
  })

  test('an event without that record, a record that is gone, or a value the field refuses stops the run, without retries', async () => {
    const guest = await automation([set('customer')])
    await emit1()
    await processDue(deps, db)
    const [run] = await runsOf(guest.id)
    assert.equal(run!.status, 'failed')
    assert.equal(run!.attempts, 1)
    assert.match(run!.lastError!, /no customer/)
    await cleanup()

    for (const [outcome, reason] of [
      ['missing', /no longer exists/],
      ['invalid', /expected a number/],
    ] as const) {
      behavior.field = outcome
      const a = await automation([set('customer')])
      await emit(db, SHOP, 'order.created', () => withCustomer)
      await processDue(deps, db)
      const failed = (await runsOf(a.id))[0]!
      assert.equal(failed.status, 'failed')
      assert.equal(failed.attempts, 1)
      assert.match(failed.lastError!, reason)
      await cleanup()
    }
  })
})

describe('failing and retrying', () => {
  test('a request that fails is tried again later, from the same step, and the earlier steps are not repeated', async () => {
    behavior.status = 500
    const a = await automation([mail, hook()])
    await emit1()
    await processDue(deps, db)
    const [run] = await runsOf(a.id)
    assert.equal(run!.status, 'pending')
    assert.equal(run!.stepId, 's1')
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
    const a = await automation([hook()])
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
