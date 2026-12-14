// The order summary (beside the form) and the form share one set of totals: they follow the address
// and the shipping method as the buyer picks them, with the same math the server uses at placement.
import { ChevronDownIcon, ShoppingBagIcon } from 'lucide-react'
import { Fragment, createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { calculate, taxRateFor, type PricingDiscount, type PricingTaxRate } from '@shopnex/pricing/calculate'
import { formatMoney } from '@/lib/money'
import { cn } from '@/lib/utils'
import { useSay } from './say-context'

export type TaxContextView = { taxesIncluded: boolean; taxShipping: boolean; taxRates: PricingTaxRate[] }

type Totals = ReturnType<typeof calculate>

type TotalsContextValue = {
  totals: Totals
  currency: string
  discountCode: string | null
  /** A gift card the buyer applied: what it holds. What it pays follows the total (`creditCents`). */
  giftCard: { code: string; balanceCents: number } | null
  setGiftCard: (value: { code: string; balanceCents: number } | null) => void
  /** What the gift card pays of the total, and what is left for the payment method */
  creditCents: number
  dueCents: number
  /** No shipping price yet: carrier rates wait for the address */
  shippingUnknown: boolean
  country: string
  setCountry: (value: string) => void
  setProvince: (value: string) => void
  /** null while no shipping method is available */
  setShippingCents: (value: number | null) => void
}

const TotalsContext = createContext<TotalsContextValue | null>(null)

export function useCheckoutTotals() {
  const value = useContext(TotalsContext)
  if (!value) throw new Error('useCheckoutTotals must be used inside <TotalsProvider>')
  return value
}

export function TotalsProvider({
  currency,
  lineTotals,
  discount,
  giftLinesCents = 0,
  tax,
  defaultCountry,
  initialShippingCents,
  children,
}: {
  currency: string
  /** Cart line totals (unit price × quantity) */
  lineTotals: number[]
  /** The cart's discount code, when it applies */
  discount: PricingDiscount | null
  /** What the cart's gift card products cost: a gift card can't pay for those */
  giftLinesCents?: number
  tax: TaxContextView
  defaultCountry: string
  /** The preselected shipping method's price; null when the shop asks carriers once the address is known */
  initialShippingCents: number | null
  children: ReactNode
}) {
  const [country, setCountry] = useState(defaultCountry)
  const [province, setProvince] = useState('')
  const [shippingCents, setShippingCents] = useState<number | null>(initialShippingCents)
  const [giftCard, setGiftCard] = useState<{ code: string; balanceCents: number } | null>(null)
  const value = useMemo<TotalsContextValue>(() => {
    const totals = calculate({
      lines: lineTotals,
      shippingCents: shippingCents ?? 0,
      discount,
      taxRate: taxRateFor(tax.taxRates, { countryCode: country, province }),
      taxesIncluded: tax.taxesIncluded,
      taxShipping: tax.taxShipping,
    })
    const creditCents = giftCard ? Math.max(0, Math.min(giftCard.balanceCents, totals.totalCents - giftLinesCents)) : 0
    return {
      totals,
      currency,
      discountCode: discount?.code ?? null,
      giftCard,
      setGiftCard,
      creditCents,
      dueCents: totals.totalCents - creditCents,
      shippingUnknown: shippingCents === null,
      country,
      setCountry,
      setProvince,
      setShippingCents,
    }
  }, [lineTotals, shippingCents, discount, giftLinesCents, giftCard, tax, country, province, currency])
  return <TotalsContext.Provider value={value}>{children}</TotalsContext.Provider>
}

/** Subtotal → total, with whatever shipping and tax are known so far */
export function TotalsBreakdown() {
  const { totals, currency, discountCode, shippingUnknown, giftCard, creditCents, dueCents } = useCheckoutTotals()
  const { say, language } = useSay()
  const money = (cents: number) => formatMoney(cents, currency, language)
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm tabular-nums">
      <dt className="text-muted-foreground">{say('subtotal')}</dt>
      <dd className="text-right">{money(totals.subtotalCents)}</dd>
      {totals.discountCents > 0 && (
        <>
          <dt className="text-muted-foreground">
            {say('discount')} · {discountCode}
          </dt>
          <dd className="text-right">−{money(totals.discountCents)}</dd>
        </>
      )}
      <dt className="text-muted-foreground">{say('shipping')}</dt>
      <dd className={shippingUnknown ? 'text-right text-muted-foreground' : 'text-right'}>
        {shippingUnknown ? say('enterAddress') : totals.shippingCents === 0 ? say('free') : money(totals.shippingCents)}
      </dd>
      {!totals.taxesIncluded &&
        totals.taxLines.map((t) => (
          <Fragment key={t.title}>
            <dt className="text-muted-foreground">
              {t.title} {t.ratePercent}%
            </dt>
            <dd className="text-right">{money(t.amountCents)}</dd>
          </Fragment>
        ))}
      <dt className="border-t pt-2 text-base font-semibold">{say('total')}</dt>
      <dd className="border-t pt-2 text-right text-base font-semibold">{money(totals.totalCents)}</dd>
      {giftCard && creditCents > 0 && (
        <>
          <dt className="text-muted-foreground">{say('giftCard')}</dt>
          <dd className="text-right">−{money(creditCents)}</dd>
          <dt className="font-semibold">{say('dueToday')}</dt>
          <dd className="text-right font-semibold">{money(dueCents)}</dd>
        </>
      )}
      {totals.taxesIncluded &&
        totals.taxLines.map((t) => (
          <dd key={t.title} className="col-span-2 text-right text-muted-foreground">
            {say('including', { amount: money(t.amountCents), title: t.title })}
          </dd>
        ))}
    </dl>
  )
}

/**
 * The order summary: always open beside the form on wide screens; on narrow ones a bar with the live total
 * ("Show order summary · $9.54") that opens it, so the form isn't pushed down the page.
 */
export function SummaryToggle({ children }: { children: ReactNode }) {
  const { totals, currency } = useCheckoutTotals()
  const { say, language } = useSay()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="order-summary"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-3 text-sm md:hidden"
      >
        <span className="flex items-center gap-2">
          <ShoppingBagIcon className="size-4" />
          {open ? say('hideSummary') : say('showSummary')}
          <ChevronDownIcon className={cn('size-4 transition-transform', open && 'rotate-180')} />
        </span>
        <span className="font-medium tabular-nums">{formatMoney(totals.totalCents, currency, language)}</span>
      </button>
      <div
        id="order-summary"
        className={cn(open ? 'mt-4 border-t pt-4' : 'hidden', 'md:mt-0 md:block md:border-0 md:pt-0')}
      >
        {children}
      </div>
    </>
  )
}
