// Cashfree for ShopNex: a bundled payments app on @shopnex/app. Runs next to ShopNex (its own process) and keeps its
// data in ShopNex (shop.data): the merchant's Cashfree keys are stored there, encrypted with this app's key.
//
//   GET  /                      Embedded settings page (session token)
//   POST /api/settings          Save the keys and environment, then register the method
//   POST /api/test              Ask Cashfree whether the saved keys work
//   GET  /pay/:token            Where the buyer pays (Cashfree's JS SDK opens their checkout)
//   POST /payments/session      ShopNex: start paying a session → this app's pay page
//   POST /payments/refund       ShopNex: refund a session's payment
//   POST /cashfree/webhook      Cashfree: payment and refund events → resolve / reject / attemptFailed
//
// Wiring only: the behaviour lives in the modules this file mounts.
import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { createShopnexApp, type ShopContext } from '@shopnex/app'
import { cashfreeClient } from './client'
import { log } from './log'
import { purposeKey, readPayToken, readShopToken, sealPayToken, sealShopToken, type PayPayload } from './tokens'
import { paymentRoutes } from './payments'
import { refund } from './refund'
import { ordersFor } from './state'
import { SettingsPage } from './settings-page'
import {
  credentialsFor,
  hint,
  isReady,
  readConnection,
  writeConnection,
  CLIENT_ID,
  CLIENT_SECRET,
  type Environment,
} from './settings'
import { PayPage } from './pay'
import { cashfreeWebhookRoutes } from './webhook'
import { settingsWarnings } from './warnings'

// Public origin ShopNex, the admin (iframe) and Cashfree reach this app at
const APP_URL = (process.env.CASHFREE_APP_URL || 'http://localhost:5200').replace(/\/$/, '')
// Listens on the URL's port unless the platform sets PORT (behind a proxy the public URL has none)
const PORT = Number(process.env.PORT || new URL(APP_URL).port || 5200)

// Its identity is CASHFREE_APP_KEY (env only); the shop's keys are sealed in shop.data. ShopNex reads the public key
// from /.well-known/shopnex-app.json (bundled app): see registerBundledApps in @shopnex/apps
const shopnex = createShopnexApp({
  icon: readFileSync(new URL('./icon.svg', import.meta.url), 'utf8'),
  clientId: 'app_cashfree',
  appUrl: APP_URL,
  appKey: process.env.CASHFREE_APP_KEY,
  // Installed from Settings → Payments: list "Cashfree" (Setup needed) right away
  onInstalled: async (shop) => void (await configure(shop, await isReady(shop))),
})

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

// Two purposes, two keys: the pay page's signing key is not the key that seals the shop's secrets, and neither is the
// webhook shop token's
const PAY_KEY = purposeKey(process.env.CASHFREE_APP_KEY ?? '', 'pay')
const WEBHOOK_KEY = purposeKey(process.env.CASHFREE_APP_KEY ?? '', 'webhook')

/** The shop's Cashfree client, with the keys it was saved under */
async function clientFor(shop: ShopContext) {
  const credentials = await credentialsFor(shop)
  if (!credentials) throw new Error('Cashfree is not connected for this shop')
  return { client: cashfreeClient(credentials), environment: credentials.environment }
}

/** The shop as a signed token Cashfree can carry in a URL, so a delivery names its shop without exposing its URL */
function notifyUrl(shop: ShopContext) {
  return `${APP_URL}/cashfree/webhook?t=${sealShopToken({ instance: shop.instance, shopId: shop.shopId }, WEBHOOK_KEY)}`
}

/** Registers (or updates) this shop's payment method; ready only once Cashfree accepted the keys */
const configure = (shop: ShopContext, ready: boolean) =>
  shop.payments.configure({
    name: 'Cashfree',
    gateway: 'cashfree',
    paymentSessionUrl: `${APP_URL}/payments/session`,
    refundSessionUrl: `${APP_URL}/payments/refund`,
    ready,
  })

async function view(shop: ShopContext) {
  const [connection, connected] = await Promise.all([readConnection(shop), isReady(shop)])
  return {
    connection,
    connected,
    ready: connection?.verified === true && connected,
    webhookUrl: notifyUrl(shop),
    // Said here rather than leaving the merchant to discover it from a failed checkout: Cashfree production refuses
    // an order whose return URL is not https, and that URL is the shop's own address.
    warnings: settingsWarnings({
      environment: connection?.environment ?? null,
      shopUrl: shop.instance,
      appUrl: APP_URL,
    }),
  }
}

const app = new Hono()
app.route('/', shopnex.routes)

// --- settings (embedded page) ---

app.get('/', async (c) => {
  const shop = await shopnex.authenticate(c)
  return c.html(<SettingsPage {...await view(shop)} />)
})

