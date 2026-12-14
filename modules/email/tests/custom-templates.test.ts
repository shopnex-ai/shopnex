// Custom emails (Settings → Notifications → Your own emails): managed like the built-in ones, previewed, sent as a test, and queued in
// the same outbox when an automation sends one.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { emailCustomTemplates, emailDeliveries, emailSuppressions, emailTemplates } from '../src/email.schema'

const { db, eq, SHOP, OTHER_SHOP, received } = fx
const { customTemplateService, EmailError } = await import('../src')
const { MAX_CUSTOM_TEMPLATES, STARTER } = await import('../src/custom-templates')
const { unsubscribeToken } = await import('../src/abandoned-settings')

const refused = (code: string) => (e: unknown) => e instanceof EmailError && e.code === code
const input = {
  name: 'VIP thank you',
  subject: 'Thanks {{ event.customer.name }}',
  body: '<p>Order {{ event.id }}</p>',
}
const event = { id: 'o1', email: 'ann@example.test', currency: 'EUR', totalCents: 12_500, customer: { name: 'Ann' } }
const deliveries = () => db.select().from(emailDeliveries).where(eq(emailDeliveries.shopId, SHOP))

before(async () => {
  await fx.prepareDatabase()
  await fx.otherShop()
  await fx.startSmtp()
})
beforeEach(async () => {
  await fx.cleanup()
  fx.resetSmtp()
})
after(async () => {
  await fx.cleanup()
  await fx.stopSmtp()
})

describe('managing custom emails', () => {
  test('creates, lists by name, reads, edits and deletes; each shop sees only its own', async () => {
    const b = await customTemplateService.create(SHOP, { ...input, name: 'B email' }, db)
    const a = await customTemplateService.create(SHOP, { ...input, name: 'A email' }, db)
    await customTemplateService.create(OTHER_SHOP, input, db)
    assert.deepEqual(
      (await customTemplateService.list(SHOP, db)).map((t) => t.name),
      ['A email', 'B email'],
    )
    assert.equal(await customTemplateService.get(OTHER_SHOP, a.id, db), null)
    assert.equal(await customTemplateService.update(OTHER_SHOP, a.id, { name: 'stolen' }, db), null)
    assert.equal(await customTemplateService.remove(OTHER_SHOP, a.id, db), null)

    const edited = await customTemplateService.update(SHOP, a.id, { subject: 'New {{ shop.name }}' }, db)
    assert.deepEqual([edited!.name, edited!.subject, edited!.body], ['A email', 'New {{ shop.name }}', input.body])
    assert.equal((await customTemplateService.remove(SHOP, b.id, db))!.id, b.id)
    assert.equal((await customTemplateService.list(SHOP, db)).length, 1)
  })

  test('Liquid with a syntax error is refused, on create and on edit, and nothing is stored', async () => {
    await assert.rejects(
      customTemplateService.create(SHOP, { ...input, body: '{% if %}' }, db),
      refused('INVALID_TEMPLATE'),
    )
    assert.equal((await customTemplateService.list(SHOP, db)).length, 0)
    const ok = await customTemplateService.create(SHOP, input, db)
    await assert.rejects(customTemplateService.update(SHOP, ok.id, { subject: '{{ ' }, db), refused('INVALID_TEMPLATE'))
    assert.equal((await customTemplateService.get(SHOP, ok.id, db))!.subject, input.subject)
  })

  test('a shop can have only so many', async () => {
    await db.insert(emailCustomTemplates).values(
      Array.from({ length: MAX_CUSTOM_TEMPLATES }, (_, i) => ({
        shopId: SHOP,
        name: `E${i}`,
        subject: 's',
        body: 'b',
      })),
    )
    await assert.rejects(customTemplateService.create(SHOP, input, db), refused('TOO_MANY_TEMPLATES'))
  })

  test('the starter email is valid Liquid and keeps the opt-out link', async () => {
    const t = await customTemplateService.create(SHOP, { name: 'Starter', ...STARTER }, db)
    assert.match(t.body, /unsubscribe_url/)
  })
})

describe('preview and test', () => {
  test('renders unsaved Liquid with the event of the latest order, inside the shop layout', async () => {
    const order = await fx.order({ email: 'buyer@example.test' })
    const result = await customTemplateService.preview(
      SHOP,
      {
        subject: 'Order {{ event.id }}',
        body: '<p id="mark">{{ event.email }} {{ event.totalCents | money }}</p>',
      },
      db,
    )
    assert.equal(result.sample, false)
    assert.equal(result.problem, null)
    assert.match(result.subject, /^Order \S/)
    assert.match(result.html, /id="mark">buyer@example\.test /)
    // The layout is around it: more than the body alone
    assert.ok(result.html.length > '<p id="mark"></p>'.length + 200)
    assert.ok(order.id)
  })

  test('a sample order stands in when the shop has none, and a Liquid error comes back, not thrown', async () => {
    const ok = await customTemplateService.preview(SHOP, input, db)
    assert.equal(ok.sample, true)
    const bad = await customTemplateService.preview(SHOP, { subject: 's', body: '{{ event.id | nosuchfilter }}' }, db)
    assert.ok(bad.problem)
  })

  test('the test email goes to the asking staff member, marked as a test', async () => {
    await fx.turnOn()
    await customTemplateService.sendTest(SHOP, input, 'staff@example.test', db)
    assert.equal(received.length, 1)
    assert.deepEqual(received[0]!.to, ['staff@example.test'])
    assert.match(received[0]!.subject, /^\[Test\] Thanks/)
  })

  test('a test with email off says so', async () => {
    await assert.rejects(customTemplateService.sendTest(SHOP, input, 'staff@example.test', db), refused('EMAIL_OFF'))
  })
})

