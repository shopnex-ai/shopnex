// Carrier services (Shopify CarrierService): apps that quote shipping rates at checkout. An app registers
// itself for a shop (configure); once the buyer's address is known, `quote` asks every active, ready service for
// rates with a signed request (see @shopnex/marketplace-sdk/shipping). A slow, failing or invalid answer only
// means no rates from that app: the shop's flat rates and the other apps still show. A rate can need a pickup
// point: the app then lists the points near the buyer (`pickupPoints`) and the buyer chooses one.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'
import { callApp, instanceSigner, instanceUrl } from '@shopnex/apps'
import { type Conn } from '@shopnex/db'
import { shopnexSecret } from '@shopnex/db/secrets'
import {
  signPickupPointsRequest,
  signRatesRequest,
  type PickupPoint,
  type PickupPointsRequest,
  type RatesRequest,
} from '@shopnex/marketplace-sdk/shipping'
import { CartError } from './cart.errors'
import { log } from './log'
import { appInstallations } from '@shopnex/apps/schema'
import { apps } from '@shopnex/core/schema'
import { carrierServices } from './cart.schema'

// Checkout waits for these, so keep it short
const TIMEOUT_MS = 5000
const MAX_RATES_PER_SERVICE = 20
// 1,000,000.00 in any currency: a guard against a broken app, not a business rule
const MAX_PRICE_CENTS = 100_000_000
const MAX_RESPONSE_BYTES = 256 * 1024
const MAX_PICKUP_POINTS = 50
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** What the rate id of a carrier rate looks like: carrier:{service id}:{the app's code} */
const PREFIX = 'carrier:'
export const isCarrierRateId = (id: string) => id.startsWith(PREFIX)
const rateId = (serviceId: string, code: string) => `${PREFIX}${serviceId}:${code}`
/** The service and the app's code in a carrier rate id (the code may itself contain colons) */
function parseRateId(id: string) {
  if (!isCarrierRateId(id)) return null
  const rest = id.slice(PREFIX.length)
  const colon = rest.indexOf(':')
  return colon > 0 ? { serviceId: rest.slice(0, colon), code: rest.slice(colon + 1) } : null
}

export type ConfigureInput = {
  /** Shown at checkout next to the rates, e.g. "CJ Dropshipping" (staff can rename it) */
  name: string
  ratesUrl: string
  /** Where ShopNex asks for pickup points, for rates that need one. Omitted: unchanged; null: none. */
  pickupPointsUrl?: string | null
  /** false: hidden at checkout (e.g. the merchant hasn't finished connecting the carrier) */
  ready: boolean
}

const origin = (url: string) => {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null
  } catch {
    return null
  }
}

/**
 * Creates or updates the app's carrier service in this shop. The rates URL must be on the app's own origin (its
 * registered app URL), so an app can't point ShopNex at someone else's server. Staff's name and switch stay.
 */
export async function configure(shopId: string, appId: string, input: ConfigureInput, conn: Conn) {
  const [app] = await conn.select().from(apps).where(eq(apps.id, appId))
  if (!app) throw new CartError('NOT_A_CARRIER_APP', 'Only an installed app can configure a carrier service')
  const appOrigin = origin(app.appUrl)
  if (!appOrigin || origin(input.ratesUrl) !== appOrigin) {
    throw new CartError('INVALID_RATES_URL', `The rates URL must be on the app's origin (${appOrigin})`)
  }
  if (input.pickupPointsUrl && origin(input.pickupPointsUrl) !== appOrigin) {
    throw new CartError('INVALID_RATES_URL', `The pickup points URL must be on the app's origin (${appOrigin})`)
  }
  const pickup = input.pickupPointsUrl === undefined ? {} : { pickupPointsUrl: input.pickupPointsUrl || null }
  const [existing] = await conn
    .select()
    .from(carrierServices)
    .where(and(eq(carrierServices.shopId, shopId), eq(carrierServices.appId, appId)))
  if (existing) {
    const [service] = await conn
      .update(carrierServices)
      .set({ ratesUrl: input.ratesUrl, ready: input.ready, ...pickup, updatedAt: new Date() })
      .where(eq(carrierServices.id, existing.id))
      .returning()
    return service!
  }
  const [service] = await conn
    .insert(carrierServices)
    .values({ shopId, appId, name: input.name, ratesUrl: input.ratesUrl, ready: input.ready, ...pickup })
    .returning()
  return service!
}

export async function list(shopId: string, opts: { usableOnly?: boolean } = {}, conn: Conn) {
  return conn
    .select()
    .from(carrierServices)
    .where(
      and(
        eq(carrierServices.shopId, shopId),
        opts.usableOnly ? eq(carrierServices.active, true) : undefined,
        opts.usableOnly ? eq(carrierServices.ready, true) : undefined,
      ),
    )
    .orderBy(asc(carrierServices.createdAt))
}

/** Staff: rename or switch off. Null when the service isn't in this shop. */
export async function update(shopId: string, id: string, patch: { name?: string; active?: boolean }, conn: Conn) {
  const [service] = await conn
    .update(carrierServices)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(carrierServices.shopId, shopId), eq(carrierServices.id, id)))
    .returning()
  return service ?? null
}

