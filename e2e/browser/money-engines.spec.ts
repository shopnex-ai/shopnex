// Prices must read the same in every browser engine. Intl disagrees about some currencies (RSD has 0 decimals in
// Chromium and Node, 2 in Safari/WebKit), which showed iPhone buyers checkout prices 100x too low. The SDK's money
// helpers run here in the real engines; no app or storefront is needed.
import { buildSync } from 'esbuild'
import { chromium, webkit } from '@playwright/test'

import { expect, test } from './test'

const bundle = buildSync({
  entryPoints: [new URL('../../packages/storefront-sdk/src/money.ts', import.meta.url).pathname],
  bundle: true,
  format: 'iife',
  globalName: 'Money',
  write: false,
}).outputFiles[0]!.text

for (const engine of [chromium, webkit]) {
  test(`money helpers use the same decimals in ${engine.name()}`, async () => {
    const browser = await engine.launch()
    try {
      const page = await browser.newPage()
      await page.setContent('<html lang="en"><body></body></html>')
      await page.addScriptTag({ content: bundle })
      const out = await page.evaluate(() => {
        const { formatMoney, moneyAmount, currencyDigits } = (window as any).Money
        const rsd = { amountMinor: 69990, currencyCode: 'RSD' }
        return {
          digits: [currencyDigits('RSD'), currencyDigits('JPY'), currencyDigits('USD'), currencyDigits('KWD')],
          amount: moneyAmount(rsd),
          text: formatMoney(rsd, 'en'),
          shipping: formatMoney({ amountMinor: 6000, currencyCode: 'RSD' }, 'en'),
          usd: formatMoney({ amountMinor: 1999, currencyCode: 'USD' }, 'en'),
        }
      })
      expect(out.digits).toEqual([0, 0, 2, 3])
      expect(out.amount).toBe('69990')
      expect(out.text).toContain('69,990')
      expect(out.shipping).toContain('6,000')
      expect(out.usd).toBe('$19.99')
    } finally {
      await browser.close()
    }
  })
}
