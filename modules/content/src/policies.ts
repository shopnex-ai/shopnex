// Store policies (Settings → Policies), written from the shop's own settings: nothing to set up, and they follow the
// settings as these change. They are not stored: the storefront asks for /pages/refund-policy and, when the shop has no page
// with that handle, gets this text. A page the shop writes under the same handle replaces it (that is how a policy is made
// custom); the shop can also switch a policy off. English only for now; the text states what the settings say and nothing else.
import { createHash } from 'node:crypto'
import type { Shop } from '@shopnex/core/schema'
import { POLICIES } from './content.contract'

export { POLICIES }

export type PolicyHandle = (typeof POLICIES)[number]['handle']
/** Every handle that can hold a shop's own policy page: the policies' own and their aliases */
export const POLICY_HANDLES: string[] = POLICIES.flatMap((p) => [p.handle, ...p.aliases])

/** The policies the shop has no page of its own for, given the handles it uses (see `pageService.usedHandles`) */
export const unreplaced = (used: Set<string>) =>
  POLICIES.filter((p) => ![p.handle, ...p.aliases].some((h) => used.has(h)))

/** What the texts need that isn't on the shop row */
export interface PolicyFacts {
  /** The payments apps the shop takes payment through, by gateway name ("stripe") */
  paymentGateways?: string[]
}

/** What the texts read from the shop */
export type PolicyShop = Pick<
  Shop,
  | 'id'
  | 'name'
  | 'language'
  | 'legalName'
  | 'businessAddress'
  | 'taxId'
  | 'supportEmail'
  | 'returnWindowDays'
  | 'shipToCountries'
  | 'cookieBanner'
  | 'customerAccounts'
  | 'hiddenPolicies'
  | 'createdAt'
>

const escape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const paragraphs = (...items: (string | false | null | undefined)[]) =>
  items
    .filter((p): p is string => Boolean(p))
    .map((p) => `<p>${p}</p>`)
    .join('\n')
const heading = (text: string) => `<h2>${text}</h2>`
const link = (handle: PolicyHandle) => {
  const title = POLICIES.find((p) => p.handle === handle)?.title ?? handle
  return `<a href="/pages/${handle}">${title.toLowerCase()}</a>`
}

function contactLine(shop: PolicyShop) {
  return shop.supportEmail
    ? `You can reach us at <a href="mailto:${escape(shop.supportEmail)}">${escape(shop.supportEmail)}</a>.`
    : 'You can reply to the email we sent about your order.'
}

// An empty legal name counts as not set
const seller = (shop: PolicyShop) => escape(shop.legalName?.trim() ? shop.legalName : shop.name)

function refund(shop: PolicyShop) {
  const days = shop.returnWindowDays
  return paragraphs(
    days
      ? `If you are not happy with something you bought from ${escape(shop.name)}, you can return it within ${String(days)} days of receiving it.`
      : `If you are not happy with something you bought from ${escape(shop.name)}, get in touch and we will tell you what we can do.`,
    `To start a return, contact us with your order number and the items concerned. ${contactLine(shop)}`,
    'When we approve a refund, it goes back to the payment method you used. How long it takes to show up depends on your bank or card provider.',
    `Your rights under the law where you live are not affected by this policy. See also our ${link('shipping-policy')}.`,
  )
}

function privacy(shop: PolicyShop, facts: PolicyFacts) {
  const gateways = [...new Set(facts.paymentGateways ?? [])].map((g) => g.charAt(0).toUpperCase() + g.slice(1))
  return [
    paragraphs(
      `${seller(shop)} runs this shop. This policy explains what we do with the personal data you give us when you visit the shop and place an order.`,
    ),
    heading('What we collect'),
    paragraphs(
      'When you place an order: your name, email address, delivery and billing addresses, and what you ordered.',
      gateways.length > 0 &&
        'Card and other payment details are entered with our payment provider and do not reach us.',
      shop.customerAccounts &&
        'If you create an account: your email address and your order history, so you can sign in and look orders up.',
    ),
    heading('Why we use it'),
    paragraphs(
      'To take and deliver your order, take payment, send you messages about it (confirmation, shipping, refunds), and keep the records the law asks of a seller.',
    ),
    heading('Who receives it'),
    paragraphs(
      gateways.length > 0
        ? `${escape(gateways.join(', '))} processes your payment. Our delivery carriers and our email provider also receive what they need to do their part, and no more. We do not sell personal data.`
        : 'Our delivery carriers and our email provider receive what they need to do their part, and no more. We do not sell personal data.',
    ),
    heading('Cookies'),
    paragraphs(
      shop.cookieBanner
        ? 'The shop sets the cookies it needs to keep your cart working. Analytics and marketing scripts run only after you agree in the cookie banner.'
        : 'The shop sets the cookies it needs to keep your cart and sign-in working.',
    ),
    heading('How long we keep it'),
    paragraphs(
      'Order records are kept as long as accounting and tax law requires. Other data is deleted when we no longer need it.',
    ),
    heading('Your rights'),
    paragraphs(`You can ask us for a copy of your data, to correct it, or to delete it. ${contactLine(shop)}`),
  ].join('\n')
}

