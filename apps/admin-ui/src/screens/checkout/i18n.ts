// The checkout's text in the buyer's language. Locale files (locales/en.json is the source, fr/de/es translate it) in the
// format themes use (see @shopnex/storefront-sdk/i18n); a key a language has no text for reads in English.
import {
  flattenMessages,
  formatMessage,
  languageChain,
  type MessageKeys,
  type Messages,
} from '@shopnex/storefront-sdk/i18n'
import de from './locales/de.json'
import en from './locales/en.json'
import es from './locales/es.json'
import fr from './locales/fr.json'

const CATALOG: Record<string, Messages> = {
  en: flattenMessages(en),
  fr: flattenMessages(fr),
  de: flattenMessages(de),
  es: flattenMessages(es),
}

/** A key of locales/en.json */
export type CheckoutKey = MessageKeys<typeof en>
export type Say = (key: CheckoutKey, vars?: Record<string, unknown>) => string

export function checkoutText(language: string): Say {
  const own = languageChain(language.toLowerCase())
    .map((tag) => CATALOG[tag])
    .find(Boolean)
  return (key, vars) => {
    const message = own?.[key] ?? CATALOG.en![key]
    return message === undefined ? key : formatMessage(message, vars, language)
  }
}

/**
 * The language the checkout speaks: the one the buyer shopped in (kept on the cart) when the shop publishes it, else the first
 * of the browser's languages the shop publishes, else the shop's own.
 */
export function checkoutLanguage(opts: {
  asked?: string | null
  acceptLanguage?: string | null
  shopLanguage: string
  published: string[]
}) {
  const offered = [opts.shopLanguage, ...opts.published]
  const find = (tag: string) => {
    const wanted = tag.toLowerCase()
    return (
      offered.find((code) => code.toLowerCase() === wanted) ??
      offered.find((code) => code.toLowerCase() === wanted.split('-')[0])
    )
  }
  if (opts.asked) {
    const found = find(opts.asked)
    if (found) return found
  }
  for (const part of (opts.acceptLanguage ?? '').split(',')) {
    const tag = part.split(';')[0]?.trim()
    const found = tag && tag !== '*' ? find(tag) : undefined
    if (found) return found
  }
  return opts.shopLanguage
}
