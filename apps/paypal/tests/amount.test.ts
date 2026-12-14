import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { sameAmount, toPayPalValue } from '../src/amount'

describe('toPayPalValue', () => {
  test('two-decimal currencies keep their cents, with no float drift', () => {
    assert.equal(toPayPalValue(1250, 'USD'), '12.50')
    assert.equal(toPayPalValue(5, 'usd'), '0.05')
    assert.equal(toPayPalValue(0, 'EUR'), '0.00')
    assert.equal(toPayPalValue(1999999999, 'INR'), '19999999.99')
    assert.equal(toPayPalValue(1000000000000099, 'USD'), '10000000000000.99')
  })

  test('yen has no decimals: 1000 is ¥1000', () => {
    assert.equal(toPayPalValue(1000, 'JPY'), '1000')
  })

  test('TWD is whole units on PayPal though ISO has two decimals', () => {
    assert.equal(toPayPalValue(9900, 'TWD'), '99')
  })

  test('an amount PayPal cannot take is refused, not rounded', () => {
    assert.throws(() => toPayPalValue(9950, 'TWD'), /whole units/)
    assert.throws(() => toPayPalValue(-1, 'USD'))
    assert.throws(() => toPayPalValue(1.5, 'USD'))
  })
})

describe('sameAmount', () => {
  test('the figure and the currency must both match, however PayPal spells the value', () => {
    assert.equal(sameAmount({ value: '12.50', currency_code: 'USD' }, 1250, 'USD'), true)
    assert.equal(sameAmount({ value: '12.5', currency_code: 'usd' }, 1250, 'USD'), true)
    assert.equal(sameAmount({ value: '12.49', currency_code: 'USD' }, 1250, 'USD'), false)
    assert.equal(sameAmount({ value: '12.50', currency_code: 'EUR' }, 1250, 'USD'), false)
    assert.equal(sameAmount(undefined, 1250, 'USD'), false)
  })
})
