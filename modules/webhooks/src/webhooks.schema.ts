// The tables of this module. `pnpm db:generate` finds them through modules/*/src/*.schema.ts; the migrations stay one
// history in modules/db/migrations.
// Outbound webhooks (Settings → Webhooks). Domain services write deliveries in the same transaction as
// the change (outbox), and a worker sends them, signed per the Standard Webhooks spec, with retries.
import { boolean, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { apiTokens, shops } from '@shopnex/core/schema'

// Topics a shop can subscribe to (`resource.event`, as in the payload's `type`)
export const WEBHOOK_TOPICS = [
  'order.created',
  'order.paid',
  'order.fulfilled',
  'order.cancelled',
  'order.refunded',
  'order.updated',
  'checkout.abandoned',
  'product.created',
  'product.updated',
  'product.deleted',
  'inventory.updated',
  'customer.created',
  'customer.updated',
  'customer.erased',
] as const
export type WebhookTopic = (typeof WEBHOOK_TOPICS)[number]
// Sent by "Send test" in the admin; not subscribable
export const WEBHOOK_TEST_TOPIC = 'webhook.test'

// When each topic fires. The docs are generated from this, and a new topic without a description fails typecheck.
export const WEBHOOK_TOPIC_DESCRIPTIONS: Record<WebhookTopic, string> = {
  'order.created': 'An order was placed (checkout or the admin)',
  'order.paid': 'An order was paid in full',
  'order.fulfilled': 'An order was fulfilled',
  'order.cancelled': 'An order was cancelled',
  'order.refunded':
    'A refund went through, in full or in part (after the payments app confirmed it, when the order was paid through one). Cancelling an order sends order.cancelled instead. `refund` says how much',
  'order.updated': "An order's custom fields changed",
  'checkout.abandoned':
    'A buyer left an email at checkout (the checkout keeps it when the shop sends abandoned cart emails) and nothing was ordered within the abandoned cart delay (one hour unless changed in Settings → Notifications). Sent once per checkout. `recoveryUrl` brings the buyer back',
  'product.created': 'A product was created',
  'product.updated': 'A product changed (stock changes from checkout do not count, see inventory.updated)',
  'product.deleted': 'A product was deleted. Remove your copy: the payload names it (id, slug and title)',
  'inventory.updated':
    "A tracked variant's stock changed (checkout, cancel with restock, or a stock edit in the admin or API)",
  'customer.created': 'A customer was created',
  'customer.updated': 'A customer changed',
  'customer.erased':
    "A customer's personal data was erased at the shop's request. Delete your own copy: the payload names the customer (id and email) so you can find it, and is itself kept for 30 days",
}

// timestamptz: the worker compares these with JS dates, which must not depend on the DB's time zone
export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    // e.g. "Zapier: new orders"
    description: text('description'),
    topics: text('topics').array().$type<WebhookTopic[]>().notNull(),
    // whsec_<base64>: the receiver verifies signatures with it
    secret: text('secret').notNull(),
    active: boolean('active').notNull().default(true),
    // Set when an app subscribed through the API: it only sees its own endpoints, which go when it's revoked.
    // Null = added by staff in the admin.
    apiTokenId: uuid('api_token_id').references(() => apiTokens.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('webhook_endpoints_shop_idx').on(t.shopId)],
)

export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'succeeded', 'failed'] as const
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number]

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    // Sent as `webhook-id`; the same on every retry, so receivers can deduplicate
    id: uuid('id').primaryKey().defaultRandom(),
    shopId: text('shop_id')
      .notNull()
      .references(() => shops.id, { onDelete: 'cascade' }),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    topic: text('topic').notNull(),
    // Exact JSON bytes that are signed and sent (a snapshot taken when the event happened)
    body: text('body').notNull(),
    status: text('status').$type<WebhookDeliveryStatus>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    // When the worker picks it up next (also pushed forward while an attempt is in flight)
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    responseStatus: integer('response_status'),
    // Start of the response body, or the network error
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('webhook_deliveries_due_idx').on(t.status, t.nextAttemptAt),
    index('webhook_deliveries_endpoint_idx').on(t.endpointId, t.createdAt),
  ],
)

export type WebhookEndpoint = typeof webhookEndpoints.$inferSelect
export type WebhookDelivery = typeof webhookDeliveries.$inferSelect
