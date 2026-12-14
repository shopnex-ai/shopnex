// A point where other modules act on what happens in the shop, without webhooks knowing them (see defineHook in @shopnex/kit).
import type { Conn } from '@shopnex/db'
import { defineHook } from '@shopnex/kit'
import type { WebhookTopic } from './webhooks.schema'

/**
 * An event was emitted (`emit`), whether or not anyone subscribed a webhook to it. Runs inside the transaction that made the
 * change, so what a listener writes is only kept if the change is. `data` builds the payload once, as that transaction sees it,
 * and only when a listener asks: a shop with no webhooks and no listeners pays nothing for it. Automations listen.
 */
export const eventEmitted = defineHook<{ shopId: string; topic: WebhookTopic; data: () => Promise<unknown> }, Conn>(
  'webhooks.event-emitted',
)
