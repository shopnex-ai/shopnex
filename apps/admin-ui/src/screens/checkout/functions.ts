import { publicFn } from '@/lib/server-fn'
import { getRequest } from '@tanstack/react-start/server'
import { z } from 'zod'
import {
  addressSuggestionService,
  CartError,
  carrierService,
  cartService,
  checkoutService,
  type CheckoutInput,
} from '@shopnex/cart'
import { clientIp } from '@shopnex/auth'
import { abandonedCartService } from '@shopnex/email'
import { OrderError, orderService } from '@shopnex/orders'
import { PaymentError, paymentService } from '@shopnex/payments'
import { db, type Conn } from '@shopnex/db'
import { giftCardService } from '@shopnex/gift-cards'
import { discountService } from '@shopnex/pricing'
import { languageService } from '@shopnex/languages'
import { getShopById } from '@shopnex/tenancy'
import { countryOptionsIn } from '@/lib/countries'
import { checkoutBranding } from './branding'
import { buyerIn, checkoutFieldNames } from './buyer-schema'
import { checkoutLanguage, checkoutText } from './i18n'

// The checkout's text in a language with the shop's own wording over it (an unknown shop has none)
const textsFor = async (shopId: string, language: string) =>
  Object.fromEntries((await languageService.checkoutTextsOf(shopId, language, db)).map((row) => [row.key, row.value]))
const sayFor = async (shopId: string | undefined, language: string | undefined) => {
  const code = String(language ?? 'en').slice(0, 35)
  return checkoutText(code, shopId ? await textsFor(shopId, code) : {})
}
import { createLogger } from '@shopnex/log'

const log = createLogger('checkout')

const tokenValidator = (token: string) => token

export const getCheckout = publicFn({ method: 'GET' })
  .validator(tokenValidator)
  .handler(async ({ data: token }) => {
    const found = await cartService.findByToken(null, token, db)
    if (!found) return null
    const shop = await getShopById(found.shopId)
    if (!shop) return null
    const branding = await checkoutBranding(found.shopId, shop.storefrontUrl)
    const accept = getRequest().headers.get('accept-language') ?? ''
    const published = await languageService.list(found.shopId, db)
    const language = checkoutLanguage({
      asked: found.language,
      acceptLanguage: accept,
      shopLanguage: published.default,
      published: published.languages,
    })
    const texts = await textsFor(found.shopId, language)
    if (found.status === 'completed' && found.orderId) {
      const [order, payment] = await Promise.all([
        orderService.getById(found.shopId, found.orderId, db),
        paymentService.latestPayment(found.shopId, found.orderId, db),
      ])
      return order
        ? {
            kind: 'confirmation' as const,
            language,
            texts,
            token,
            shopName: shop.name,
            storefrontUrl: shop.storefrontUrl,
            branding,
            order,
            // Payments app orders: the latest attempt (null for manual methods)
            payment: payment && { status: payment.status, error: payment.errorMessage },
          }
        : null
    }
    const cart = await cartService.view(found, db)
    const [options, tax, offerReminder, addressSuggestions] = await Promise.all([
      checkoutService.options(found.shopId, cart.subtotalCents, db),
      checkoutService.taxContext(found.shopId, db),
      abandonedCartService.offered(found.shopId, db),
      addressSuggestionService.enabled(found.shopId, db),
    ])
    const countryOptions = countryOptionsIn(language)
    // A shop that lists the countries it sells to offers only those (an empty list = every country)
    const listed = countryOptions.filter((c) => shop.shipToCountries.includes(c.value))
    const countries = listed.length ? listed : countryOptions
    const browserCountry = /^[a-z]{2,3}-([A-Z]{2})\b/.exec(accept)?.[1] ?? 'US'
    const defaultCountry = countries.some((c) => c.value === browserCountry) ? browserCountry : countries[0]!.value
    return {
      kind: 'checkout' as const,
      language,
      texts,
      shopName: shop.name,
      storefrontUrl: shop.storefrontUrl,
      branding,
      cart,
      options,
      tax,
      defaultCountry,
      offerReminder,
      addressSuggestions,
      // Built here, once: Intl names and their order differ between this server and the browser, and a
      // list the browser computes itself fails hydration, which throws away what the buyer already typed
      countries,
    }
  })

export type RatesAddress = {
  countryCode: string
  province?: string
  city?: string
  zip?: string
  address1?: string
}

