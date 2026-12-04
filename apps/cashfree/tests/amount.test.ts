// Money conversion: the one module that knows a currency has an exponent. Everything else in the app asks it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decimalFor, digitsOf, formatMoney, toMinor } from '../src/amount'

test('a two-decimal currency converts both ways exactly', () => {
  assert.equal(digitsOf('INR'), 2)
  assert.equal(decimalFor(1234, 'INR'), '12.34')
  assert.equal(toMinor('12.34', 'INR'), 1234)
  assert.equal(decimalFor(1, 'INR'), '0.01')
  assert.equal(decimalFor(100, 'USD'), '1.00')
})

test('a zero-decimal currency is not multiplied by 100', () => {
  assert.equal(digitsOf('JPY'), 0)
  assert.equal(decimalFor(1000, 'JPY'), '1000')
  assert.equal(toMinor('1000', 'JPY'), 1000)
  assert.equal(decimalFor(1234, 'JPY'), '1234')
})

test('a three-decimal currency keeps its third digit', () => {
  assert.equal(digitsOf('BHD'), 3)
  assert.equal(decimalFor(1235, 'BHD'), '1.235')
  assert.equal(toMinor('1.235', 'BHD'), 1235)
  assert.equal(decimalFor(1, 'BHD'), '0.001')
})

test('a decimal with more places than the currency allows is refused, not rounded', () => {
  assert.throws(() => toMinor('12.345', 'INR'), /more decimal places/)
  assert.throws(() => toMinor('1.5', 'JPY'), /more decimal places/)
})

test('a decimal arriving as text keeps its exact value', () => {
  // 12.34 * 100 is 1233.9999999999998 as a float; the string path must not drift
  assert.equal(toMinor('12.34', 'INR'), 1234)
  assert.equal(toMinor('0.1', 'INR'), 10)
  assert.equal(toMinor('0.3', 'INR'), 30)
  assert.equal(toMinor('0.10', 'INR'), 10)
  assert.equal(toMinor('1000', 'INR'), 100000)
})

test('a number that is already exact is accepted for provider payloads', () => {
  assert.equal(toMinor(12.34, 'INR'), 1234)
  assert.equal(toMinor(0.1, 'INR'), 10)
  assert.equal(toMinor(1000, 'JPY'), 1000)
})

test('an amount that is not a number is refused rather than becoming NaN', () => {
  assert.throws(() => toMinor('twelve', 'INR'), /is not an amount/)
  assert.throws(() => toMinor('', 'INR'), /is not an amount/)
  assert.throws(() => decimalFor(1.5, 'INR'), /whole number of minor units/)
})

test('a large amount does not lose its last digit', () => {
  // 10^15 paise is ₹10,000,000,000,000: still inside Number.MAX_SAFE_INTEGER
  assert.equal(decimalFor(1_000_000_000_000_000, 'INR'), '10000000000000.00')
  assert.equal(toMinor('10000000000000.00', 'INR'), 1_000_000_000_000_000)
})

test('a negative amount keeps its sign', () => {
  assert.equal(decimalFor(-1234, 'INR'), '-12.34')
  assert.equal(toMinor('-12.34', 'INR'), -1234)
})

test('staff read an amount in the currency it was charged in', () => {
  assert.equal(formatMoney(123450, 'INR'), '₹1,234.50')
  assert.equal(formatMoney(1235, 'JPY'), '¥1,235')
  // Intl separates a currency code from the number with a non-breaking space, and the refusal sentences quote
  // this text: comparing against a regular space would pass locally and fail wherever the ICU data differs.
  assert.equal(formatMoney(1235, 'BHD'), 'BHD\u00a01.235')
})

test('every conversion round-trips across the three exponents', () => {
  const cases: [number, string][] = [
    [0, 'INR'],
    [1, 'INR'],
    [99, 'INR'],
    [100, 'INR'],
    [123456789, 'INR'],
    [0, 'JPY'],
    [1, 'JPY'],
    [123456789, 'JPY'],
    [1, 'BHD'],
    [1235, 'BHD'],
    [999999999, 'BHD'],
  ]
  for (const [cents, currency] of cases) {
    assert.equal(toMinor(decimalFor(cents, currency), currency), cents, `${cents} ${currency}`)
  }
})
