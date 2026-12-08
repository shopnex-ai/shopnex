// SETUP_TOKEN: when the server sets it, the first account needs it, so a stranger who reaches a fresh install first
// cannot claim it. Unset, setup works as before (embedded-setup.test.ts).
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

// Set before the modules load: they read these when first imported
process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET ??= 'setup-token-test-secret-0123456789'
process.env.APP_URL = 'http://localhost:3000'

const { prepareDatabase, requireEmbeddedDatabase } = await import('@shopnex/db')
// These tests write rows: never against a real database
requireEmbeddedDatabase()
const { SetupError, completeSetup, isSetupComplete, setupTokenRequired } = await import('../src/setup')

const account = { email: 'owner@example.com', password: 'correct-horse-battery' }

before(async () => {
  await prepareDatabase()
})

after(() => {
  // The embedded database keeps the process alive
  setImmediate(() => process.exit())
})

describe('setup token', () => {
  test('is asked for only when SETUP_TOKEN is set', () => {
    delete process.env.SETUP_TOKEN
    assert.equal(setupTokenRequired(), false)
    process.env.SETUP_TOKEN = 'abc123'
    assert.equal(setupTokenRequired(), true)
  })

  test('a missing or wrong token cannot claim the shop', { timeout: 40_000 }, async () => {
    process.env.SETUP_TOKEN = 'abc123'
    await assert.rejects(completeSetup(account), SetupError)
    await assert.rejects(completeSetup({ ...account, token: 'abc124' }), SetupError)
    await assert.rejects(completeSetup({ ...account, token: '' }), SetupError)
    assert.equal(await isSetupComplete(), false)
  })

  test('the right token creates the owner', { timeout: 40_000 }, async () => {
    process.env.SETUP_TOKEN = 'abc123'
    const user = await completeSetup({ ...account, token: 'abc123' })
    assert.equal(user.email, account.email)
    assert.equal(await isSetupComplete(), true)
  })
})
