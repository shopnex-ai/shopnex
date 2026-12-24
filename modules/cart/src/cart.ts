// Business logic only — no HTTP / oRPC / Hono imports in this module.
// Carts are scoped by shopId; the token alone is never enough to touch another shop's cart.
import { randomBytes } from 'node:crypto'
import { and, asc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { variantService } from '@shopnex/catalog'
import { all, type Conn } from '@shopnex/db'
import { customFieldService, type CustomFieldUpdates, type CustomFieldValues } from '@shopnex/custom-fields'
import { calculate, discountService, type PricingDiscount } from '@shopnex/pricing'
import { CartError } from './cart.errors'
import { shops } from '@shopnex/core/schema'
import { productImages } from '@shopnex/catalog/schema'
import { type Cart, cartLines, carts, type CartStatus } from './cart.schema'
import { products, productVariants } from '@shopnex/catalog/schema'

const CART_TTL_MS = 30 * 24 * 60 * 60 * 1000
const MAX_LINE_QUANTITY = 999

export type LineInput = { variantId: string; quantity: number }
export type LineUpdate = { lineId: string; quantity: number }

export type CartLineView = {
  lineId: string
  variantId: string
  variantTitle: string
  /** true for a product's hidden default variant */
  isDefaultVariant: boolean
  sku: string | null
  /** Client id of the app that fulfills this product (dropshipping), or null: the shop ships it */
  fulfilledBy: string | null
  /** A gift card product: it can't be paid for with a gift card */
  isGiftCard: boolean
  selectedOptions: { name: string; value: string }[]
  productId: string
  productSlug: string
  title: string
  /** Variant image, else the product's first image */
  imageUrl: string | null
  /** Live price from the variant — not locked until checkout */
  unitPriceCents: number
  compareAtPriceCents: number | null
  quantity: number
  lineTotalCents: number
  /** This line's share of the cart's discount code (estimate; final at checkout) */
  discountCents: number
  /** false when tracked stock is below the quantity, or the product is no longer active */
  available: boolean
}

export type CartView = {
  token: string
  status: CartStatus
  currency: string
  lines: CartLineView[]
  subtotalCents: number
  /** Code the buyer entered. applicable: usable now and the subtotal reaches its minimum ("once per
   *  customer" is only known at checkout, from the email). */
  discountCode: { code: string; applicable: boolean } | null
  /** The code's rule when applicable (checkout recomputes totals with it, e.g. free shipping) */
  discount: PricingDiscount | null
  /** Line discounts (free shipping isn't known until a shipping rate is chosen) */
  discountCents: number
  /** Subtotal minus line discounts; before shipping and tax */
  totalCents: number
  totalQuantity: number
  /** Values the theme has set for the shop's order custom fields (only those shown on the storefront) */
  customFields: CustomFieldValues
  orderId: string | null
  createdAt: Date
  updatedAt: Date
}

const newToken = () => `cart_${randomBytes(24).toString('base64url')}`
const expiry = () => new Date(Date.now() + CART_TTL_MS)

// shopId null = resolve by token alone (hosted checkout page, which learns the shop from the cart)
export async function findByToken(shopId: string | null, token: string, conn: Conn): Promise<Cart | null> {
  const [cart] = await conn
    .select()
    .from(carts)
    .where(and(eq(carts.token, token), shopId ? eq(carts.shopId, shopId) : undefined, gt(carts.expiresAt, new Date())))
  return cart ?? null
}

async function requireActive(shopId: string, token: string, conn: Conn) {
  const cart = await findByToken(shopId, token, conn)
  if (!cart) throw new CartError('CART_NOT_FOUND', 'Cart not found or expired')
  if (cart.status !== 'active') throw new CartError('CART_COMPLETED', 'Cart is already checked out')
  return cart
}

export async function view(cart: Cart, conn: Conn): Promise<CartView> {
  // Re-read so updatedAt reflects changes made earlier in this transaction
  const [fresh] = await conn.select().from(carts).where(eq(carts.id, cart.id))
  const [shop] = await conn.select({ currency: shops.currency }).from(shops).where(eq(shops.id, cart.shopId))
  const rows = await conn
    .select({ line: cartLines, variant: productVariants, product: products })
    .from(cartLines)
    .innerJoin(productVariants, eq(productVariants.id, cartLines.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(cartLines.cartId, cart.id))
    .orderBy(asc(cartLines.createdAt), asc(cartLines.id))
  const productIds = [...new Set(rows.map((r) => r.product.id))]
  const [images, details] = await all(conn, [
    async () =>
      productIds.length
        ? conn
            .select({ productId: productImages.productId, url: productImages.url })
            .from(productImages)
            .where(and(inArray(productImages.productId, productIds), eq(productImages.position, 0)))
        : [],
    () => variantService.loadForProducts(productIds, conn),
  ])

  const lines = rows.map(({ line, variant, product }): Omit<CartLineView, 'discountCents'> => {
    const detail = details.variants.get(product.id)?.find((v) => v.id === variant.id)
    return {
      lineId: line.id,
      variantId: variant.id,
      variantTitle: variant.title,
      isDefaultVariant: variant.optionsKey === '',
      sku: variant.sku,
      fulfilledBy: product.fulfilledBy,
      isGiftCard: product.isGiftCard,
      selectedOptions: detail?.selectedOptions ?? [],
      productId: product.id,
      productSlug: product.slug,
      title: product.title,
      imageUrl: variant.imageUrl ?? images.find((i) => i.productId === product.id)?.url ?? null,
      unitPriceCents: variant.priceCents,
      compareAtPriceCents: variant.compareAtPriceCents,
      quantity: line.quantity,
      lineTotalCents: variant.priceCents * line.quantity,
      available:
        product.status === 'active' &&
        (variant.inventoryQuantity == null || variant.inventoryQuantity >= line.quantity),
    }
  })

  // Discount estimate: an unusable code stays on the cart (as in Shopify) but isn't applied
  const found = fresh!.discountCode ? await discountService.findByCode(cart.shopId, fresh!.discountCode, conn) : null
  const usable = found && !discountService.unavailableReason(found) ? found : null
  const discount: PricingDiscount | null = usable && {
    code: usable.code,
    type: usable.type,
    value: usable.value,
    minSubtotalCents: usable.minSubtotalCents,
  }
  const totals = calculate({
    lines: lines.map((l) => l.lineTotalCents),
    shippingCents: 0,
    discount,
    taxesIncluded: false,
    taxShipping: false,
  })
  const applicable = discount != null && totals.discountApplicable
  const shown = await customFieldService.storefrontView(cart.shopId, 'order', conn)
  const lineDiscountsCents = totals.lineDiscountCents.reduce((a, b) => a + b, 0)
  return {
    token: fresh!.token,
    status: fresh!.status,
    currency: shop!.currency,
    lines: lines.map((l, i) => ({ ...l, discountCents: totals.lineDiscountCents[i]! })),
    subtotalCents: totals.subtotalCents,
    discountCode: fresh!.discountCode ? { code: usable?.code ?? fresh!.discountCode, applicable } : null,
    discount: applicable ? discount : null,
    discountCents: lineDiscountsCents,
    totalCents: totals.subtotalCents - lineDiscountsCents,
    totalQuantity: lines.reduce((sum, l) => sum + l.quantity, 0),
    customFields: shown(fresh!.customFields),
    orderId: fresh!.orderId,
    createdAt: fresh!.createdAt,
    updatedAt: fresh!.updatedAt,
  }
}

// Sets quantities (not increments) after verifying variants belong to the shop, are sellable and in stock.
// A quantity of 0 removes the line and is never checked: a product that is no longer sold can still be taken out.
async function setLines(conn: Conn, cart: Cart, allLines: LineInput[]) {
  const removed = allLines.filter((l) => l.quantity <= 0).map((l) => l.variantId)
  if (removed.length) {
    await conn.delete(cartLines).where(and(eq(cartLines.cartId, cart.id), inArray(cartLines.variantId, removed)))
  }
  const lines = allLines.filter((l) => l.quantity > 0)
  const ids = [...new Set(lines.map((l) => l.variantId))]
  const found = new Map(
    // Only what's published on the cart's channel can be bought there
    (await variantService.getManyByIds(cart.shopId, ids, conn, { channelId: cart.channelId }))
      .filter((r) => r.productStatus === 'active')
      .map((r) => [r.variant.id, r.variant]),
  )
  const missing = ids.filter((id) => !found.has(id))
  if (missing.length) {
    throw new CartError('VARIANT_NOT_FOUND', `Merchandise not found: ${missing.join(', ')}`, { variantIds: missing })
  }

  for (const l of lines) {
    const variant = found.get(l.variantId)!
    const quantity = Math.min(l.quantity, MAX_LINE_QUANTITY)
    // Friendly early check; the real guarantee is the atomic reservation at checkout
    if (variant.inventoryQuantity != null && variant.inventoryQuantity < quantity) {
      throw new CartError('OUT_OF_STOCK', `Only ${variant.inventoryQuantity} left of "${variant.title}"`, {
        variantId: variant.id,
        available: variant.inventoryQuantity,
      })
    }
    await conn
      .insert(cartLines)
      .values({ cartId: cart.id, variantId: l.variantId, quantity })
      .onConflictDoUpdate({ target: [cartLines.cartId, cartLines.variantId], set: { quantity } })
  }
  await touch(conn, cart.id)
}

const touch = (conn: Conn, cartId: string) =>
  conn.update(carts).set({ updatedAt: new Date(), expiresAt: expiry() }).where(eq(carts.id, cartId))

async function currentLines(conn: Conn, cartId: string) {
  return conn
    .select({ id: cartLines.id, variantId: cartLines.variantId, quantity: cartLines.quantity })
    .from(cartLines)
    .where(eq(cartLines.cartId, cartId))
}

// Turn "add 2" into "set to existing + 2" (same variant merges into one line)
function mergeAdds(existing: { variantId: string; quantity: number }[], lines: LineInput[]): LineInput[] {
  const totals = new Map(existing.map((l) => [l.variantId, l.quantity]))
  const touched = new Set<string>()
  for (const l of lines) {
    totals.set(l.variantId, (totals.get(l.variantId) ?? 0) + l.quantity)
    touched.add(l.variantId)
  }
  return [...touched].map((variantId) => ({ variantId, quantity: totals.get(variantId)! }))
}

// Line ids → variant ids, all-or-nothing
async function resolveLineIds(conn: Conn, cartId: string, lineIds: string[]) {
  const lines = new Map((await currentLines(conn, cartId)).map((l) => [l.id, l]))
  const missing = [...new Set(lineIds)].filter((id) => !lines.has(id))
  if (missing.length)
    throw new CartError('LINE_NOT_FOUND', `Cart lines not found: ${missing.join(', ')}`, { lineIds: missing })
  return lines
}

/** `channelId`: the channel the buyer shops on (the storefront's; see resolveStorefrontShop) */
export async function create(
  shopId: string,
  channelId: string,
  conn: Conn,
  lines: LineInput[] = [],
  language: string | null = null,
) {
  return conn.transaction(async (tx) => {
    const [cart] = await tx
      .insert(carts)
      .values({ shopId, channelId, token: newToken(), language, expiresAt: expiry() })
      .returning()
    if (lines.length) await setLines(tx, cart!, mergeAdds([], lines))
    return view(cart!, tx)
  })
}

/** The language the buyer shops in now (they may have switched since the cart was made). A missing cart is left to the call that follows. */
export async function setLanguage(shopId: string, token: string, language: string, conn: Conn) {
  await conn
    .update(carts)
    .set({ language })
    .where(
      and(
        eq(carts.shopId, shopId),
        eq(carts.token, token),
        eq(carts.status, 'active'),
        or(isNull(carts.language), ne(carts.language, language)),
      ),
    )
}

export async function get(shopId: string, token: string, conn: Conn) {
  const cart = await findByToken(shopId, token, conn)
  if (!cart) throw new CartError('CART_NOT_FOUND', 'Cart not found or expired')
  return view(cart, conn)
}

// Adds to existing quantities
export async function addLines(shopId: string, token: string, lines: LineInput[], conn: Conn) {
  return conn.transaction(async (tx) => {
    const cart = await requireActive(shopId, token, tx)
    await setLines(tx, cart, mergeAdds(await currentLines(tx, cart.id), lines))
    return view(cart, tx)
  })
}

// Sets quantities by line id; 0 removes the line
export async function updateLines(shopId: string, token: string, updates: LineUpdate[], conn: Conn) {
  return conn.transaction(async (tx) => {
    const cart = await requireActive(shopId, token, tx)
    const lines = await resolveLineIds(
      tx,
      cart.id,
      updates.map((u) => u.lineId),
    )
    await setLines(
      tx,
      cart,
      updates.map((u) => ({ variantId: lines.get(u.lineId)!.variantId, quantity: u.quantity })),
    )
    return view(cart, tx)
  })
}

export async function removeLines(shopId: string, token: string, lineIds: string[], conn: Conn) {
  return conn.transaction(async (tx) => {
    const cart = await requireActive(shopId, token, tx)
    await resolveLineIds(tx, cart.id, lineIds)
    await tx.delete(cartLines).where(and(eq(cartLines.cartId, cart.id), inArray(cartLines.id, lineIds)))
    await touch(tx, cart.id)
    return view(cart, tx)
  })
}

// One code per cart for now; null (or blank) removes it. Stored even when not applicable, like Shopify:
// the view says whether it applies.
export async function setDiscountCode(shopId: string, token: string, code: string | null, conn: Conn) {
  return conn.transaction(async (tx) => {
    const cart = await requireActive(shopId, token, tx)
    await tx
      .update(carts)
      .set({ discountCode: code?.trim() || null, updatedAt: new Date(), expiresAt: expiry() })
      .where(eq(carts.id, cart.id))
    return view(cart, tx)
  })
}

// Values for the shop's order custom fields, copied to the order at checkout (a pickup point, a gift message). A value sets
// a field, null clears it, keys left out stay. Only fields shown on the storefront can be set: the cart is open to any visitor.
export async function setCustomFields(shopId: string, token: string, updates: CustomFieldUpdates, conn: Conn) {
  return conn.transaction(async (tx) => {
    const cart = await requireActive(shopId, token, tx)
    const customFields = await customFieldService.mergeFromStorefront(shopId, 'order', updates, cart.customFields, tx)
    await tx
      .update(carts)
      .set({ customFields, updatedAt: new Date(), expiresAt: expiry() })
      .where(eq(carts.id, cart.id))
    return view(cart, tx)
  })
}

// Lock the cart row for the rest of the transaction (concurrent checkouts of one cart)
export async function lockForCheckout(conn: Conn, shopId: string, token: string) {
  const [cart] = await conn
    .select()
    .from(carts)
    .where(and(eq(carts.token, token), eq(carts.shopId, shopId), gt(carts.expiresAt, new Date())))
    .for('update')
  return cart ?? null
}

export async function lineInputs(conn: Conn, cartId: string): Promise<LineInput[]> {
  return conn
    .select({ variantId: cartLines.variantId, quantity: cartLines.quantity })
    .from(cartLines)
    .where(eq(cartLines.cartId, cartId))
    .orderBy(asc(cartLines.createdAt))
}

export async function markCompleted(
  conn: Conn,
  cartId: string,
  order: { id: string; customerId: string | null; email: string },
) {
  await conn
    .update(carts)
    .set({
      status: 'completed',
      orderId: order.id,
      customerId: order.customerId,
      email: order.email,
      updatedAt: sql`now()`,
    })
    .where(eq(carts.id, cartId))
}

/**
 * The contact the buyer has typed so far, kept on the cart so a checkout they walk away from can be followed up
 * (abandoned cart emails). A completed cart is left alone.
 */
export async function setReminderContact(token: string, email: string, conn: Conn) {
  await conn
    .update(carts)
    .set({ email: email.trim().toLowerCase(), updatedAt: sql`now()` })
    .where(and(eq(carts.token, token), eq(carts.status, 'active'), gt(carts.expiresAt, new Date())))
}
