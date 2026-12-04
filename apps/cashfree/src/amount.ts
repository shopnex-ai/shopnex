// Money, and the only place it is converted.
//
// ShopNex stores an amount as a whole number of the currency's smallest unit (`amount.cents`: cents for USD,
// yen for JPY, fils for BHD) and Cashfree takes a decimal in the currency itself (`order_amount: 12.34` means
// INR 12.34). This file is the one place the two meet: no other file multiplies or divides by 100, and no
// amount ever passes through a float, because `12.34 * 100` is `1233.9999999999998`.
//
// Nothing here decides what a buyer pays: the amount is always the one ShopNex sent.

/** How many decimal places a currency has: 2 for INR and USD, 0 for JPY, 3 for BHD */
export function digitsOf(currency: string): number {
  const code = currency.toUpperCase()
  return new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions().maximumFractionDigits ?? 2
}

/**
 * Integer minor units to the decimal string Cashfree takes. String arithmetic, never `cents / 10 ** digits`,
 * so a large amount cannot lose its last digit.
 */
export function decimalFor(cents: number, currency: string): string {
  if (!Number.isInteger(cents)) throw new Error(`An amount must be a whole number of minor units, got ${cents}`)
  const digits = digitsOf(currency)
  const negative = cents < 0
  const digitsText = String(Math.abs(cents)).padStart(digits + 1, '0')
  const whole = digitsText.slice(0, digitsText.length - digits)
  const fraction = digits === 0 ? '' : `.${digitsText.slice(digitsText.length - digits)}`
  return `${negative ? '-' : ''}${whole}${fraction}`
}

/**
 * A decimal amount to integer minor units. Accepts the string Cashfree's JSON carries (read from the raw body
 * text, so no float is involved) as well as a number that is already exact. A decimal with more places than the
 * currency allows is refused rather than rounded: silently dropping a third decimal is how money disappears.
 */
export function toMinor(decimal: string | number, currency: string): number {
  const text = typeof decimal === 'number' ? exactText(decimal) : decimal.trim()
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(text)
  if (!match) throw new Error(`${JSON.stringify(decimal)} is not an amount`)
  const [, sign, whole, fraction = ''] = match
  const digits = digitsOf(currency)
  if (fraction.length > digits) {
    throw new Error(
      `${text} has more decimal places than ${currency.toUpperCase()} allows (${digits}): it cannot be charged exactly`,
    )
  }
  const minor = Number(`${whole}${fraction.padEnd(digits, '0')}`)
  if (!Number.isSafeInteger(minor)) throw new Error(`${text} ${currency.toUpperCase()} is too large to represent`)
  return sign ? -minor : minor
}

/**
 * A number as the shortest exact decimal text: `12.34` stays `12.34`, never `12.340000000000001`. Only used for
 * the numbers inside a provider payload, which JavaScript already parsed for us.
 */
function exactText(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`${value} is not an amount`)
  const text = String(value)
  // An exponent is the one form the anchored pattern cannot read; normalise it into plain digits
  if (!text.includes('e') && !text.includes('E')) return text
  return value
    .toFixed(digitsOf('USD') + 10)
    .replace(/0+$/, '')
    .replace(/\.$/, '')
}

/** An amount for staff to read, in the currency's own precision: "₹1,234.50", "¥1,235" */
export function formatMoney(cents: number, currency: string): string {
  const code = currency.toUpperCase()
  const digits = digitsOf(code)
  return new Intl.NumberFormat('en', {
    style: 'currency',
    currency: code,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Number(decimalFor(cents, code)))
}
