// The words of the customer account pages in the visitor's language. Core ships them (account-locales/en.json is the source,
// fr/de/es translate it); a theme can word them itself with the same `customer.*` keys in its own locale files, which win.
// A key neither has a text for reads in English.
import {
  flattenMessages,
  formatMessage,
  languageChain,
  type MessageKeys,
  type Messages,
} from '@shopnex/storefront-sdk/i18n'
import de from './account-locales/de.json'
import en from './account-locales/en.json'
import es from './account-locales/es.json'
import fr from './account-locales/fr.json'

const CORE: Record<string, Messages> = {
  en: flattenMessages(en),
  fr: flattenMessages(fr),
  de: flattenMessages(de),
  es: flattenMessages(es),
}

/** A key of account-locales/en.json */
export type AccountKey = MessageKeys<typeof en>
export type Say = (key: AccountKey, vars?: Record<string, unknown>) => string

/** What a failed customer call says: the keys of customer.errors */
export type AccountErrorKey = Extract<AccountKey, `customer.errors.${string}`>

/** `theme`: what the theme says to this language (its `customer.*` keys, if it has any) */
export function accountText(language: string, theme: Messages = {}): Say {
  const own = languageChain(language.toLowerCase())
    .map((tag) => CORE[tag])
    .find(Boolean)
  return (key, vars) => {
    const message = theme[key] ?? own?.[key] ?? CORE.en![key]
    return message === undefined ? key : formatMessage(message, vars, language)
  }
}
