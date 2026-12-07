// The Storefront API, server side. Every page reads its data through `shopnex`; the browser talks to the
// same API for the cart (core/cart), with the settings from `browserConfig`.
import { AsyncLocalStorage } from 'node:async_hooks'
import { LANGUAGE_HEADER, ORPCError, createStorefrontClient, safe } from '@shopnex/storefront-sdk'

// process.env first: a production build must read these when it starts, not when it was built
// (import.meta.env is what `astro dev` fills from .env)
const env = (name: 'SHOPNEX_URL' | 'SHOPNEX_PUBLIC_URL' | 'SHOPNEX_PUBLISHABLE_KEY') =>
  process.env[name] ?? import.meta.env?.[name]

const baseUrl = env('SHOPNEX_URL') ?? 'http://localhost:3000'
const publishableKey = env('SHOPNEX_PUBLISHABLE_KEY') || undefined

// Multi-tenant ShopNex (TENANCY_MODE=multi) tells shops apart by the host a buyer used. The clients below are
// shared by every request, so the middleware (src/middleware.ts) records the host in `requestContext` and each
// API call passes it on as x-forwarded-host; the browser then calls the storefront's own origin.
const multiTenant = process.env.TENANCY_MODE === 'multi'

export const requestContext = new AsyncLocalStorage<{
  host: string
  origin: string
  country?: string
  language?: string
}>()

/**
 * The origin buyers see (their host and protocol, from the middleware). `url.origin` is the node server's own
 * address behind a proxy (http://localhost:4321), which must never reach a canonical URL, sitemap or robots.txt.
 */
export const publicOrigin = (url: URL) => requestContext.getStore()?.origin ?? url.origin

/** Multi-tenant: the admin's own host (APP_URL) has no shop, so it has no catalog to list in a sitemap */
export function isAdminHost() {
  const host = requestContext.getStore()?.host
  if (!multiTenant || !host || !process.env.APP_URL) return false
  try {
    return new URL(process.env.APP_URL).host.toLowerCase() === host
  } catch {
    return false
  }
}

// The visitor's language (their cookie, see core/localization) goes along too: ShopNex answers products, collections and
// pages in it where they are translated, so no page or theme has to ask for translations itself
const hostAwareFetch: typeof fetch = (input, init) => {
  const store = requestContext.getStore()
  const host = multiTenant ? store?.host : undefined
  const language = store?.language
  if (!host && !language) return fetch(input, init)
  const request = new Request(input, init)
  if (host) request.headers.set('x-forwarded-host', host)
  if (language) request.headers.set(LANGUAGE_HEADER, language)
  return fetch(request)
}

export const shopnex = createStorefrontClient({ baseUrl, publishableKey, fetch: hostAwareFetch })

/** A client acting for a signed-in customer (their token from the account cookie, see core/account) */
export const shopnexFor = (customerToken: string | undefined) =>
  createStorefrontClient({ baseUrl, publishableKey, customerToken, fetch: hostAwareFetch })

/** What the browser needs to call the Storefront API (both are public) */
export const browserConfig = {
  baseUrl: env('SHOPNEX_PUBLIC_URL') || baseUrl,
  publishableKey: publishableKey ?? null,
}

/**
 * Where this page's scripts call the Storefront API. Multi-tenant: the page's own origin (the proxy sends
 * /api/* to ShopNex, and the host tells it which shop). Otherwise the configured origin.
 */
export const browserBaseUrl = () => (multiTenant && requestContext.getStore()?.origin) || browserConfig.baseUrl

/** The result, or null when ShopNex answers NOT_FOUND (unknown handle). Other errors are thrown. */
export async function orNull<T>(request: Promise<T>): Promise<T | null> {
  const [error, data] = await safe(request)
  if (!error) return data
  if (error instanceof ORPCError && error.code === 'NOT_FOUND') return null
  throw error
}