describe('sending from an automation', () => {
  test('renders for the recipient with the event, wraps it in the layout and queues it in the outbox', async () => {
    await fx.turnOn()
    const t = await customTemplateService.create(
      SHOP,
      {
        name: 'x',
        subject: 'Thanks {{ event.customer.name }}',
        body: '<p>{{ event.totalCents | money }} <a href="{{ unsubscribe_url }}">out</a></p>',
      },
      db,
    )
    const result = await customTemplateService.sendTemplate(
      SHOP,
      { templateId: t.id, to: 'ann@example.test', event },
      db,
    )
    assert.deepEqual(result, { status: 'queued' })
    const [row] = await deliveries()
    assert.deepEqual(
      [row!.notification, row!.to, row!.subject, row!.status],
      ['custom', 'ann@example.test', 'Thanks Ann', 'pending'],
    )
    // money uses the event's currency, and the opt-out link is the signed one for this person
    assert.match(row!.html, /€125\.00|125\.00/)
    assert.ok(row!.html.includes(`/unsubscribe/${unsubscribeToken(SHOP, 'ann@example.test')}`))
    assert.equal(row!.orderId, null)
  })

  test('the worker then sends it like any other email', async () => {
    await fx.turnOn()
    const t = await customTemplateService.create(SHOP, input, db)
    await customTemplateService.sendTemplate(SHOP, { templateId: t.id, to: 'ann@example.test', event }, db)
    const { processDue } = await import('../src/worker')
    await processDue(db)
    assert.equal(received.length, 1)
    assert.equal(received[0]!.subject, 'Thanks Ann')
    assert.equal((await deliveries())[0]!.status, 'sent')
  })

  test('says why nothing was queued: email off, template deleted or from another shop, Liquid that fails', async () => {
    const t = await customTemplateService.create(SHOP, input, db)
    const send = (templateId: string, shopId = SHOP) =>
      customTemplateService.sendTemplate(shopId, { templateId, to: 'ann@example.test', event }, db)
    assert.deepEqual(await send(t.id), { status: 'off' })

    await fx.turnOn()
    assert.deepEqual(await send(crypto.randomUUID()), { status: 'missing' })
    await fx.turnOn({}, OTHER_SHOP)
    assert.deepEqual(await send(t.id, OTHER_SHOP), { status: 'missing' })

    // Saving refuses a filter that does not exist, so a template that fails to render got there another way (an edit made before
    // the check, a restore): it is inserted directly
    const [broken] = await db
      .insert(emailCustomTemplates)
      .values({ shopId: SHOP, name: 'b', subject: 's', body: '{{ event.id | nosuchfilter }}' })
      .returning()
    const outcome = await send(broken!.id)
    assert.equal(outcome.status, 'invalid')
    const blank = await customTemplateService.create(SHOP, { name: 'c', subject: '{{ event.nope }}', body: 'b' }, db)
    assert.deepEqual(await send(blank.id), { status: 'invalid', message: 'The subject is empty once rendered' })
    assert.equal((await deliveries()).length, 0)
  })

  test('someone who opted out gets nothing', async () => {
    await fx.turnOn()
    const t = await customTemplateService.create(SHOP, input, db)
    await db.insert(emailSuppressions).values({ shopId: SHOP, email: 'ann@example.test' })
    const result = await customTemplateService.sendTemplate(
      SHOP,
      { templateId: t.id, to: 'Ann@Example.test', event },
      db,
    )
    assert.deepEqual(result, { status: 'suppressed' })
    assert.equal((await deliveries()).length, 0)
  })

  test('deleting an email does not touch what was already queued', async () => {
    await fx.turnOn()
    const t = await customTemplateService.create(SHOP, input, db)
    await customTemplateService.sendTemplate(SHOP, { templateId: t.id, to: 'ann@example.test', event }, db)
    await customTemplateService.remove(SHOP, t.id, db)
    assert.equal((await deliveries()).length, 1)
    assert.equal((await db.select().from(emailTemplates).where(eq(emailTemplates.shopId, SHOP))).length, 0)
  })
})
