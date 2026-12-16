// Formatting ShopNex money (dependency-free, for servers and theme scripts alike)
import type { Money } from './schemas'

const formats = new Map<string, Intl.NumberFormat>()

// Decimals per currency, fixed here and not asked of Intl: Safari/WebKit disagrees with Node and Chrome (RSD has 0 digits
// on the server and 2 in Safari), which made checkout show prices 100x too low on iOS. Every other currency has 2.
const ZERO_DIGITS = new Set(
  'AFN ALL BIF CLP COP DJF GNF HUF IDR IQD IRR ISK JPY KMF KPW KRW LAK LBP MGA MMK PKR PYG RSD RWF SLL SOS SYP UGX VND VUV XAF XOF XPF YER'.split(
    ' ',
  ),
)
const THREE_DIGITS = new Set(['BHD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'])

/** How many digits follow the decimal point in `currencyCode`: 0 for JPY, 2 for USD, 3 for BHD */
export function currencyDigits(currencyCode: string) {
  const code = currencyCode.toUpperCase()
  return ZERO_DIGITS.has(code) ? 0 : THREE_DIGITS.has(code) ? 3 : 2
}

/** In a browser, the language of the page (<html lang>), so a theme script needs no setup; English anywhere else */
const pageLanguage = () =>
  (globalThis as { document?: { documentElement?: { lang?: string } } }).document?.documentElement?.lang || 'en'

const fraction = (currencyCode: string) => {
  const digits = currencyDigits(currencyCode)
  return { minimumFractionDigits: digits, maximumFractionDigits: digits }
}

function format(currencyCode: string, locale: string) {
  const key = `${locale}|${currencyCode}`
  let f = formats.get(key)
  if (!f) {
    try {
      f = new Intl.NumberFormat(locale, { style: 'currency', currency: currencyCode, ...fraction(currencyCode) })
    } catch {
      // A tag the runtime can't parse must not break a price: fall back to English
      f = new Intl.NumberFormat('en', { style: 'currency', currency: currencyCode, ...fraction(currencyCode) })
    }
    formats.set(key, f)
  }
  return f
}

/**
 * "$19.99" from ShopNex money (integer minor units: cents for USD, yen for JPY), written the way `locale` writes it:
 * "19,99 $US" in French. The default is English on a server and the page's language in a browser.
 */
export function formatMoney(money: Money, locale: string = pageLanguage()) {
  const digits = currencyDigits(money.currencyCode)
  return format(money.currencyCode, locale).format(money.amountMinor / 10 ** digits)
}

/** "19.99": the amount in major units with the currency's own number of decimals, no symbol or grouping */
export function moneyAmount(money: Money) {
  format(money.currencyCode, 'en') // a malformed currency code still throws a RangeError
  const digits = currencyDigits(money.currencyCode)
  return (money.amountMinor / 10 ** digits).toFixed(digits)
}

/** Text typed in a price field ("19.99", "1,000") → integer minor units, null when empty, NaN for junk or too many decimals */
export function parseMoney(text: string, currencyCode: string): number | null {
  const trimmed = text.trim().replace(/,/g, '')
  if (trimmed === '') return null
  const digits = currencyDigits(currencyCode)
  const pattern = digits === 0 ? /^-?\d+$/ : new RegExp(`^-?\\d*(\\.\\d{0,${digits}})?$`)
  if (!pattern.test(trimmed) || !/\d/.test(trimmed)) return Number.NaN
  return Math.round(Number(trimmed) * 10 ** digits)
}