/** The shipping methods for the address typed so far: the shop's flat rates plus its carrier services' live rates */
export const quoteRates = publicFn({ method: 'POST' })
  .validator((input: { token: string; address: RatesAddress }) => input)
  .handler(async ({ data }) => {
    const found = await cartService.findByToken(null, data.token, db)
    if (!found || found.status === 'completed') return null
    if (!/^[A-Z]{2}$/.test(data.address.countryCode)) return null
    const cart = await cartService.view(found, db)
    const { shippingRates } = await checkoutService.options(found.shopId, cart.subtotalCents, db, {
      cart,
      address: data.address,
    })
    return shippingRates
  })

/** The pickup points the carrier app behind a rate offers near a place (for a rate that needs one) */
export const findPickupPoints = publicFn({ method: 'POST' })
  .validator((input: { token: string; rateId: string; near: RatesAddress }) => input)
  .handler(async ({ data }) => {
    const found = await cartService.findByToken(null, data.token, db)
    if (!found || found.status === 'completed') return []
    if (!/^[A-Z]{2}$/.test(data.near.countryCode)) return []
    const text = (v: string | undefined, max: number) => v?.trim().slice(0, max) || null
    return carrierService.pickupPoints(
      found.shopId,
      String(data.rateId).slice(0, 200),
      {
        countryCode: data.near.countryCode,
        zip: text(data.near.zip, 20),
        city: text(data.near.city, 100),
        address1: text(data.near.address1, 200),
      },
      db,
    )
  })

/** Full addresses the shop's provider suggests for what the buyer has typed ([] when the shop has none switched on) */
export const suggestAddresses = publicFn({ method: 'POST' })
  .validator((input: { token: string; query: string; countryCode: string }) => input)
  .handler(async ({ data }) => {
    const found = await cartService.findByToken(null, data.token, db)
    if (!found || found.status === 'completed') return []
    return addressSuggestionService.suggest(
      found.shopId,
      {
        query: String(data.query),
        countryCode: String(data.countryCode),
        buyer: `${found.token}:${clientIp(getRequest().headers)}`,
      },
      db,
    )
  })

/** The address parts of a suggestion that came without them (Google) */
export const resolveAddress = publicFn({ method: 'POST' })
  .validator((input: { token: string; id: string }) => input)
  .handler(async ({ data }) => {
    const found = await cartService.findByToken(null, data.token, db)
    if (!found || found.status === 'completed') return null
    return addressSuggestionService.resolve(found.shopId, { id: String(data.id).slice(0, 300) }, db)
  })

/**
 * Keeps the buyer's email on the cart while they fill in the form, so a checkout they walk away from can be
 * followed up. Does nothing unless the shop sends abandoned cart emails.
 */
export const saveReminderContact = publicFn({ method: 'POST' })
  .validator((input: { token: string; email: string }) => input)
  .handler(async ({ data }) => {
    const email = z.string().trim().email().max(254).safeParse(data.email)
    if (!email.success) return
    const cart = await cartService.findByToken(null, data.token, db)
    if (!cart || cart.status !== 'active') return
    if (!(await abandonedCartService.offered(cart.shopId, db))) return
    await cartService.setReminderContact(data.token, email.data, db)
  })

// Anything that isn't meant for the buyer (a failed query, a bug) is logged and replaced by a generic message:
// the raw error can carry SQL and internal details
const unexpected = (action: string, error: unknown) => {
  log.error({ err: error }, 'checkout: could not %s', action)
  return `Could not ${action}. Please try again.`
}

export type CheckoutFields = Record<string, string>
export type PlaceOrderState = {
  error?: string
  fieldErrors?: Record<string, string>
  values?: CheckoutFields
  redirectTo?: string
}

