// Abandoned checkouts as data: the `checkout.abandoned` webhook and the admin API list. A checkout is a cart whose buyer left an
// email. Once it has been idle for the shop's abandoned cart delay (the one of the reminder emails, an hour unless changed) with
// something in it, it is announced once: `carts.abandoned_at` is set in the same transaction as the webhook, so a second pass,
// a second app instance or a retry can't announce it twice. The email is on the cart only when the checkout kept it (shops with
// abandoned cart emails on), so those are the checkouts announced.
// A checkout that became an order meanwhile is no longer `active` and is never picked; one that is completed after being announced
// is `recovered`.
import { and, desc, eq, gt, gte, isNotNull, lte, sql } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { shops } from '@shopnex/core/schema'
import { cartLines as cartLinesTable, carts as cartsTable, type Cart } from '@shopnex/cart/schema'
import { emit } from '@shopnex/webhooks'
import { linesOf } from './abandoned-carts'
import { DEFAULT_DELAY_MINUTES } from './abandoned-settings'
import { abandonedCartSettings as settings } from './email.schema'
import { log } from './log'
import { appUrl } from './notifications'

const BATCH = 20
// As for the emails: turning this on must not announce every old checkout at once
const GRACE_MS = 24 * 3600_000

async function view(conn: Conn, cart: Cart) {
  const [shop] = await conn.select({ currency: shops.currency }).from(shops).where(eq(shops.id, cart.shopId))
  const lines = await linesOf(conn, cart.id)
  return {
    id: cart.id,
    email: cart.email,
    customerId: cart.customerId,
    currency: shop?.currency ?? 'USD',
    items: lines.map((l) => ({
      title: l.title,
      variantTitle: l.variantTitle,
      quantity: l.quantity,
      unitPriceCents: l.unitPriceCents,
      imageUrl: l.imageUrl,
    })),
    subtotalCents: lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0),
    recoveryUrl: `${appUrl()}/checkout/${cart.token}`,
    recovered: cart.status === 'completed',
    orderId: cart.orderId,
    createdAt: cart.createdAt,
    updatedAt: cart.updatedAt,
    abandonedAt: cart.abandonedAt,
  }
}

async function dueCarts(conn: Conn) {
  const carts = cartsTable
  const delay = sql`coalesce(${settings.delayMinutes}, ${DEFAULT_DELAY_MINUTES}) * interval '1 minute'`
  return conn
    .select({ id: carts.id })
    .from(carts)
    .leftJoin(settings, eq(settings.shopId, carts.shopId))
    .where(
      and(
        eq(carts.status, 'active'),
        sql`${carts.abandonedAt} is null`,
        sql`${carts.email} is not null`,
        gt(carts.expiresAt, sql`now()`),
        lte(carts.updatedAt, sql`now() - ${delay}`),
        gte(carts.updatedAt, sql`now() - (${delay} + ${GRACE_MS} * interval '1 millisecond')`),
        sql`exists (select 1 from ${cartLinesTable} where ${cartLinesTable.cartId} = ${carts.id})`,
      ),
    )
    .orderBy(carts.updatedAt)
    .limit(BATCH)
}

async function announceOne(cartId: string, conn: Conn) {
  await conn.transaction(async (tx) => {
    // Another instance may be on the same cart: whoever locks it first announces it
    const [cart] = await tx
      .select()
      .from(cartsTable)
      .where(and(eq(cartsTable.id, cartId), eq(cartsTable.status, 'active'), sql`${cartsTable.abandonedAt} is null`))
      .for('update', { skipLocked: true })
    if (!cart) return
    await tx
      .update(cartsTable)
      .set({ abandonedAt: sql`now()` })
      .where(eq(cartsTable.id, cart.id))
    await emit(tx, cart.shopId, 'checkout.abandoned', async () => view(tx, { ...cart, abandonedAt: new Date() }))
  })
}

/** One pass: announces the checkouts that are due. Returns how many it looked at. */
export async function announceDue(conn: Conn) {
  const due = await dueCarts(conn)
  for (const { id } of due) {
    try {
      await announceOne(id, conn)
    } catch (error) {
      log.error({ err: error, cartId: id }, 'abandoned checkout failed')
    }
  }
  return due.length
}

/** Abandoned checkouts, newest first. `recovered` tells the ones that became an order after being announced from the ones still open */
export async function list(
  shopId: string,
  { recovered, limit, offset }: { recovered?: boolean; limit: number; offset: number },
  conn: Conn,
) {
  const where = and(
    eq(cartsTable.shopId, shopId),
    isNotNull(cartsTable.abandonedAt),
    recovered === undefined ? undefined : eq(cartsTable.status, recovered ? 'completed' : 'active'),
  )
  const [rows, [count]] = await Promise.all([
    conn.select().from(cartsTable).where(where).orderBy(desc(cartsTable.abandonedAt)).limit(limit).offset(offset),
    conn
      .select({ total: sql<number>`count(*)::int` })
      .from(cartsTable)
      .where(where),
  ])
  return { items: await Promise.all(rows.map((cart) => view(conn, cart))), total: count?.total ?? 0 }
}

export async function get(shopId: string, id: string, conn: Conn) {
  const [cart] = await conn
    .select()
    .from(cartsTable)
    .where(and(eq(cartsTable.shopId, shopId), eq(cartsTable.id, id), isNotNull(cartsTable.abandonedAt)))
  return cart ? view(conn, cart) : null
}
