import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { getPath, matches, render } from '../src/template'

const order = {
  id: 'o1',
  totalCents: 12_500,
  email: 'Ann@Example.com',
  customer: { firstName: 'Ann', tags: ['vip'] },
  paid: true,
}

describe('getPath', () => {
  test('reads nested fields and answers undefined for what is not there', () => {
    assert.equal(getPath(order, 'customer.firstName'), 'Ann')
    assert.equal(getPath(order, 'customer.lastName'), undefined)
    assert.equal(getPath(order, 'nope.deeper'), undefined)
    assert.equal(getPath(null, 'a'), undefined)
  })

  test('does not reach what every object inherits', () => {
    assert.equal(getPath(order, 'constructor'), undefined)
    assert.equal(getPath(order, '__proto__'), undefined)
    assert.equal(getPath(order, 'customer.constructor.name'), undefined)
  })
})

describe('render', () => {
  test('fills fields, with or without spaces, and leaves nothing for a missing one', () => {
    assert.equal(render('Hi {{customer.firstName}}, {{ id }}!{{ missing }}', order), 'Hi Ann, o1!')
  })

  test('shows numbers and booleans as they are and objects as JSON', () => {
    assert.equal(render('{{ totalCents }} {{ paid }} {{ customer.tags }}', order), '12500 true ["vip"]')
  })

  test('a text is not code: braces that are not a field stay', () => {
    assert.equal(render('{{ 1 + 1 }} {% if x %} ${y}', order), '{{ 1 + 1 }} {% if x %} ${y}')
  })
})

describe('matches', () => {
  const m = (
    op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'exists',
    path: string,
    value?: string | number | boolean,
  ) => matches([{ path, op, value }], order)

  test('no conditions always match; all of them must hold', () => {
    assert.equal(matches([], order), true)
    assert.equal(
      matches(
        [
          { path: 'paid', op: 'eq', value: true },
          { path: 'totalCents', op: 'gt', value: 99_999 },
        ],
        order,
      ),
      false,
    )
  })

  test('compares numbers as numbers, also when the event has them as text', () => {
    assert.equal(m('gt', 'totalCents', 10_000), true)
    assert.equal(m('gte', 'totalCents', 12_500), true)
    assert.equal(m('lt', 'totalCents', 9), false)
    assert.equal(matches([{ path: 'n', op: 'gt', value: 9 }], { n: '10' }), true)
    // 9 < 10 as numbers, but "9" > "10" as text
    assert.equal(matches([{ path: 'n', op: 'lt', value: 10 }], { n: '9' }), true)
  })

  test('ordering never matches a field that is missing or not a number', () => {
    assert.equal(m('gt', 'nope', 0), false)
    assert.equal(m('lt', 'email', 1), false)
    assert.equal(matches([{ path: 'n', op: 'gte', value: 0 }], { n: '' }), false)
  })

  test('eq, neq and contains ignore case only where it helps (contains)', () => {
    assert.equal(m('eq', 'paid', true), true)
    assert.equal(m('neq', 'id', 'o2'), true)
    assert.equal(m('contains', 'email', 'example.COM'), true)
    assert.equal(m('eq', 'email', 'ann@example.com'), false)
  })

  test('exists is false for missing, null and empty', () => {
    assert.equal(m('exists', 'customer.firstName'), true)
    assert.equal(m('exists', 'customer.lastName'), false)
    assert.equal(matches([{ path: 'a', op: 'exists' }], { a: null }), false)
    assert.equal(matches([{ path: 'a', op: 'exists' }], { a: '' }), false)
  })
})