export const placeOrder = publicFn({ method: 'POST' })
  .validator((input: { token: string; values: CheckoutFields; giftCardCode?: string; language?: string }) => input)
  .handler(async ({ data }): Promise<PlaceOrderState> => {
    // The words of this answer are in the page's language (only the choice of text: nothing else follows from it)
    const found = await cartService.findByToken(null, data.token, db)
    const say = await sayFor(found?.shopId, data.language)
    const values = Object.fromEntries(checkoutFieldNames.map((field) => [field, String(data.values[field] ?? '')]))
    const fields = found ? await checkoutService.checkoutFields(found.shopId, db) : undefined
    const parsed = buyerIn(say, fields).safeParse({
      ...values,
      shippingRateId: values.shippingRateId || undefined,
      pickupPoint: values.pickupPoint || undefined,
    })
    if (!parsed.success) {
      const fieldErrors: Record<string, string> = {}
      for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0])] ??= issue.message
      return { error: say('form.checkFields'), fieldErrors, values }
    }
    if (!found) return { error: say('form.expired'), values }
    const cart = found
    const { email, phone, shippingRateId, pickupPoint, paymentMethodId, note, ...address } = parsed.data
    let paymentUrl: string | null
    try {
      ;({ paymentUrl } = await checkoutService.complete(
        cart.shopId,
        data.token,
        {
          email,
          name: [address.firstName, address.lastName].filter(Boolean).join(' '),
          phone,
          shippingAddress: checkoutService.toMailingAddress({ ...address, phone }),
          shippingRateId,
          // As listed (signature included): checkout checks it is a point listed for this rate
          pickupPoint: pickupPoint ? (parseJson(pickupPoint) as CheckoutInput['pickupPoint']) : null,
          paymentMethodId,
          note,
          giftCardCode: data.giftCardCode,
        },
        { returnUrl: confirmationUrl(data.token), visitorIp: clientIp(getRequest().headers) },
        db,
      ))
    } catch (error) {
      if (error instanceof CartError && error.code === 'CHECKOUT_FIELD_REQUIRED' && error.data.field)
        return {
          error: say(`validation.${error.data.field}`),
          fieldErrors: { [error.data.field]: say(`validation.${error.data.field}`) },
          values,
        }
      if (error instanceof CartError && error.code === 'PICKUP_POINT_REQUIRED')
        return { error: say('pickup.choose'), values: { ...values, pickupPoint: '' } }
      if (error instanceof OrderError || error instanceof CartError) return { error: error.message, values }
      return { error: unexpected('place the order', error), values }
    }
    // Payments app: pay on the provider's page, which sends the buyer back to the confirmation
    return { redirectTo: paymentUrl ?? `/checkout/${data.token}` }
  })

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// This page's public URL (APP_URL, as the Storefront API's checkoutUrl)
const confirmationUrl = (token: string) =>
  `${(process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/checkout/${token}`

/** Confirmation page "Pay now": a new attempt for an unpaid payments app order */
export const payNow = publicFn({ method: 'POST' })
  .validator(tokenValidator)
  .handler(async ({ data: token }): Promise<{ redirectTo?: string; error?: string }> => {
    const cart = await cartService.findByToken(null, token, db)
    if (!cart?.orderId) return { error: 'This order is no longer available.' }
    try {
      const session = await paymentService.startPayment(
        cart.shopId,
        cart.orderId,
        {
          returnUrl: confirmationUrl(token),
        },
        db,
      )
      return { redirectTo: session.redirectUrl! }
    } catch (error) {
      if (error instanceof PaymentError) return { error: error.message }
      return { error: unexpected('start the payment', error) }
    }
  })

const GIFT_CARD_MISS = "This gift card code isn't valid"

export type CodeState = { error?: string; giftCard?: { code: string; balanceCents: number } }

/**
 * The one code box: a discount code is applied to the cart, anything else is looked up as a gift card (which spends
 * nothing here; placing the order does).
 */
export const applyCode = publicFn({ method: 'POST' })
  .validator((input: { token: string; code: string; language?: string }) => input)
  .handler(async ({ data }): Promise<CodeState> => {
    const cart = await cartService.findByToken(null, data.token, db)
    const say = await sayFor(cart?.shopId, data.language)
    const code = data.code.trim()
    if (!code) return { error: say('code.empty') }
    if (!cart) return { error: say('form.expired') }
    try {
      const discount = await discountService.findByCode(cart.shopId, code, db)
      if (discount) {
        const view = await cartService.setDiscountCode(cart.shopId, data.token, code, db)
        if (view.discountCode?.applicable) return {}
        await cartService.setDiscountCode(cart.shopId, data.token, null, db)
        return {
          error: discountService.unavailableReason(discount) ?? `Your order doesn't qualify for "${discount.code}" yet`,
        }
      }
      const { currency } = await cartService.view(cart, db)
      const found = await giftCardService.lookup(
        cart.shopId,
        code,
        { currency, ip: clientIp(getRequest().headers), throttle: true },
        db,
      )
      // A miss says "gift card" because that is the only place the code could still be; here it could be either kind
      if (!found.card) return { error: found.error === GIFT_CARD_MISS ? "This code isn't valid" : found.error }
      return { giftCard: { code, balanceCents: found.card.balanceCents } }
    } catch (error) {
      if (error instanceof CartError) return { error: error.message }
      return { error: unexpected('apply this code', error) }
    }
  })

export const removeDiscountCode = publicFn({ method: 'POST' })
  .validator(tokenValidator)
  .handler(async ({ data: token }) => {
    const cart = await cartService.findByToken(null, token, db)
    if (!cart) return
    try {
      await cartService.setDiscountCode(cart.shopId, token, null, db)
    } catch (error) {
      if (!(error instanceof CartError)) throw error
    }
  })
