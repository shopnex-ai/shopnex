// Settings: what is remembered, what is never read back, and that "ready" cannot outlive the keys it stands for.
import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import type { ShopContext } from '@shopnex/app'
import { credentialsFor, hint, isReady, readConnection, writeConnection } from '../src/settings'

let store: Map<string, unknown>
let secrets: Map<string, string>
let shop: ShopContext
let failWrites: boolean

beforeEach(() => {
  store = new Map()
  secrets = new Map()
  failWrites = false
  shop = {
    data: {
      async get(key: string) {
        return (store.get(key) as never) ?? null
      },
      async set(key: string, value: unknown) {
        if (failWrites) throw new Error('APP_DATA_TOO_LARGE')
        store.set(key, value)
      },
      async delete(key: string) {
        store.delete(key)
      },
      async getSecret(key: string) {
        // A rotated app key decrypts to null, which is what this models
        return secrets.get(key) ?? null
      },
      async setSecret(key: string, value: string) {
        secrets.set(key, value)
      },
    },
  } as unknown as ShopContext
})

const connect = async (patch: { verified?: boolean } = {}) => {
  await shop.data.setSecret('cashfree_client_id', 'TEST10551649')
  await shop.data.setSecret('cashfree_client_secret', 'cfsk_test_secret')
  await writeConnection(shop, {
    environment: 'sandbox',
    clientIdHint: hint('TEST10551649'),
    verified: patch.verified ?? true,
  })
}

test('a connection holds no secret', async () => {
  await connect()
  const record = JSON.stringify(store.get('cashfree'))
  assert.doesNotMatch(record, /cfsk_test_secret/)
  assert.doesNotMatch(record, /TEST10551649/)
  assert.match(record, /sandbox/, 'the environment is not a secret and belongs in the record')
})

test('the hint shows only the tail of the client id', () => {
  assert.equal(hint('TEST10551649f5757dd8'), '••••7dd8')
  assert.equal(hint('abc'), '••••')
})

test('the keys come back for the client', async () => {
  await connect()
  assert.deepEqual(await credentialsFor(shop), {
    environment: 'sandbox',
    clientId: 'TEST10551649',
    clientSecret: 'cfsk_test_secret',
  })
})

test('a shop that never connected has no credentials', async () => {
  assert.equal(await credentialsFor(shop), null)
})

test('a connection whose secret cannot be read is not a connection', async () => {
  // This is what a rotated app key looks like: the record survives, the sealed value does not
  await connect()
  secrets.delete('cashfree_client_secret')
  assert.equal(await credentialsFor(shop), null)
  assert.equal(await isReady(shop), false, 'a shop whose keys cannot be read must not show as ready')
  assert.ok(await readConnection(shop), 'the record is still there, so the page can say reconnect')
})

test('a connection whose client id cannot be read is not a connection', async () => {
  await connect()
  secrets.delete('cashfree_client_id')
  assert.equal(await credentialsFor(shop), null)
})

test('ready needs both a verified connection and readable keys', async () => {
  await connect({ verified: true })
  assert.equal(await isReady(shop), true)

  await connect({ verified: false })
  assert.equal(await isReady(shop), false, 'saved but unproven is not ready')

  await connect({ verified: true })
  secrets.clear()
  assert.equal(await isReady(shop), false)
})

test('a completely fresh shop is not ready and has no record', async () => {
  assert.equal(await isReady(shop), false)
  assert.equal(await readConnection(shop), null)
})

test('an unreadable app data record reads as no connection rather than throwing', async () => {
  const broken = {
    data: {
      async get() {
        throw new Error('storage is down')
      },
      async set() {},
      async delete() {},
      async getSecret() {
        return null
      },
      async setSecret() {},
    },
  } as unknown as ShopContext
  assert.equal(await readConnection(broken), null)
  assert.equal(await credentialsFor(broken), null)
  assert.equal(await isReady(broken), false)
})

test('the environment is remembered, so the page and the pay page agree', async () => {
  await connect()
  await writeConnection(shop, { environment: 'production', clientIdHint: 'x', verified: true })
  assert.equal((await credentialsFor(shop))!.environment, 'production')
})
