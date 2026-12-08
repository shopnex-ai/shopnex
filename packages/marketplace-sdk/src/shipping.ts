// Carrier services (like Shopify's CarrierService API): an app that quotes shipping rates at checkout, from a
// carrier's live prices instead of the shop's flat rates.
//
//   1. The app registers itself for the shop: POST /api/v1/admin/carrier-services/configure
//      (scope write_shipping) with its rates URL.
//   2. Once the buyer's address is known, ShopNex POSTs a signed RatesRequest to `ratesUrl`. The app answers
//      200 { rates: [...] } within a few seconds; a slow, failing or invalid answer just means no rates from it.
//   3. The buyer picks one. When the order is placed ShopNex asks again and uses the app's price for that
//      `code`, so a price from the browser is never trusted.
//
// Pickup points (Mondial Relay, Chronopost Pickup, Colissimo relais, UPS Access Point…): a rate the app answers with
// `pickupPoint: { required: true }` needs the buyer to choose where to collect the parcel. The app registers a
// `pickupPointsUrl` too; once the buyer picks that rate, ShopNex POSTs a signed PickupPointsRequest there and shows
// the points the app answers with. The chosen point is stored on the order's shipping line (`pickupPoint`), sent
// back in the RatesRequest made when the order is placed, and in the order webhooks.
//
// Requests are signed exactly like payments requests (Standard Webhooks, the instance's Ed25519 key), so an app
// verifies them the same way: see ./payments. WebCrypto only.
import { sign, verify, type KeyResolver, type Signer } from './keys'

export type RatesRequest = {
  kind: 'rates'
  /** Unique per request */
  id: string
  /** The ShopNex instance's public origin: its keys sign this request */
  instance: string
  shopId: string
  /** The shop's currency: prices in the request and the answer are in it, in cents */
  currency: string
  /** Where the order ships to. Fields the buyer hasn't filled in yet are null. */
  destination: {
    countryCode: string
    province: string | null
    city: string | null
    zip: string | null
    address1: string | null
    address2: string | null
  }
  items: {
    sku: string | null
    /**
     * Client id of the app that fulfills this product (a dropshipping app such as app_cj_dropshipping), or null when
     * the shop ships it itself. A carrier app quotes the items it ships and leaves the rest to others.
     */
    fulfilledBy: string | null
    title: string
    quantity: number
    /** Price of one unit, after nothing but the shop's own price */
    priceCents: number
  }[]
  subtotalCents: number
  /** The cart's order custom fields as the storefront set them (see Storefront API cart custom fields) */
  customFields?: Record<string, string | number | boolean>
  /** Only in the request made when the order is placed: the pickup point the buyer chose, if any */
  pickupPoint?: PickupPoint | null
}

/** Where a buyer can collect a parcel, as a carrier app describes it */
export type PickupPoint = {
  /** The carrier's id for the point, e.g. Mondial Relay's "012345": what the app needs to ship there */
  id: string
  name: string
  address1: string
  address2?: string | null
  zip: string | null
  city: string
  countryCode: string
  latitude?: number | null
  longitude?: number | null
  /** From where the buyer searched */
  distanceMeters?: number | null
  /** Free text shown to the buyer, e.g. "Mon-Sat 9:00-19:00" */
  openingHours?: string | null
}

/** What ShopNex asks an app's pickupPointsUrl: points for one of its rates, near a place */
export type PickupPointsRequest = {
  kind: 'pickup-points'
  id: string
  instance: string
  shopId: string
  /** The `code` of the app's rate the buyer chose */
  rateCode: string
  /** Where to look: the shipping address typed so far, or a postal code / city the buyer searched for */
  near: {
    countryCode: string
    zip: string | null
    city: string | null
    address1: string | null
  }
}

/** What the app answers to a PickupPointsRequest, nearest first (ShopNex shows at most 50) */
export type PickupPointsResponse = { points: PickupPoint[] }

export type Rate = {
  /** Stable within the app, e.g. "usps-plus": the buyer's choice is matched on it when the order is placed */
  code: string
  /** Shown at checkout, e.g. "USPS+ (2-5 days)" */
  name: string
  priceCents: number
  /** Shown under the name */
  description?: string
  /** The buyer must choose a pickup point for this rate (the app needs a `pickupPointsUrl`) */
  pickupPoint?: { required: boolean }
}

/** What the app answers to a RatesRequest */
export type RatesResponse = { rates: Rate[] }

const KEY_ID_HEADER = 'shopnex-key-id'

/** Instance side: headers for one request with this exact body */
export async function signRatesRequest(signer: Signer, id: string, body: string, now = new Date()) {
  const timestamp = String(Math.floor(now.getTime() / 1000))
  return {
    'content-type': 'application/json',
    'user-agent': 'Shopnex-Shipping/1.0',
    'webhook-id': id,
    'webhook-timestamp': timestamp,
    'webhook-signature': 'v1a,' + (await sign(signer.key, `${id}.${timestamp}.${body}`)),
    [KEY_ID_HEADER]: signer.kid,
  }
}

/** Instance side: a PickupPointsRequest is signed exactly like a RatesRequest */
export const signPickupPointsRequest = signRatesRequest

type VerifyOptions = { keys: KeyResolver; toleranceSeconds?: number }

/**
 * App side: checks the signature (with the keys of the instance the body names) and that it's under 5 minutes
 * old, and returns the parsed request, or null. Pass the raw body text, not re-serialized JSON.
 */
export async function verifyRatesRequest(headers: Headers, body: string, options: VerifyOptions) {
  return verifySigned<RatesRequest>('rates', headers, body, options)
}

/** App side: the same checks for a request to the pickupPointsUrl */
export async function verifyPickupPointsRequest(headers: Headers, body: string, options: VerifyOptions) {
  return verifySigned<PickupPointsRequest>('pickup-points', headers, body, options)
}

async function verifySigned<T extends { kind: string; instance: string }>(
  kind: T['kind'],
  headers: Headers,
  body: string,
  { keys, toleranceSeconds = 300 }: VerifyOptions,
): Promise<T | null> {
  const id = headers.get('webhook-id')
  const timestamp = headers.get('webhook-timestamp')
  const signatures = headers.get('webhook-signature')
  if (!id || !timestamp || !signatures) return null
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > toleranceSeconds) return null
  let request: T
  try {
    request = JSON.parse(body) as T
  } catch {
    return null
  }
  if (request?.kind !== kind || typeof request.instance !== 'string') return null
  const key = await keys(request.instance, headers.get(KEY_ID_HEADER) ?? undefined)
  if (!key) return null
  const message = `${id}.${timestamp}.${body}`
  for (const s of signatures.split(' ')) {
    if (s.startsWith('v1a,') && (await verify(key, message, s.slice(4)))) return request
  }
  return null
}
