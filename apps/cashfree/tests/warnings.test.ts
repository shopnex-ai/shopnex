// The notes the settings page shows before a checkout would fail.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settingsWarnings } from '../src/warnings'

const shop = 'https://shop.example'
const app = 'https://cashfree.shop.example'

test('production with an http shop is warned about, because Cashfree will refuse the order', () => {
  const warnings = settingsWarnings({ environment: 'production', shopUrl: 'http://localhost:3000', appUrl: app })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!.message, /needs an https address for the shop/)
  assert.equal(warnings[0]!.detail, 'http://localhost:3000')
})

test('production with everything on https says nothing', () => {
  assert.deepEqual(settingsWarnings({ environment: 'production', shopUrl: shop, appUrl: app }), [])
})

test('production with the app on http warns about the webhook', () => {
  const warnings = settingsWarnings({ environment: 'production', shopUrl: shop, appUrl: 'http://localhost:5200' })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!.message, /public https address/)
})

test('production with both on http warns twice, because both will fail', () => {
  const warnings = settingsWarnings({
    environment: 'production',
    shopUrl: 'http://localhost:3000',
    appUrl: 'http://localhost:5200',
  })
  assert.equal(warnings.length, 2)
})

test('sandbox with an http shop is not warned about: Cashfree accepts it on localhost', () => {
  // This is the case that worked all through local testing, so warning about it would be noise
  const warnings = settingsWarnings({ environment: 'sandbox', shopUrl: 'http://localhost:3000', appUrl: app })
  assert.deepEqual(warnings, [])
})

test('sandbox with the app not on https is warned about, because events may never arrive', () => {
  const warnings = settingsWarnings({
    environment: 'sandbox',
    shopUrl: 'http://localhost:3000',
    appUrl: 'http://localhost:5200',
  })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0]!.message, /may not be able to reach it/)
})

test('a shop that has not connected anything is not warned about', () => {
  assert.deepEqual(
    settingsWarnings({ environment: null, shopUrl: 'http://localhost:3000', appUrl: 'http://localhost:5200' }),
    [],
  )
})

test('a malformed address is treated as not https rather than throwing', () => {
  const warnings = settingsWarnings({ environment: 'production', shopUrl: 'not a url', appUrl: app })
  assert.equal(warnings.length, 1)
})
