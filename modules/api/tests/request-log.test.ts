// The request log carries no sign-in codes or preview tokens, which travel in the query string.
import assert from 'node:assert/strict'
import { test } from 'node:test'

process.env.DATABASE_URL = 'pglite:memory'
process.env.SHOPNEX_SECRET = 'test-secret-test-secret-test-secret-0123'

const { app } = await import('../src/app')

test('the code, state and previewToken of a request stay out of the log; other parameters stay', async () => {
  const lines: string[] = []
  const info = console.info
  console.info = (...args: unknown[]) => void lines.push(args.join(' '))
  try {
    await app.request('/api/v1/storefront/theme?previewToken=SECRET1&first=5')
    await app.request('/api/auth/callback/google?state=SECRET2&code=SECRET3&scope=email')
  } finally {
    console.info = info
  }
  const text = lines.join('\n')
  assert.ok(text.includes('first=5'), 'the log still shows the request')
  assert.ok(text.includes('scope=email'))
  for (const secret of ['SECRET1', 'SECRET2', 'SECRET3']) assert.ok(!text.includes(secret), secret)
})
