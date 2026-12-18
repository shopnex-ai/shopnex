import assert from 'node:assert/strict'
import { afterEach, before, beforeEach, describe, test } from 'node:test'
import * as fx from './fixtures'
import { addressSuggestionSettings } from '../src/cart.schema'

// Address suggestions: the settings (the key is kept encrypted and never returned), each provider's answer turned into one
// shape, and that a failing or abusive lookup only means no suggestions. The providers are faked at fetch.
const { db, SHOP, OTHER_SHOP } = fx
const { addressSuggestionService: service, CartError } = await import('../src')

const realFetch = globalThis.fetch
let calls: { url: string; init?: RequestInit }[] = []
let reply: (url: string) => unknown = () => ({})
const fail = (code: string) => (e: unknown) => e instanceof CartError && e.code === code

before(async () => {
  await fx.prepareDatabase()
  await fx.otherShop()
})
beforeEach(async () => {
  calls = []
  reply = () => ({})
  globalThis.fetch = ((url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    const body = reply(String(url))
    return Promise.resolve(
      body instanceof Response
        ? body
        : new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }),
    )
  }) as typeof fetch
  await db.delete(addressSuggestionSettings)
})
afterEach(() => {
  globalThis.fetch = realFetch
})

const FRANCE = {
  features: [
    {
      properties: {
        id: 'a1',
        name: '8 Boulevard du Port',
        postcode: '80000',
        city: 'Amiens',
        label: '8 Boulevard du Port 80000 Amiens',
      },
    },
    { properties: { id: '', name: 'no id' } },
  ],
}