/**
 * Apps that can quote shipping (allowed write_shipping) and aren't installed in this shop yet, for the install card
 * in Settings → Shipping. An app that also imports products (write_products, a dropshipping app) is a different kind
 * of app that happens to quote its own freight: it is installed from Apps, not offered here.
 */
export async function availableApps(shopId: string, conn: Conn) {
  const rows = await conn
    .select({ app: apps, installationId: appInstallations.id })
    .from(apps)
    .leftJoin(
      appInstallations,
      and(
        eq(appInstallations.appId, apps.id),
        eq(appInstallations.shopId, shopId),
        isNull(appInstallations.uninstalledAt),
      ),
    )
    .where(
      and(
        sql`'write_shipping' = any(${apps.scopes})`,
        sql`not ('write_products' = any(${apps.scopes}))`,
        isNull(apps.delistedAt),
      ),
    )
  return rows
    .filter((r) => r.installationId === null)
    .map(({ app }) => ({
      id: app.id,
      name: app.name,
      description: app.description,
      iconUrl: app.iconUrl,
      appUrl: app.appUrl,
      clientId: app.clientId,
      redirectUrls: app.redirectUrls,
    }))
}

export type QuoteInput = Pick<
  RatesRequest,
  'currency' | 'destination' | 'items' | 'subtotalCents' | 'customFields' | 'pickupPoint'
>

export type CarrierRate = {
  /** carrier:{service id}:{code}: what the buyer picks and checkout sends back */
  id: string
  title: string
  priceCents: number
  description: string | null
  /** The carrier service's name */
  carrier: string
  /** The buyer must choose a pickup point (see pickupPoints) */
  pickupPoint: boolean
}

// Signed with this instance's key; the app checks it against our published keys (`instance` in the body)
async function post(url: string, request: RatesRequest | PickupPointsRequest) {
  const body = JSON.stringify(request)
  const sign = request.kind === 'rates' ? signRatesRequest : signPickupPointsRequest
  const res = await callApp(url, {
    headers: await sign(await instanceSigner(), request.id, body),
    body,
    timeoutMs: TIMEOUT_MS,
    maxBytes: MAX_RESPONSE_BYTES,
  })
  if (!res.ok) throw new Error(`${res.status} ${res.text.slice(0, 200) || res.statusText}`)
  return JSON.parse(res.text) as unknown
}

/** Rates from one service; anything wrong with the app or its answer gives none */
async function quoteService(
  service: { id: string; name: string; ratesUrl: string; pickupPointsUrl: string | null },
  shopId: string,
  input: QuoteInput,
): Promise<CarrierRate[]> {
  try {
    const answer = (await post(service.ratesUrl, {
      kind: 'rates',
      id: randomUUID(),
      instance: await instanceUrl(),
      shopId,
      ...input,
    })) as { rates?: unknown } | null
    if (!Array.isArray(answer?.rates)) throw new Error('The app answered without rates')
    const seen = new Set<string>()
    const rates: CarrierRate[] = []
    for (const r of answer.rates.slice(0, MAX_RATES_PER_SERVICE)) {
      const { code, name, priceCents, description, pickupPoint } = (r ?? {}) as Record<string, unknown>
      if (typeof code !== 'string' || !code || code.length > 100 || seen.has(code)) continue
      if (typeof name !== 'string' || !name.trim() || name.length > 200) continue
      if (!Number.isInteger(priceCents) || (priceCents as number) < 0 || (priceCents as number) > MAX_PRICE_CENTS)
        continue
      seen.add(code)
      rates.push({
        id: rateId(service.id, code),
        title: name.trim(),
        priceCents: priceCents as number,
        description: typeof description === 'string' && description.trim() ? description.trim().slice(0, 300) : null,
        carrier: service.name,
        // Only a service that can list points can ask for one
        pickupPoint: Boolean(service.pickupPointsUrl) && (pickupPoint as { required?: unknown })?.required === true,
      })
    }
    return rates
  } catch (error) {
    log.error({ err: error, shopId }, 'carrier service %s failed', service.name)
    return []
  }
}

/** Rates from every active, ready carrier service, cheapest first. Needs a destination country at least. */
export async function quote(shopId: string, input: QuoteInput, conn: Conn): Promise<CarrierRate[]> {
  if (!input.destination.countryCode) return []
  const services = await list(shopId, { usableOnly: true }, conn)
  const rates = (await Promise.all(services.map((s) => quoteService(s, shopId, input)))).flat()
  return rates.sort((a, b) => a.priceCents - b.priceCents)
}

const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
const coordinate = (v: unknown, limit: number) =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= limit ? v : null

/**
 * A pickup point as stored on an order: only known fields, trimmed and bounded. Null when it lacks what a buyer
 * needs to find it (an id, a name, a street, a city, a country). Used on the app's answer; what the buyer sends
 * back goes through verifyPickupPoint.
 */
