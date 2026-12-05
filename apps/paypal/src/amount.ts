// ShopNex keeps every amount in its currency's smallest unit (cents, yen, fils). PayPal takes a decimal string
// ("12.50") with the number of decimals PayPal gives that currency, which is not always the ISO one.

// PayPal takes these without decimals, though the ISO exponent is 2 for HUF and TWD
const WHOLE_ON_PAYPAL = new Set(['HUF', 'JPY', 'TWD'])

const digitsOf = (currency: string) =>
  new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2

/**
 * The `value` to send PayPal for `minor` units of `currency`, built from integers so no float can drift.
 * Throws for an amount PayPal cannot take (HUF and TWD only in whole units).
 */
export function toPayPalValue(minor: number, currency: string) {
  const code = currency.toUpperCase()
  if (!Number.isSafeInteger(minor) || minor < 0) throw new Error(`${minor} is not an amount`)
  const iso = digitsOf(code)
  const paypal = WHOLE_ON_PAYPAL.has(code) ? 0 : iso
  let whole = BigInt(minor)
  if (paypal < iso) {
    const step = 10n ** BigInt(iso - paypal)
    if (whole % step !== 0n) {
      throw new Error(`PayPal takes ${code} in whole units: ${minor / 10 ** iso} cannot be charged`)
    }
    whole /= step
  }
  if (paypal === 0) return whole.toString()
  const text = whole.toString().padStart(paypal + 1, '0')
  return `${text.slice(0, -paypal)}.${text.slice(-paypal)}`
}

/** Whether a PayPal `{ value, currency_code }` is exactly this amount, however PayPal formats the value */
export function sameAmount(
  paypal: { value?: string; currency_code?: string } | undefined,
  minor: number,
  currency: string,
) {
  if (!paypal?.value || paypal.currency_code?.toUpperCase() !== currency.toUpperCase()) return false
  try {
    return Number(paypal.value) === Number(toPayPalValue(minor, currency))
  } catch {
    return false
  }
}
