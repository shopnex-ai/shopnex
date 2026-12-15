// Sends the review requests that are due, each through its own shop's mailer. A request that can't go out (the shop
// has email off, its server is down, the app was uninstalled) stays due, so a later pass tries again.
import { log } from './log'
import type { Language } from './i18n'
import { EmailOffError, type Mailer } from './mailer'
import type { Store } from './store'

export const reviewLink = (appUrl: string, token: string) => `${appUrl}/r/${token}`

type ShopRef = { instance: string; shopId: string }
/** The mailer for a shop, with the shop's name and language for the email; null when the shop can't be reached */
export type MailerFor = (
  shop: ShopRef,
) => Promise<{ mailer: Mailer; shopName: string | null; language?: Language } | null>

/** How long a shop with email off is left alone before the next try */
export const EMAIL_OFF_HOLD_MS = 15 * 60_000

export async function sendDue(
  store: Store,
  // holdUntil remembers, per shop, when to look again; pass the same Map on every pass
  options: { appUrl: string; mailerFor: MailerFor; now?: number; holdUntil?: Map<string, number> },
) {
  const now = options.now ?? Date.now()
  const mailers = new Map<string, Awaited<ReturnType<MailerFor>>>()
  // Shops that have email off: one answer is enough for this pass, the rest of their requests wait
  const off = new Set<string>()
  let sent = 0
  for (const request of await store.due(now)) {
    const key = `${request.instance}|${request.shopId}`
    if (off.has(key) || (options.holdUntil?.get(key) ?? 0) > now) continue
    if (!mailers.has(key)) {
      mailers.set(
        key,
        await options.mailerFor(request).catch((error) => {
          log.error({ err: error, instance: request.instance }, 'cannot reach the shop to send review requests')
          return null
        }),
      )
    }
    const target = mailers.get(key)
    if (!target) continue
    try {
      await target.mailer({
        to: request.email,
        productTitle: request.productTitle,
        shopName: target.shopName,
        language: target.language,
        link: reviewLink(options.appUrl, request.token),
      })
      await store.markSent(request.token, now)
      sent++
    } catch (error) {
      if (error instanceof EmailOffError) {
        off.add(key)
        options.holdUntil?.set(key, now + EMAIL_OFF_HOLD_MS)
      } else log.error({ err: error, shopId: request.shopId }, 'could not send a review request')
    }
  }
  return sent
}
