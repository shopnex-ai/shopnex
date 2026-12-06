import { XIcon } from 'lucide-react'
import { useState, useTransition, type FormEvent } from 'react'
import { useRouter } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { FieldError } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { formatMoney } from '@/lib/money'
import { applyCode, removeDiscountCode } from './functions'
import { useSay } from './say-context'
import { useCheckoutTotals } from './totals'

// One box for a discount code or a gift card; the server tells which it was. Its own form (forms can't nest). Applied
// codes stay listed so the buyer can remove them; a discount that stopped applying (expired, cart changed…) stays too.
export function CodeForm({ token, current }: { token: string; current: { code: string; applicable: boolean } | null }) {
  const { giftCard, setGiftCard, creditCents, currency } = useCheckoutTotals()
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)
  const [removing, startRemoving] = useTransition()
  const router = useRouter()
  const { language, say } = useSay()

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    setPending(true)
    const code = String(new FormData(form).get('code') ?? '')
    try {
      const result = await applyCode({ data: { token, code, language } })
      setError(result.error)
      if (result.error) return
      form.reset()
      if (result.giftCard) setGiftCard(result.giftCard)
      else router.invalidate()
    } catch (e) {
      setError(e instanceof Error ? e.message : say('code.couldNotApply'))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="space-y-1.5">
      {current && (
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="rounded-md bg-muted px-2 py-1 font-mono font-medium">{current.code}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={removing}
            onClick={() =>
              startRemoving(async () => {
                await removeDiscountCode({ data: token })
                router.invalidate()
              })
            }
          >
            <XIcon />
            {say('code.remove')}
          </Button>
        </div>
      )}
      {current && !current.applicable && <FieldError>{say('code.gone')}</FieldError>}
      {giftCard && (
        <div className="flex items-center justify-between gap-2 text-sm">
          <span>
            <span className="rounded-md bg-muted px-2 py-1 font-mono font-medium">
              {giftCard.code
                .replace(/[^a-z0-9]/gi, '')
                .slice(-4)
                .toUpperCase()}
            </span>
            <span className="ml-2 text-muted-foreground">
              {say('code.balance', { amount: formatMoney(giftCard.balanceCents, currency, language) })}
              {creditCents === 0 ? ` · ${say('code.unusable')}` : ''}
            </span>
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setGiftCard(null)}>
            <XIcon />
            {say('code.remove')}
          </Button>
        </div>
      )}
      <form onSubmit={onSubmit} noValidate className="space-y-1.5">
        <div className="flex gap-2">
          <Input
            name="code"
            placeholder={say('code.placeholder')}
            autoComplete="off"
            aria-label={say('code.placeholder')}
            aria-invalid={error ? true : undefined}
          />
          <Button type="submit" variant="outline" disabled={pending}>
            {pending ? say('code.applying') : say('code.apply')}
          </Button>
        </div>
        {error && <FieldError>{error}</FieldError>}
      </form>
    </div>
  )
}
