// The only state this app keeps, in two bounded keys per shop.
//
// The platform caps app data at 100 keys per shop and keeps it across uninstall and reinstall, so a key per order
// would stop working after about fifty orders and stay broken for the rest of the shop's life. Both maps are
// therefore capped, evicted oldest-first, and every write swallows its own failure: losing an index entry costs
// the ability to terminate one old order or to find one fan-out refund, never money.
import type { ShopContext } from '@shopnex/app'
import { log } from './log'

/** What the app remembers about one Cashfree order it created for a ShopNex order */
export type OrderEntry = {
  orderId: string
  sessionId: string
  /** ISO string, never a number: shop.data stores JSON and a float timestamp would compare wrongly */
  createdAt: string
}

/** Kept per shop; the oldest are dropped first */
const MAX_ORDERS = 40
const MAX_REFUNDS = 40

type OrderIndex = Record<string, OrderEntry[]>
type RefundIndex = Record<string, string>

const ORDERS_KEY = 'orders'
const REFUNDS_KEY = 'refunds'

/** Read one key, treating anything unreadable as absent: a stale value must not break a payment */
async function read<T>(shop: ShopContext, key: string, fallback: T): Promise<T> {
  try {
    const value = await shop.data.get<T>(key)
    return value ?? fallback
  } catch (error) {
    log.warn({ err: error, key }, 'could not read app data')
    return fallback
  }
}
async function write(shop: ShopContext, key: string, value: unknown): Promise<boolean> {
  try {
    await shop.data.set(key, value)
    return true
  } catch (error) {
    // A full shop (100 keys), a rotated app key, a ShopNex hiccup: the payment must still go through
    log.warn({ err: error, key }, 'could not write app data')
    return false
  }
}

/** Drop everything but the newest `max` entries of a map keyed by an ISO date */
function newest<T>(entries: [string, T][], max: number): [string, T][] {
  return entries.slice(-max)
}

/** Remember the Cashfree order of a session, so a replacement can be terminated and a refund can find it */
export async function rememberOrder(shop: ShopContext, shopnexOrderId: string, entry: OrderEntry): Promise<void> {
  const index = await read<OrderIndex>(shop, ORDERS_KEY, {})
  const list = index[shopnexOrderId] ?? []
  // A retried session must not add itself twice
  const without = list.filter((existing) => existing.orderId !== entry.orderId)
  index[shopnexOrderId] = [...without, entry].slice(-10)
  // Oldest ShopNex orders drop out first; insertion order is creation order because writes are sequential
  const bounded = Object.fromEntries(newest(Object.entries(index), MAX_ORDERS))
  await write(shop, ORDERS_KEY, bounded)
}

/** The Cashfree orders a ShopNex order used, oldest first */
export async function ordersFor(shop: ShopContext, shopnexOrderId: string): Promise<OrderEntry[]> {
  const index = await read<OrderIndex>(shop, ORDERS_KEY, {})
  const list = index[shopnexOrderId]
  // A value written by an older version, or one half-migrated, reads as empty rather than as something to act on
  if (!Array.isArray(list)) return []
  return list.filter(isOrderEntry)
}

/** Whether a value read back really is one of ours */
function isOrderEntry(value: unknown): value is OrderEntry {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Partial<OrderEntry>
  return typeof entry.orderId === 'string' && typeof entry.sessionId === 'string' && typeof entry.createdAt === 'string'
}

/** Remember which ShopNex refund a fan-out refund id belongs to; only the first slot needs no entry */
export async function rememberRefundSession(shop: ShopContext, refundId: string, sessionId: string): Promise<void> {
  const index = await read<RefundIndex>(shop, REFUNDS_KEY, {})
  index[refundId] = sessionId
  await write(shop, REFUNDS_KEY, Object.fromEntries(newest(Object.entries(index), MAX_REFUNDS)))
}

export async function refundSessionFor(shop: ShopContext, refundId: string): Promise<string | null> {
  const index = await read<RefundIndex>(shop, REFUNDS_KEY, {})
  const sessionId = index[refundId]
  return typeof sessionId === 'string' ? sessionId : null
}

/** Used by the tests to show the caps; not part of the app's flow */
export const LIMITS = { orders: MAX_ORDERS, refunds: MAX_REFUNDS } as const
