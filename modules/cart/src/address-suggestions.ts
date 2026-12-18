// Address suggestions while the buyer types at checkout (Settings → Checkout → Address suggestions). The shop picks a
// provider; the checkout asks the server, which asks the provider, so a shop's key never reaches the browser and the
// buyer's browser never talks to the provider. Only the typed text and the country leave the server, and only the chosen
// address is kept (on the order, as the buyer's own input). Every query is scoped by shopId.
import { eq } from 'drizzle-orm'
import { type Conn } from '@shopnex/db'
import { decryptSecret, encryptSecret } from '@shopnex/db/secrets'
import { CartError } from './cart.errors'
import { addressSuggestionSettings, type AddressProvider } from './cart.schema'

export type SuggestedAddress = { address1: string; zip: string; city: string; province: string; countryCode: string }
/** `address` is set when the provider answers with the parts; otherwise `id` is resolved on selection (Google) */
export type Suggestion = { id: string; label: string; address?: SuggestedAddress }

interface Adapter {
  needsKey: boolean
  suggest(query: string, country: string | null, key: string | null): Promise<Suggestion[]>
  resolve?(id: string, key: string | null): Promise<SuggestedAddress | null>
  /** A lookup that must work for the shop to save the provider */
  sample: { query: string; country: string }
}

const TIMEOUT_MS = 5000
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

async function getJson(url: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`The provider answered HTTP ${String(res.status)}`)
  return res.json()
}
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]) : [])
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

// France: the state's own address base, free and keyless (adresse.data.gouv.fr)
const france: Adapter = {
  needsKey: false,
  sample: { query: '8 boulevard du port amiens', country: 'FR' },
  async suggest(query, country) {
    if (country && country !== 'FR') return []
    const url = `https://api-adresse.data.gouv.fr/search/?${new URLSearchParams({ q: query, limit: '5', autocomplete: '1' })}`
    const body = obj(await getJson(url))
    return list(body.features).flatMap((f) => {
      const p = obj(f.properties)
      const address1 = str(p.name)
      if (!address1 || !str(p.id)) return []
      return [
        {
          id: str(p.id),
          label: str(p.label) || address1,
          address: { address1, zip: str(p.postcode), city: str(p.city), province: '', countryCode: 'FR' },
        },
      ]
    })
  },
}

// Geoapify (EU based, free tier): the shop's own key
const geoapify: Adapter = {
  needsKey: true,
  sample: { query: '8 boulevard du port amiens', country: 'FR' },
  async suggest(query, country, key) {
    const params = new URLSearchParams({ text: query, limit: '5', format: 'json', apiKey: key ?? '' })
    if (country) params.set('filter', `countrycode:${country.toLowerCase()}`)
    const body = obj(await getJson(`https://api.geoapify.com/v1/geocode/autocomplete?${params}`))
    return list(body.results).flatMap((r) => {
      const address1 = str(r.address_line1)
      const countryCode = str(r.country_code).toUpperCase()
      if (!address1 || !countryCode) return []
      return [
        {
          id: str(r.place_id) || str(r.formatted),
          label: str(r.formatted) || address1,
          address: { address1, zip: str(r.postcode), city: str(r.city), province: str(r.state), countryCode },
        },
      ]
    })
  },
}

// Mapbox Geocoding (temporary results: they may be shown and used to fill the form, not stored as a map database)
const mapbox: Adapter = {
  needsKey: true,
  sample: { query: '1600 pennsylvania avenue washington', country: 'US' },
  async suggest(query, country, key) {
    const params = new URLSearchParams({
      q: query,
      autocomplete: 'true',
      types: 'address',
      limit: '5',
      access_token: key ?? '',
    })
    if (country) params.set('country', country.toLowerCase())
    const body = obj(await getJson(`https://api.mapbox.com/search/geocode/v6/forward?${params}`))
    return list(body.features).flatMap((f) => {
      const p = obj(f.properties)
      const ctx = obj(p.context)
      const address1 = str(p.name)
      const countryCode = str(obj(ctx.country).country_code).toUpperCase()
      if (!address1 || !countryCode) return []
      return [
        {
          id: str(p.mapbox_id) || str(p.full_address),
          label: str(p.full_address) || address1,
          address: {
            address1,
            zip: str(obj(ctx.postcode).name),
            city: str(obj(ctx.place).name) || str(obj(ctx.locality).name),
            province: str(obj(ctx.region).region_code) || str(obj(ctx.region).name),
            countryCode,
          },
        },
      ]
    })
  },
}