function terms(shop: PolicyShop) {
  return [
    paragraphs(
      `This shop is run by ${seller(shop)}${shop.taxId ? ` (tax number ${escape(shop.taxId)})` : ''}. By placing an order you agree to these terms.`,
    ),
    heading('Orders'),
    paragraphs(
      'Showing a product is an invitation to order, not an offer. An order is accepted when we send you a confirmation. We may cancel an order, with a full refund, if an item is unavailable or a price was shown wrongly.',
    ),
    heading('Prices and payment'),
    paragraphs(
      'Prices are shown at checkout, with the delivery cost, before you pay. You pay when you place the order.',
    ),
    heading('Delivery and returns'),
    paragraphs(`See our ${link('shipping-policy')} and our ${link('refund-policy')}.`),
    heading('Your data'),
    paragraphs(`See our ${link('privacy-policy')}.`),
    heading('Changes'),
    paragraphs('We may change these terms. An order is covered by the terms that applied when you placed it.'),
    heading('Questions'),
    paragraphs(contactLine(shop)),
  ].join('\n')
}

function shipping(shop: PolicyShop) {
  const countries = shop.shipToCountries
  let names: string | null = null
  if (countries.length) {
    const regions = new Intl.DisplayNames([shop.language, 'en'], { type: 'region' })
    names = countries.map((c) => regions.of(c) ?? c).join(', ')
  }
  return paragraphs(
    names
      ? `${escape(shop.name)} ships to: ${escape(names)}.`
      : `${escape(shop.name)} ships to the addresses you can choose at checkout.`,
    'The delivery options, their cost and the expected delivery time are shown at checkout, before you pay. We send you an email when your order ships.',
    `If your order does not arrive, or arrives damaged, contact us. ${contactLine(shop)}`,
    `For returns see our ${link('refund-policy')}.`,
  )
}

function contact(shop: PolicyShop) {
  const address = (shop.businessAddress ?? '').trim()
  return paragraphs(
    `<strong>${seller(shop)}</strong>`,
    address && escape(address).replace(/\n/g, '<br>'),
    shop.supportEmail && `Email: <a href="mailto:${escape(shop.supportEmail)}">${escape(shop.supportEmail)}</a>`,
    shop.taxId && `Tax number: ${escape(shop.taxId)}`,
    !shop.supportEmail && !address && 'You can reply to the email we sent about your order.',
  )
}

const writers: Record<PolicyHandle, (shop: PolicyShop, facts: PolicyFacts) => string> = {
  'refund-policy': refund,
  'privacy-policy': privacy,
  'terms-of-service': terms,
  'shipping-policy': shipping,
  'contact-information': contact,
}

export interface PolicyPage {
  id: string
  handle: string
  title: string
  bodyHtml: string
  createdAt: Date
  updatedAt: Date
}

// A stable id, so a page cached or linked by id keeps it from one request to the next
const idOf = (shopId: string, handle: string) => {
  const h = createHash('sha256').update(`policy:${shopId}:${handle}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

/** The policy at this handle, or null when it is not one or the shop switched it off */
export function generate(shop: PolicyShop, handle: string, facts: PolicyFacts = {}): PolicyPage | null {
  const policy = POLICIES.find((p) => p.handle === handle)
  if (!policy || shop.hiddenPolicies.includes(handle)) return null
  return {
    id: idOf(shop.id, handle),
    handle,
    title: policy.title,
    bodyHtml: writers[policy.handle](shop, facts),
    createdAt: shop.createdAt,
    updatedAt: shop.createdAt,
  }
}
