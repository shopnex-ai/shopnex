// Things the merchant should be told before a checkout fails, derived from what the app already knows.
//
// Cashfree **production** refuses an order whose URLs are not https (`order_meta.return_url_invalid`), and that URL
// comes from ShopNex's own address, not from this app. Nothing here changes the payment; it only says so on the
// settings page, because the alternative is a merchant watching every production checkout fail with no clue why.

export type SettingsWarning = {
  /** One line, shown as a note on the settings page */
  message: string
  /** The address the problem is about, when there is one */
  detail?: string
}

/**
 * What to warn about, given how the shop is set up. Empty when there is nothing to say.
 *
 * `environment` is the Cashfree environment the shop is connected to, `shopUrl` ShopNex's own origin (what the
 * buyer is sent back to), and `appUrl` this app's public origin (where Cashfree sends webhooks).
 */
export function settingsWarnings(input: {
  environment: 'sandbox' | 'production' | null
  shopUrl: string | null
  appUrl: string
}): SettingsWarning[] {
  const warnings: SettingsWarning[] = []
  if (!input.environment) return warnings

  const shopHttps = isHttps(input.shopUrl)
  const appHttps = isHttps(input.appUrl)
  const production = input.environment === 'production'

  // Production refuses http on the order's return URL. Sandbox accepts it on localhost, so this is only a
  // production problem, and it is the one that fails with no useful message anywhere else.
  if (production && !shopHttps) {
    warnings.push({
      message:
        'Cashfree production needs an https address for the shop, because it is where the buyer is sent after paying. ' +
        'Production checkouts will be refused until ShopNex is served over https.',
      detail: input.shopUrl ?? undefined,
    })
  }

  // The webhook needs a public https address in production for Cashfree to deliver events at all
  if (production && !appHttps) {
    warnings.push({
      message:
        'Cashfree production also needs this app on a public https address, otherwise payment and refund events never arrive.',
      detail: input.appUrl,
    })
  }

  if (!production && !appHttps) {
    warnings.push({
      message:
        'This app is not on https, so Cashfree may not be able to reach it with payment events. A tunnel pointed at this ' +
        'app, with CASHFREE_APP_URL set to the tunnel address, is the usual way to test locally.',
      detail: input.appUrl,
    })
  }

  return warnings
}

function isHttps(url: string | null): boolean {
  if (!url) return false
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}
