// PayPal for ShopNex: a bundled payments app on @shopnex/app. Runs next to ShopNex (its own process) and keeps its
// data in ShopNex (shop.data): the merchant's PayPal secret is stored there, encrypted with this app's key.
//
//   GET  /                      Embedded settings page (session token)
//   POST /api/settings          Save the PayPal keys, set up the webhook, register "PayPal"
//   POST /payments/session      ShopNex: start paying a session → PayPal's approval page
//   GET  /paypal/return         The buyer back from PayPal: capture the payment, then on to the shop
//   POST /payments/refund       ShopNex: refund a session's payment
//   POST /paypal/webhook        PayPal: capture completed / denied, refunds → resolve / reject
import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { createShopnexApp, type ShopContext } from '@shopnex/app'
import { createClient, type Mode, type PayPalClient } from './client'
import { SettingsPage } from './settings'
import { paymentRoutes } from './payments'
import { WEBHOOK_EVENTS, webhookRoutes } from './webhook'
import { log } from './log'

// Public origin ShopNex, the admin (iframe) and PayPal reach this app at
const APP_URL = (process.env.PAYPAL_APP_URL || 'http://localhost:5300').replace(/\/$/, '')
// Listens on the URL's port unless the platform sets PORT (behind a proxy the public URL has none)
const PORT = Number(process.env.PORT || new URL(APP_URL).port || 5300)
const APP_KEY = process.env.PAYPAL_APP_KEY ?? ''

// Its identity is PAYPAL_APP_KEY (env only); ShopNex stores the shops' settings and sealed secrets (shop.data)
const shopnex = createShopnexApp({
  icon: readFileSync(new URL('./icon.svg', import.meta.url), 'utf8'),
  clientId: 'app_paypal',
  appUrl: APP_URL,
  appKey: APP_KEY,
  // Installed from the discovery page or Settings → Payments: list "PayPal" (Setup needed) right away
  onInstalled: async (shop) => void (await configure(shop, (await view(shop)).ready)),
})

// --- the shop's PayPal connection (app data) ---

type Connection = {
  clientId: string
  mode: Mode
  /** The webhook PayPal sends events to. Created by the app when its URL is public (https), else pasted in */
  webhookId: string | null
  managedWebhook: boolean
}

const settings = (shop: ShopContext) => ({
  connection: () => shop.data.get<Connection>('paypal'),
  secret: () => shop.data.getSecret('paypal_secret'),
})

// PayPal only delivers events to public https URLs
const publicUrl = APP_URL.startsWith('https://')
const webhookUrl = (shop: ShopContext) =>
  `${APP_URL}/paypal/webhook?${new URLSearchParams({ instance: shop.instance, shop: shop.shopId })}`

async function clientFor(shop: ShopContext): Promise<PayPalClient> {
  const s = settings(shop)
  const [connection, secret] = await Promise.all([s.connection(), s.secret()])
  if (!connection || !secret) throw new Error('PayPal is not connected for this shop')
  return createClient({ clientId: connection.clientId, secret, mode: connection.mode })
}

async function view(shop: ShopContext) {
  const connection = await settings(shop).connection()
  return {
    connection,
    // On a public https URL the webhook is part of being ready. Without one (local development) the buyer's return
    // still captures the payment, so the method is offered; only a buyer who never comes back is left to a webhook.
    ready: Boolean(connection && (connection.webhookId || !publicUrl)),
    canCreateWebhook: publicUrl,
    webhookUrl: webhookUrl(shop),
  }
}

/** Registers (or updates) this shop's "PayPal" method; ready once PayPal can tell us about payments */
const configure = (shop: ShopContext, ready: boolean) =>
  shop.payments.configure({
    name: 'PayPal',
    gateway: 'paypal',
    paymentSessionUrl: `${APP_URL}/payments/session`,
    refundSessionUrl: `${APP_URL}/payments/refund`,
    ready,
  })

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The webhook for this app's URL: reuse one the merchant already has there (PayPal allows one per URL), else create */
async function ensureWebhook(client: PayPalClient, url: string) {
  const existing = (await client.listWebhooks()).find((w) => w.url === url)
  if (existing) {
    const has = new Set(existing.event_types.map((e) => e.name))
    if (!WEBHOOK_EVENTS.every((e) => has.has(e) || has.has('*'))) {
      await client.updateWebhookEvents(existing.id, [...new Set([...has, ...WEBHOOK_EVENTS])])
    }
    return existing.id
  }
  return (await client.createWebhook(url, WEBHOOK_EVENTS)).id
}

