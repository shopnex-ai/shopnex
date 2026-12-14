// What an automation may be made of, as the API takes it: ids, limits and branches.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { MAX_STEPS, indexSteps, stepsSchema, type Step } from '../src/steps'

const wait = (id?: string) => ({ ...(id && { id }), type: 'wait' as const, minutes: 5 })
const hook = (id: string) => ({ id, type: 'http_request' as const, url: 'https://hooks.example.com/x' })
const cond = [{ path: 'totalCents', op: 'gt' as const, value: 1 }]

describe('step ids', () => {
  test('a step without an id gets one, and two of them do not share it', () => {
    const steps = stepsSchema.parse([wait(), wait()])
    assert.match(steps[0]!.id, /^[0-9a-f-]{36}$/)
    assert.notEqual(steps[0]!.id, steps[1]!.id)
  })

  test('two steps with one id are refused, a branch own steps included', () => {
    assert.throws(() => stepsSchema.parse([wait('a'), wait('a')]), /share the id a/)
    const branch = { id: 'b', type: 'branch', conditions: cond, then: [hook('a')], else: [] }
    assert.throws(() => stepsSchema.parse([wait('a'), branch]), /share the id a/)
  })

  test('an id is short and plain, since it goes in the run row and in the URL of a screen', () => {
    assert.throws(() => stepsSchema.parse([wait('has space')]))
    assert.throws(() => stepsSchema.parse([wait('x'.repeat(41))]))
  })
})

describe('branches', () => {
  test('a branch needs a condition, and holds plain steps, not another branch', () => {
    const empty = { id: 'b', type: 'branch', conditions: [], then: [], else: [] }
    assert.throws(() => stepsSchema.parse([empty]), /Add a condition/)
    const inner = { id: 'i', type: 'branch', conditions: cond, then: [], else: [] }
    const outer = { id: 'o', type: 'branch', conditions: cond, then: [inner], else: [] }
    assert.throws(() => stepsSchema.parse([outer]))
  })

  test('the limit counts the steps inside branches too', () => {
    const many = Array.from({ length: MAX_STEPS }, (_, i) => hook(`h${i}`))
    assert.doesNotThrow(() =>
      stepsSchema.parse([{ id: 'b', type: 'branch', conditions: cond, then: many.slice(1), else: [] }]),
    )
    assert.throws(
      () => stepsSchema.parse([{ id: 'b', type: 'branch', conditions: cond, then: many, else: [hook('x')] }]),
      /At most/,
    )
  })
})

describe('indexSteps', () => {
  test('each step leads to the next one, and the last of a branch side to what follows the branch', () => {
    const steps = stepsSchema.parse([
      wait('a'),
      { id: 'b', type: 'branch', conditions: cond, then: [hook('t1'), hook('t2')], else: [hook('e1')] },
      wait('z'),
    ]) as Step[]
    const next = Object.fromEntries([...indexSteps(steps)].map(([id, n]) => [id, n.next]))
    assert.deepEqual(next, { a: 'b', b: 'z', t1: 't2', t2: 'z', e1: 'z', z: null })
  })

  test('a branch at the end leads nowhere', () => {
    const steps = stepsSchema.parse([
      { id: 'b', type: 'branch', conditions: cond, then: [hook('t')], else: [] },
    ]) as Step[]
    assert.equal(indexSteps(steps).get('t')!.next, null)
  })
})