export function cleanPickupPoint(value: unknown): PickupPoint | null {
  const p = (value ?? {}) as Record<string, unknown>
  const id = text(p.id, 100)
  const name = text(p.name, 200)
  const address1 = text(p.address1, 200)
  const city = text(p.city, 100)
  const countryCode = text(p.countryCode, 10)?.toUpperCase() ?? null
  if (!id || !name || !address1 || !city || !countryCode || !/^[A-Z]{2}$/.test(countryCode)) return null
  const distance = typeof p.distanceMeters === 'number' && p.distanceMeters >= 0 ? Math.round(p.distanceMeters) : null
  return {
    id,
    name,
    address1,
    address2: text(p.address2, 200),
    zip: text(p.zip, 20),
    city,
    countryCode,
    latitude: coordinate(p.latitude, 90),
    longitude: coordinate(p.longitude, 180),
    distanceMeters: distance,
    openingHours: text(p.openingHours, 500),
  }
}

/** A point as listed to the buyer: signed by this instance, so placing the order can tell it came from the app */
export type SignedPickupPoint = PickupPoint & { signature: string }

const pickupKey = () => createHmac('sha256', shopnexSecret()).update('shopnex:pickup-point:v1').digest()
// A listed point can be ordered for this long: a point that has closed since is not accepted forever
const PICKUP_POINT_TTL_SECONDS = 2 * 60 * 60
// Over the shop, the carrier rate, the expiry and every stored field in a fixed order: a point listed for one rate
// (or shop) can't be reused with another, no field can be changed, and the expiry can't be moved
const pickupMac = (shopId: string, carrierRateId: string, expires: number, p: PickupPoint) =>
  createHmac('sha256', pickupKey())
    .update(
      JSON.stringify([
        shopId,
        expires,
        carrierRateId,
        p.id,
        p.name,
        p.address1,
        p.address2,
        p.zip,
        p.city,
        p.countryCode,
        p.latitude,
        p.longitude,
        p.distanceMeters,
        p.openingHours,
      ]),
    )
    .digest('base64url')

/** `{expiry in unix seconds}.{mac}` */
const pickupSignature = (shopId: string, carrierRateId: string, p: PickupPoint) => {
  const expires = Math.floor(Date.now() / 1000) + PICKUP_POINT_TTL_SECONDS
  return `${expires}.${pickupMac(shopId, carrierRateId, expires, p)}`
}

/**
 * The point the buyer sent when placing the order, in the stored shape, if it is one this instance listed for that
 * shop and carrier rate (see pickupPoints) and not long ago; null otherwise (unsigned, changed, expired, or listed
 * for another rate).
 */
export function verifyPickupPoint(
  shopId: string,
  carrierRateId: string,
  value: unknown,
  now = Date.now(),
): PickupPoint | null {
  const point = cleanPickupPoint(value)
  const given = (value as { signature?: unknown } | null)?.signature
  if (!point || typeof given !== 'string') return null
  const [expiry, mac = ''] = given.split('.')
  const expires = Number(expiry)
  if (!Number.isInteger(expires) || expires < now / 1000) return null
  const expected = Buffer.from(pickupMac(shopId, carrierRateId, expires, point))
  const actual = Buffer.from(mac)
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? point : null
}

export type PickupSearch = PickupPointsRequest['near']

/**
 * The pickup points the app behind a carrier rate offers near a place, for the buyer to choose from. Empty when the
 * rate isn't one of an active, ready service that lists points, or when the app fails (the buyer can search again).
 */
export async function pickupPoints(
  shopId: string,
  carrierRateId: string,
  near: PickupSearch,
  conn: Conn,
): Promise<SignedPickupPoint[]> {
  const parsed = parseRateId(carrierRateId)
  if (!parsed || !UUID.test(parsed.serviceId) || !/^[A-Z]{2}$/.test(near.countryCode)) return []
  const [service] = await conn
    .select()
    .from(carrierServices)
    .where(
      and(
        eq(carrierServices.shopId, shopId),
        eq(carrierServices.id, parsed.serviceId),
        eq(carrierServices.active, true),
        eq(carrierServices.ready, true),
      ),
    )
  if (!service?.pickupPointsUrl) return []
  try {
    const answer = (await post(service.pickupPointsUrl, {
      kind: 'pickup-points',
      id: randomUUID(),
      instance: await instanceUrl(),
      shopId,
      rateCode: parsed.code,
      near,
    })) as { points?: unknown } | null
    if (!Array.isArray(answer?.points)) throw new Error('The app answered without points')
    const seen = new Set<string>()
    const points: SignedPickupPoint[] = []
    for (const raw of answer.points) {
      const p = cleanPickupPoint(raw)
      if (!p || seen.has(p.id)) continue
      seen.add(p.id)
      points.push({ ...p, signature: pickupSignature(shopId, carrierRateId, p) })
      if (points.length === MAX_PICKUP_POINTS) break
    }
    return points
  } catch (error) {
    log.error({ err: error, shopId }, 'carrier service %s: pickup points failed', service.name)
    return []
  }
}