const app = new Hono()
app.route('/', shopnex.routes)

// --- settings (embedded page) ---

app.get('/', async (c) => {
  const shop = await shopnex.authenticate(c)
  return c.html(<SettingsPage {...await view(shop)} />)
})

// Checks the keys against PayPal, then makes sure PayPal can tell us about payments: a webhook we create (public
// https URL) or the id of the one the merchant made.
app.post('/api/settings', async (c) => {
  const shop = await shopnex.authenticate(c)
  const s = settings(shop)
  const body = (await c.req.json().catch(() => ({}))) as {
    clientId?: string
    secret?: string
    mode?: string
    webhookId?: string
  }
  const clientId = body.clientId?.trim()
  const secret = body.secret?.trim()
  const webhookId = body.webhookId?.trim()
  let connection = await s.connection()

  if (clientId || secret) {
    if (!clientId || !secret) return c.json({ error: 'Enter both the Client ID and the secret' }, 400)
    const mode: Mode = body.mode === 'live' ? 'live' : 'sandbox'
    try {
      await createClient({ clientId, secret, mode }).check()
    } catch (error) {
      return c.json({ error: `PayPal rejected these keys: ${message(error)}` }, 400)
    }
    // Other keys, or the other mode, mean another PayPal account and so another webhook
    const previousSecret = await s.secret()
    if (connection && (previousSecret !== secret || connection.clientId !== clientId || connection.mode !== mode)) {
      if (connection.managedWebhook && connection.webhookId && previousSecret) {
        // Left in place: it may be shared with another shop on the same PayPal account. Only forgotten here.
        log.info(
          'left webhook %s at PayPal while changing keys for %s %s',
          connection.webhookId,
          shop.instance,
          shop.shopId,
        )
      }
      connection = null
    }
    connection = {
      clientId,
      mode,
      webhookId: connection?.webhookId ?? null,
      managedWebhook: connection?.managedWebhook ?? false,
    }
    await shop.data.setSecret('paypal_secret', secret)
    await shop.data.set('paypal', connection)
  }
  if (!connection) return c.json({ error: 'Enter your PayPal Client ID and secret' }, 400)

  if (webhookId) {
    connection = { ...connection, webhookId, managedWebhook: false }
    await shop.data.set('paypal', connection)
  } else if (publicUrl) {
    try {
      const id = await ensureWebhook(await clientFor(shop), webhookUrl(shop))
      connection = { ...connection, webhookId: id, managedWebhook: true }
      await shop.data.set('paypal', connection)
    } catch (error) {
      return c.json({ error: `Couldn't set up the PayPal webhook: ${message(error)}` }, 400)
    }
  }

  const { ready } = await view(shop)
  try {
    await configure(shop, ready)
  } catch (error) {
    return c.json({ error: `Saved, but ShopNex didn't accept the payment method: ${message(error)}` }, 502)
  }
  return c.json({ ready, message: ready ? 'PayPal is ready to take payments' : 'Saved' })
})

// --- ShopNex → app and the buyer's return (see payments.ts) ---

app.route(
  '/',
  paymentRoutes({
    verify: shopnex.verifyPaymentsRequest,
    forShop: shopnex.forShop,
    clientFor,
    appUrl: APP_URL,
    appKey: APP_KEY,
  }),
)

// --- PayPal → app ---

app.route(
  '/',
  webhookRoutes({
    forShop: shopnex.forShop,
    connection: async (shop) => {
      const connection = await settings(shop).connection()
      if (!connection?.webhookId) return null
      return { webhookId: connection.webhookId, client: await clientFor(shop) }
    },
  }),
)

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse()
  log.error({ err: error }, 'unhandled error')
  return c.json({ error: message(error) }, 500)
})

serve({ fetch: app.fetch, port: PORT, hostname: process.env.HOST || undefined }, () =>
  log.info('PayPal app on %s (port %s)', APP_URL, PORT),
)
