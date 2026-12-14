// What the flow editor does to an automation: where steps go, what is said about them, and what is still missing.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Step } from '@shopnex/automations/steps'
import {
  conditionText,
  fieldLabel,
  firstProblem,
  insertStep,
  removeStep,
  replaceStep,
  stepText,
  waitParts,
  waitText,
  type Draft,
} from '../src/screens/automations/flow-model'

const wait = (id: string, minutes = 60): Step => ({ id, type: 'wait', minutes })
const hook = (id: string): Step => ({ id, type: 'http_request', url: 'https://hooks.example.com/x' })
const branch = (id: string, then: Step[] = [], otherwise: Step[] = []): Step =>
  ({ id, type: 'branch', conditions: [{ path: 'totalCents', op: 'gt', value: 100 }], then, else: otherwise }) as Step
const ids = (steps: Step[]): string[] => steps.map((s) => s.id)

describe('adding, replacing and removing steps', () => {
  test('a step goes at the place and the index it is dropped at', () => {
    const steps = [wait('a'), branch('b'), wait('z')]
    assert.deepEqual(ids(insertStep(steps, {}, 1, hook('n'))), ['a', 'n', 'b', 'z'])
    const inside = insertStep(steps, { branch: 'b', side: 'else' }, 0, hook('n'))
    const b = inside[1] as Extract<Step, { type: 'branch' }>
    assert.deepEqual(ids(b.else), ['n'])
    assert.deepEqual(ids(b.then), [])
  })

  test('a branch cannot be put inside a branch', () => {
    const steps = [branch('b')]
    assert.equal(insertStep(steps, { branch: 'b', side: 'then' }, 0, branch('c')), steps)
  })

  test('removing a branch takes its steps with it; removing a step inside one leaves the rest', () => {
    const steps = [wait('a'), branch('b', [hook('t1'), hook('t2')], [hook('e1')])]
    assert.deepEqual(ids(removeStep(steps, 'b')), ['a'])
    const without = removeStep(steps, 't1')[1] as Extract<Step, { type: 'branch' }>
    assert.deepEqual(ids(without.then), ['t2'])
    assert.deepEqual(ids(without.else), ['e1'])
  })

  test('replacing a step finds it in the main list and inside a branch', () => {
    const steps = [wait('a'), branch('b', [wait('t')])]
    assert.equal((replaceStep(steps, wait('a', 5))[0] as { minutes: number }).minutes, 5)
    const inner = replaceStep(steps, wait('t', 7))[1] as Extract<Step, { type: 'branch' }>
    assert.equal((inner.then[0] as { minutes: number }).minutes, 7)
  })
})

describe('words', () => {
  test('a field of the event reads as words', () => {
    assert.equal(fieldLabel('totalCents'), 'Total cents')
    assert.equal(fieldLabel('customer.firstName'), 'Customer › first name')
  })

  test('a condition, with and without a value', () => {
    assert.equal(conditionText({ path: 'totalCents', op: 'gt', value: 10_000 }), 'Total cents > 10000')
    assert.equal(conditionText({ path: 'customer.email', op: 'exists' }), 'Customer › email has a value')
    assert.equal(conditionText({ path: '', op: 'eq', value: '' }), 'a condition')
  })

  test('a wait is shown in the largest unit that divides it evenly', () => {
    assert.deepEqual(waitParts(4320), { n: 3, unit: 'days' })
    assert.deepEqual(waitParts(120), { n: 2, unit: 'hours' })
    assert.deepEqual(waitParts(90), { n: 90, unit: 'minutes' })
    assert.equal(waitText(1440), '1 day')
    assert.equal(waitText(1), '1 minute')
  })

  test('steps say what they do, with the name of the email', () => {
    const names = new Map([['t1', 'Thank you']])
    assert.equal(
      stepText({ id: 'a', type: 'send_email', templateId: 't1', to: '{{ email }}' }, names),
      'email “Thank you” to {{ email }}',
    )
    assert.equal(
      stepText({ id: 'a', type: 'set_field', resource: 'customer', key: 'segment', value: 'vip' }, names),
      'set customer segment to vip',
    )
    assert.equal(stepText(hook('h'), names), 'call hooks.example.com')
  })
})

describe('what is missing', () => {
  const draft = (steps: Step[], conditions: Draft['conditions'] = []): Draft => ({
    name: 'x',
    trigger: 'order.paid',
    conditions,
    steps,
    active: false,
  })

  test('a complete automation has no problem', () => {
    assert.equal(firstProblem(draft([wait('a'), hook('b')])), undefined)
  })

  test('the first step that is incomplete is named, with what it needs', () => {
    const email: Step = { id: 'e', type: 'send_email', templateId: '', to: '{{ email }}' }
    assert.deepEqual(firstProblem(draft([wait('a'), email])), { id: 'e', message: 'Pick an email' })
    const inside = branch('b', [{ id: 'u', type: 'http_request', url: 'nope' }])
    assert.deepEqual(firstProblem(draft([inside])), { id: 'u', message: 'Enter a URL that starts with https://' })
  })

  test('a condition needs a field, and a value unless it only asks for one', () => {
    assert.equal(firstProblem(draft([wait('a')], [{ path: '', op: 'eq', value: '' }]))?.id, null)
    assert.equal(
      firstProblem(draft([wait('a')], [{ path: 'email', op: 'eq', value: '' }]))?.message,
      'Give the condition a value',
    )
    assert.equal(firstProblem(draft([wait('a')], [{ path: 'email', op: 'exists' }])), undefined)
  })
})