// Google Places (New): the suggestion is a place id; the address parts come with a second request on selection
const PLACE_ID = /^[A-Za-z0-9_-]{1,300}$/
const google: Adapter = {
  needsKey: true,
  sample: { query: '1600 amphitheatre parkway', country: 'US' },
  async suggest(query, country, key) {
    const body = obj(
      await getJson('https://places.googleapis.com/v1/places:autocomplete', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key ?? '' },
        body: JSON.stringify({ input: query, ...(country ? { includedRegionCodes: [country.toLowerCase()] } : {}) }),
      }),
    )
    return list(body.suggestions).flatMap((s) => {
      const p = obj(s.placePrediction)
      const id = str(p.placeId)
      const label = str(obj(p.text).text)
      return PLACE_ID.test(id) && label ? [{ id, label }] : []
    })
  },
  async resolve(id, key) {
    if (!PLACE_ID.test(id)) return null
    const place = obj(
      await getJson(`https://places.googleapis.com/v1/places/${id}?fields=addressComponents,formattedAddress`, {
        headers: { 'x-goog-api-key': key ?? '' },
      }),
    )
    const part = (type: string) =>
      list(place.addressComponents).find((c) => Array.isArray(c.types) && c.types.includes(type))
    const country = str(part('country')?.shortText)
    // The first line of the formatted address is already in the country's own order (number first or last)
    const address1 = str(place.formattedAddress).split(',')[0]?.trim() ?? ''
    if (!country || !address1) return null
    return {
      address1,
      zip: str(part('postal_code')?.longText),
      city: str(part('locality')?.longText) || str(part('postal_town')?.longText),
      province: str(part('administrative_area_level_1')?.shortText),
      countryCode: country.toUpperCase(),
    }
  },
}

const ADAPTERS: Record<AddressProvider, Adapter> = { france, geoapify, mapbox, google }

// --- settings (admin) ---

const row = async (shopId: string, conn: Conn) =>
  (await conn.select().from(addressSuggestionSettings).where(eq(addressSuggestionSettings.shopId, shopId)))[0] ?? null

// Never returns the key, only whether one is saved
export async function getSettings(shopId: string, conn: Conn) {
  const r = await row(shopId, conn)
  return { provider: r?.provider ?? null, hasKey: Boolean(r?.apiKey) }
}

export type SettingsInput = { provider: AddressProvider | null; apiKey?: string }

async function keyFor(shopId: string, input: SettingsInput, conn: Conn) {
  if (!input.provider || !ADAPTERS[input.provider].needsKey) return null
  if (input.apiKey) return input.apiKey
  const r = await row(shopId, conn)
  if (r?.provider === input.provider && r.apiKey) return decryptSecret(r.apiKey)
  throw new CartError('ADDRESS_KEY_REQUIRED', 'Enter the provider API key')
}

/** A real lookup with the provider and key as given; the settings are not saved */
export async function test(shopId: string, input: SettingsInput, conn: Conn) {
  if (!input.provider) return { ok: true as const, count: 0 }
  const adapter = ADAPTERS[input.provider]
  const key = await keyFor(shopId, input, conn)
  try {
    const found = await adapter.suggest(adapter.sample.query, adapter.sample.country, key)
    return { ok: true as const, count: found.length }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
  }
}

// Saving runs the test first, so a broken setup never reaches a buyer. null switches suggestions off.
export async function saveSettings(shopId: string, input: SettingsInput, conn: Conn) {
  if (!input.provider) {
    await conn.delete(addressSuggestionSettings).where(eq(addressSuggestionSettings.shopId, shopId))
    return getSettings(shopId, conn)
  }
  const result = await test(shopId, input, conn)
  if (!result.ok) throw new CartError('ADDRESS_PROVIDER_FAILED', `Lookup failed: ${result.error}`)
  const key = await keyFor(shopId, input, conn)
  const apiKey = key ? encryptSecret(key) : null
  await conn
    .insert(addressSuggestionSettings)
    .values({ shopId, provider: input.provider, apiKey })
    .onConflictDoUpdate({
      target: addressSuggestionSettings.shopId,
      set: { provider: input.provider, apiKey, updatedAt: new Date() },
    })
  return getSettings(shopId, conn)
}

// --- the checkout ---

export async function enabled(shopId: string, conn: Conn) {
  return (await row(shopId, conn)) !== null
}

// A small per-shop and per-buyer limit: the shop pays for a keyed provider's requests
const WINDOW_MS = 60_000
const MAX_PER_WINDOW = 40
const hits = new Map<string, number[]>()
function allow(bucket: string, now = Date.now()) {
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < WINDOW_MS)
  if (recent.length >= MAX_PER_WINDOW) {
    hits.set(bucket, recent)
    return false
  }
  hits.set(bucket, [...recent, now])
  if (hits.size > 5000) for (const [k, v] of hits) if (v.every((t) => now - t >= WINDOW_MS)) hits.delete(k)
  return true
}

/** [] when suggestions are off, the query is too short, the buyer asks too often, or the provider fails */
export async function suggest(
  shopId: string,
  input: { query: string; countryCode: string; buyer?: string },
  conn: Conn,
): Promise<Suggestion[]> {
  const query = input.query.trim().slice(0, 200)
  const country = /^[A-Z]{2}$/.test(input.countryCode) ? input.countryCode : null
  if (query.length < 4) return []
  const r = await row(shopId, conn)
  if (!r || !allow(`${shopId}:${input.buyer ?? ''}`)) return []
  try {
    return await ADAPTERS[r.provider].suggest(query, country, r.apiKey ? decryptSecret(r.apiKey) : null)
  } catch {
    return []
  }
}

/** The parts of a suggestion that came without them; null when it can't be resolved */
export async function resolve(shopId: string, input: { id: string }, conn: Conn): Promise<SuggestedAddress | null> {
  const r = await row(shopId, conn)
  const adapter = r && ADAPTERS[r.provider]
  if (!r || !adapter?.resolve) return null
  try {
    return await adapter.resolve(input.id, r.apiKey ? decryptSecret(r.apiKey) : null)
  } catch {
    return null
  }
}