app.post('/api/settings', async (c) => {
  const shop = await shopnex.authenticate(c)
  const body = (await c.req.json().catch(() => ({}))) as {
    clientId?: string
    clientSecret?: string
    environment?: string
  }
  const environment: Environment = body.environment === 'production' ? 'production' : 'sandbox'
  const newClientId = body.clientId?.trim()
  const newClientSecret = body.clientSecret?.trim()

  const [connection, savedId, savedSecret] = await Promise.all([
    readConnection(shop),
    shop.data.getSecret(CLIENT_ID),
    shop.data.getSecret(CLIENT_SECRET),
  ])
  const clientId = newClientId || savedId
  const clientSecret = newClientSecret || savedSecret
  if (!clientId || !clientSecret) return c.json({ error: 'Enter your Cashfree client ID and secret key' }, 400)

  // A key pair that has never been checked, or was changed, must prove itself before payments go live
  const changed = Boolean(newClientId || newClientSecret) || connection?.environment !== environment
  let verified = connection?.verified === true && !changed
  let problem: string | null = null
  if (!verified) {
    const check = await cashfreeClient({ environment, clientId, clientSecret }).checkCredentials()
    if (check.ok) {
      verified = true
    } else {
      // Saved anyway, so the merchant can fix one field; but the method stays not ready
      problem =
        check.reason === 'rejected'
          ? 'Cashfree did not accept these keys. Check the client ID and secret for this environment.'
          : 'Cashfree could not be asked whether these keys work. They are saved; try Test connection in a moment.'
      verified = false
    }
  }

  await Promise.all([shop.data.setSecret(CLIENT_ID, clientId), shop.data.setSecret(CLIENT_SECRET, clientSecret)])
  await writeConnection(shop, { environment, clientIdHint: hint(clientId), verified })
  try {
    await configure(shop, verified)
  } catch (error) {
    return c.json({ error: `Saved, but ShopNex didn't accept the payment method: ${message(error)}` }, 502)
  }
  if (problem) return c.json({ error: problem, ready: false }, problem.includes('could not') ? 502 : 400)
  return c.json({ ready: verified, message: verified ? 'Cashfree is ready to take payments' : 'Saved' })
})

// "Test connection": asks Cashfree whether the saved keys work, without changing them
app.post('/api/test', async (c) => {
  const shop = await shopnex.authenticate(c)
  const credentials = await credentialsFor(shop)
  if (!credentials) return c.json({ error: 'Save your Cashfree keys first' }, 400)
  const check = await cashfreeClient(credentials).checkCredentials()
  if (!check.ok) {
    return c.json(
      {
        error:
          check.reason === 'rejected'
            ? 'Cashfree did not accept the saved keys.'
            : 'Cashfree could not be reached to check the keys.',
      },
      400,
    )
  }
  const connection = await readConnection(shop)
  if (connection && !connection.verified) {
    await writeConnection(shop, { ...connection, verified: true })
    await configure(shop, await isReady(shop))
  }
  return c.json({ ready: true, message: 'Cashfree accepted these keys' })
})

// --- ShopNex → app: payment / refund sessions (signed with the instance's key), see payments.ts ---

app.route(
  '/',
  paymentRoutes({
    appUrl: APP_URL,
    verify: shopnex.verifyPaymentsRequest,
    clientFor,
    notifyUrl,
    seal: (payload: PayPayload) => sealPayToken(payload, PAY_KEY),
    refund: (shop, request) =>
      refund(
        {
          clientFor: async (shop) => (await clientFor(shop)).client,
          // The webhook usually settles a running refund first; this is the backstop for the statuses it never sends
          schedule: (delayMs, run) =>
            void setTimeout(
              () => void run().catch((error) => log.error({ err: error }, 'refund re-check failed')),
              delayMs,
            ),
          orders: async (shop, shopnexOrderId, paymentSessionId) => {
            const remembered = await ordersFor(shop, shopnexOrderId)
            const ids = remembered.map((entry) => entry.orderId)
            // The order of the payment being refunded, in case the index has already evicted it
            if (paymentSessionId) {
              const { cashfreeOrderId } = await import('./identity')
              const derived = cashfreeOrderId(paymentSessionId)
              if (!ids.includes(derived)) ids.push(derived)
            }
            return ids
          },
        },
        shop,
        request,
      ),
  }),
)

// --- the buyer's pay page ---

app.get('/pay/:token', (c) => {
  const payload = readPayToken(c.req.param('token'), PAY_KEY)
  if (!payload) return c.text('This payment link is no longer valid. Go back to your order and try again.', 400)
  return c.html(<PayPage payload={payload} returnUrl={payload.returnUrl} />)
})

// --- Cashfree → app ---

app.route(
  '/',
  cashfreeWebhookRoutes({
    forShop: shopnex.forShop,
    secretFor: async (shop) => (await credentialsFor(shop))?.clientSecret ?? null,
    clientFor: async (shop) => (await clientFor(shop)).client,
    readToken: (token) => readShopToken(token, WEBHOOK_KEY),
  }),
)

app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse()
  log.error({ err: error }, 'unhandled error')
  return c.json({ error: message(error) }, 500)
})

serve({ fetch: app.fetch, port: PORT, hostname: process.env.HOST || undefined }, () =>
  log.info('Cashfree app on %s (port %s)', APP_URL, PORT),
)
