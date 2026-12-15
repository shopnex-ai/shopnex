// Reviews for ShopNex: a bundled app on @shopnex/app. Runs next to ShopNex (its own process). Reviews and review
// requests live in a Postgres schema of its own (app_reviews, APP_DATABASE_URL: no volume, backed up with the shop);
// each shop's settings (days to wait, whether its email is off) live in that shop's own ShopNex storage. Email goes
// through the shop's own email settings.
//
//   GET  /                      Embedded page: overview, reviews, requests, widget, settings (session token)
//   POST /api/settings          Days to wait before asking for a review
//   POST /api/publishing        Publish new reviews automatically: off, 4-5 stars, or all
//   POST /api/email             The wording of the request email
//   POST /api/publish-pending   Publish every review that is waiting
//   POST /api/requests/:token/send-now   Ask for a review now instead of on its day
//   POST /api/reviews/:id/reply, DELETE /api/reviews/:id   Reply to or delete a review
//   POST /shopnex/webhook       ShopNex: order.fulfilled → review requests
//   GET  /public/reviews        Published reviews of a product (the widget; rate limited)
//   GET  /widget.js             The storefront widget
//   GET|POST /r/:token          The page a buyer opens from the request email (rate limited)
import { readFileSync } from 'node:fs'
import { serve } from '@hono/node-server'
import { createShopnexApp } from '@shopnex/app'
import { openAppDatabase } from '@shopnex/app/store'
import { buildApp } from './app'
import { log } from './log'
import { pickLanguage } from './i18n'
import { emailMailer } from './mailer'
import { migrationsFolder } from './migrations'
import { SCHEMA } from './schema'
import { sendDue } from './send'
import { openStore } from './store'
import { ensureWebhook } from './webhook'

// Public origin ShopNex, the admin (iframe), the storefront and buyers reach this app at
const APP_URL = (process.env.REVIEWS_APP_URL || 'http://localhost:5100').replace(/\/$/, '')
// Listens on the URL's port unless the platform sets PORT (behind a proxy the public URL has none)
const PORT = Number(process.env.PORT || new URL(APP_URL).port || 5100)

// APP_DATABASE_URL, else DATABASE_URL when that is Postgres; pglite:<folder> is the embedded database for trying things out
const database = await openAppDatabase({ schema: SCHEMA })
await database.migrate(migrationsFolder())
const store = openStore(database.db)

// Its identity is REVIEWS_APP_KEY (env only). ShopNex reads the public key from /.well-known/shopnex-app.json
// (bundled app): see registerBundledApps in @shopnex/apps
const shopnex = createShopnexApp({
  icon: readFileSync(new URL('./icon.svg', import.meta.url), 'utf8'),
  clientId: 'app_reviews',
  appUrl: APP_URL,
  appKey: process.env.REVIEWS_APP_KEY,
  onInstalled: async (shop) => void (await ensureWebhook(shop, APP_URL)),
})

const app = buildApp({
  shopnex,
  store,
  appUrl: APP_URL,
  icon: readFileSync(new URL('./icon.svg', import.meta.url), 'utf8'),
  widget: readFileSync(new URL('./widget.js', import.meta.url), 'utf8'),
})

// Review requests whose time has come go out every minute, through each shop's own email settings
const mailerFor = async (key: { instance: string; shopId: string }) => {
  const shop = await shopnex.forShop(key.instance, key.shopId)
  const mailer = emailMailer(shop)
  const info = await shop.admin.api.get('/shop').catch(() => null)
  return { mailer, shopName: info?.name ?? null, language: pickLanguage(info?.language) }
}
// A shop with email off is left alone for a while, so the pass does not ask it every minute
const holdUntil = new Map<string, number>()
setInterval(() => void sendDue(store, { appUrl: APP_URL, mailerFor, holdUntil }), 60_000).unref()

serve({ fetch: app.fetch, port: PORT }, () => log.info('Reviews app on %s (port %d)', APP_URL, PORT))