describe('settings', () => {
  test('are off until a provider is saved', async () => {
    assert.deepEqual(await service.getSettings(SHOP, db), { provider: null, hasKey: false })
    assert.equal(await service.enabled(SHOP, db), false)
  })

  test('France needs no key and is tested with a real lookup before it is saved', async () => {
    reply = () => FRANCE
    assert.deepEqual(await service.saveSettings(SHOP, { provider: 'france' }, db), {
      provider: 'france',
      hasKey: false,
    })
    assert.match(calls[0]!.url, /^https:\/\/api-adresse\.data\.gouv\.fr\/search\//)
    assert.equal(await service.enabled(SHOP, db), true)
  })

  test('a keyed provider needs its key, keeps it encrypted, and keeps it when the form sends none', async () => {
    reply = () => ({ results: [{ address_line1: '8 Boulevard du Port', country_code: 'fr' }] })
    await assert.rejects(service.saveSettings(SHOP, { provider: 'geoapify' }, db), fail('ADDRESS_KEY_REQUIRED'))
    assert.deepEqual(await service.saveSettings(SHOP, { provider: 'geoapify', apiKey: 'sekret-key' }, db), {
      provider: 'geoapify',
      hasKey: true,
    })
    const [row] = await db.select().from(addressSuggestionSettings)
    assert.notEqual(row!.apiKey, 'sekret-key')
    assert.doesNotMatch(JSON.stringify(await service.getSettings(SHOP, db)), /sekret/)
    // Saved again without a key (the form leaves it blank): the saved one is used
    await service.saveSettings(SHOP, { provider: 'geoapify' }, db)
    assert.match(calls.at(-1)!.url, /apiKey=sekret-key/)
  })

  test('a provider that refuses the test lookup is not saved', async () => {
    reply = () => new Response('nope', { status: 403 })
    await assert.rejects(
      service.saveSettings(SHOP, { provider: 'mapbox', apiKey: 'bad' }, db),
      fail('ADDRESS_PROVIDER_FAILED'),
    )
    assert.equal(await service.enabled(SHOP, db), false)
  })

  test('null switches suggestions off, and shops are separate', async () => {
    reply = () => FRANCE
    await service.saveSettings(SHOP, { provider: 'france' }, db)
    assert.equal(await service.enabled(OTHER_SHOP, db), false)
    assert.deepEqual(await service.saveSettings(SHOP, { provider: null }, db), { provider: null, hasKey: false })
  })
})

describe('suggestions', () => {
  test('France answers with the address parts, and only for France', async () => {
    reply = () => FRANCE
    await service.saveSettings(SHOP, { provider: 'france' }, db)
    const found = await service.suggest(SHOP, { query: '8 boulevard du port', countryCode: 'FR' }, db)
    assert.deepEqual(found, [
      {
        id: 'a1',
        label: '8 Boulevard du Port 80000 Amiens',
        address: { address1: '8 Boulevard du Port', zip: '80000', city: 'Amiens', province: '', countryCode: 'FR' },
      },
    ])
    const before = calls.length
    assert.deepEqual(await service.suggest(SHOP, { query: '8 boulevard du port', countryCode: 'DE' }, db), [])
    assert.equal(calls.length, before)
  })

  test('Geoapify and Mapbox answer with the parts in one call', async () => {
    reply = () => ({
      results: [
        {
          place_id: 'g1',
          formatted: 'x',
          address_line1: '1 Main St',
          postcode: '10001',
          city: 'New York',
          state: 'NY',
          country_code: 'us',
        },
      ],
    })
    await service.saveSettings(SHOP, { provider: 'geoapify', apiKey: 'k' }, db)
    const geo = await service.suggest(SHOP, { query: '1 main st', countryCode: 'US' }, db)
    assert.deepEqual(geo[0]!.address, {
      address1: '1 Main St',
      zip: '10001',
      city: 'New York',
      province: 'NY',
      countryCode: 'US',
    })
    assert.match(calls.at(-1)!.url, /filter=countrycode%3Aus/)

    reply = () => ({
      features: [
        {
          properties: {
            mapbox_id: 'm1',
            name: '1 Main St',
            full_address: '1 Main St, New York',
            context: {
              postcode: { name: '10001' },
              place: { name: 'New York' },
              region: { region_code: 'NY' },
              country: { country_code: 'US' },
            },
          },
        },
      ],
    })
    await service.saveSettings(SHOP, { provider: 'mapbox', apiKey: 'k2' }, db)
    const box = await service.suggest(SHOP, { query: '1 main st', countryCode: 'US' }, db)
    assert.deepEqual(box[0]!.address, {
      address1: '1 Main St',
      zip: '10001',
      city: 'New York',
      province: 'NY',
      countryCode: 'US',
    })
  })

  test('Google suggests places, and resolves the parts on selection', async () => {
    reply = (url) =>
      url.includes(':autocomplete')
        ? {
            suggestions: [
              { placePrediction: { placeId: 'ChIJabc', text: { text: '1600 Amphitheatre Pkwy, Mountain View' } } },
              { queryPrediction: {} },
            ],
          }
        : {
            formattedAddress: '1600 Amphitheatre Pkwy, Mountain View, CA 94043, USA',
            addressComponents: [
              { longText: '94043', types: ['postal_code'] },
              { longText: 'Mountain View', types: ['locality'] },
              { longText: 'California', shortText: 'CA', types: ['administrative_area_level_1'] },
              { longText: 'United States', shortText: 'US', types: ['country'] },
            ],
          }
    await service.saveSettings(SHOP, { provider: 'google', apiKey: 'gk' }, db)
    const found = await service.suggest(SHOP, { query: '1600 amphitheatre', countryCode: 'US' }, db)
    assert.deepEqual(found, [{ id: 'ChIJabc', label: '1600 Amphitheatre Pkwy, Mountain View' }])
    assert.equal((calls.at(-1)!.init?.headers as Record<string, string>)['x-goog-api-key'], 'gk')
    assert.deepEqual(await service.resolve(SHOP, { id: 'ChIJabc' }, db), {
      address1: '1600 Amphitheatre Pkwy',
      zip: '94043',
      city: 'Mountain View',
      province: 'CA',
      countryCode: 'US',
    })
    // An id that is not a place id never reaches the provider
    const n = calls.length
    assert.equal(await service.resolve(SHOP, { id: '../../x' }, db), null)
    assert.equal(calls.length, n)
  })

  test('nothing is asked when it is off, the text is short, or the provider fails', async () => {
    assert.deepEqual(await service.suggest(SHOP, { query: '8 boulevard', countryCode: 'FR' }, db), [])
    assert.equal(calls.length, 0)
    reply = () => FRANCE
    await service.saveSettings(SHOP, { provider: 'france' }, db)
    const n = calls.length
    assert.deepEqual(await service.suggest(SHOP, { query: '8 b', countryCode: 'FR' }, db), [])
    assert.equal(calls.length, n)
    reply = () => new Response('down', { status: 500 })
    assert.deepEqual(await service.suggest(SHOP, { query: '8 boulevard du port', countryCode: 'FR' }, db), [])
  })

  test('a buyer asking too often gets nothing instead of costing the shop', async () => {
    reply = () => FRANCE
    await service.saveSettings(SHOP, { provider: 'france' }, db)
    let answered = 0
    for (let i = 0; i < 60; i++)
      if (
        (await service.suggest(SHOP, { query: '8 boulevard du port', countryCode: 'FR', buyer: 'rate-test' }, db))
          .length
      )
        answered++
    assert.ok(answered > 0 && answered < 60)
  })
})
