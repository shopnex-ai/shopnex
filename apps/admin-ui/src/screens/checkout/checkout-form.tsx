import { PlusIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { useController, useWatch } from 'react-hook-form'
import { FormError, REQUIRED_MARK, TextareaField, TextField, useZodForm } from '@/components/admin/form'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'
import { formatMoney } from '@/lib/money'
import { buyerIn, postalCodeRequired, regionRequired, type FieldRules } from './buyer-schema'
import {
  findPickupPoints,
  placeOrder,
  quoteRates,
  resolveAddress,
  saveReminderContact,
  suggestAddresses,
  type CheckoutFields,
} from './functions'
import type { PickupPoint } from '@shopnex/marketplace-sdk/shipping'
import { useSay } from './say-context'
import { useCheckoutTotals } from './totals'

export type ShippingRateView = {
  id: string
  title: string
  priceCents: number
  freeAboveCents: number | null
  /** A carrier service's note, e.g. "2-5 days" */
  description?: string | null
  /** The buyer must choose a pickup point for this rate */
  pickupPoint?: boolean
}

export type CheckoutOptionsView = {
  /** The shop has carrier services: its live rates are asked for once the address is known */
  liveRates: boolean
  shippingRates: ShippingRateView[]
  paymentMethods: { id: string; name: string; additionalDetails: string | null; offsite: boolean }[]
  /** The shop's rules for the buyer's phone, company and second address line */
  fields: FieldRules
}

type Suggestion = Awaited<ReturnType<typeof suggestAddresses>>[number]

export function CheckoutForm({
  token,
  currency,
  options,
  defaultCountry,
  countries,
  offerReminder,
  addressSuggestions,
}: {
  token: string
  currency: string
  /** The shop sends abandoned cart emails: show the checkbox that asks for one */
  offerReminder: boolean
  /** The shop has an address suggestion provider switched on */
  addressSuggestions: boolean
  options: CheckoutOptionsView
  defaultCountry: string
  countries: { value: string; label: string }[]
}) {
  const { language, say } = useSay()
  // The server's schema, so the browser rejects exactly what `placeOrder` would. Values stay the raw strings typed
  const buyer = useMemo(() => buyerIn(say, options.fields), [say, options.fields])
  const form = useZodForm(buyer, {
    mode: 'onTouched',
    defaultValues: {
      email: '',
      firstName: '',
      lastName: '',
      company: '',
      address1: '',
      address2: '',
      city: '',
      province: '',
      countryCode: defaultCountry,
      zip: '',
      phone: '',
      shippingRateId: options.shippingRates[0]?.id ?? '',
      pickupPoint: '',
      paymentMethodId: options.paymentMethods[0]?.id ?? '',
      note: '',
    },
  })
  const { control, formState } = form
  const [rates, setRates] = useState(options.shippingRates)
  const [ratesPending, setRatesPending] = useState(false)
  // A quote for the address has come back (empty or not): no rates then means none for this address
  const [quoted, setQuoted] = useState(false)
  const latestQuote = useRef(0)
  // Optional fields stay behind a link until the buyer wants them, and appear in the order they are opened
  const [opened, setOpened] = useState<string[]>([])
  const [rateId = '', methodId = '', country = defaultCountry, province = '', pickupPoint = ''] = useWatch({
    control,
    name: ['shippingRateId', 'paymentMethodId', 'countryCode', 'province', 'pickupPoint'],
  })
  // Tax follows the address as it's typed, and the order summary beside the form follows the totals
  const { setCountry, setProvince, setShippingCents, giftCard } = useCheckoutTotals()
  useEffect(() => setCountry(country), [country, setCountry])
  useEffect(() => setProvince(province), [province, setProvince])
  const money = (cents: number) => formatMoney(cents, currency, language)
  const method = options.paymentMethods.find((m) => m.id === methodId)
  const shippingCents = rates.find((r) => r.id === rateId)?.priceCents ?? (options.liveRates ? null : 0)
  useEffect(() => setShippingCents(shippingCents), [shippingCents, setShippingCents])
  const countryField = useController({ control, name: 'countryCode' })
  const rate = rates.find((r) => r.id === rateId)
  // A point belongs to one carrier's rate: choosing another rate forgets it
  const setRateId = (id: string) => {
    if (id !== form.getValues('shippingRateId')) form.setValue('pickupPoint', '')
    form.setValue('shippingRateId', id)
  }
  const setMethodId = (id: string) => form.setValue('paymentMethodId', id)

  // Address suggestions: asked while the buyer types in the address field (not when a pick or an autofill sets it),
  // only the newest answer counts, and a pick fills street, postal code and city (and country when it is offered)
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const typed = useRef(false)
  const latestSuggest = useRef(0)
  const address1 = useWatch({ control, name: 'address1' }) ?? ''
  useEffect(() => {
    if (!addressSuggestions || !typed.current) return
    const ask = ++latestSuggest.current
    const timer = setTimeout(() => {
      suggestAddresses({ data: { token, query: address1, countryCode: country } })
        .then((found) => ask === latestSuggest.current && setSuggestions(found))
        .catch(() => ask === latestSuggest.current && setSuggestions([]))
    }, 350)
    return () => clearTimeout(timer)
  }, [addressSuggestions, address1, country, token])
  async function pickSuggestion(pick: Suggestion) {
    typed.current = false
    latestSuggest.current++
    setSuggestions([])
    const address = pick.address ?? (await resolveAddress({ data: { token, id: pick.id } }))
    if (!address) return
    const set = (name: 'address1' | 'zip' | 'city' | 'province', value: string) =>
      form.setValue(name, value, { shouldDirty: true, shouldValidate: true })
    if (countries.some((c) => c.value === address.countryCode)) form.setValue('countryCode', address.countryCode)
    set('address1', address.address1)
    set('zip', address.zip)
    set('city', address.city)
    if (address.province) set('province', address.province)
    void refreshRates()
  }

  // Carrier services quote for the address, so ask again when it changes (flat rates come back unchanged).
  // Only the newest answer counts: the buyer may keep typing.
  async function refreshRates() {
    if (!options.liveRates) return
    const values = form.getValues()
    const text = (value: string | undefined) => value?.trim() || undefined
    const countryCode = text(values.countryCode)
    if (!countryCode || !text(values.address1) || !text(values.city)) return
    const quote = ++latestQuote.current
    setRatesPending(true)
    try {
      const next = await quoteRates({
        data: {
          token,
          address: {
            countryCode,
            province: text(values.province),
            city: text(values.city),
            zip: text(values.zip),
            address1: text(values.address1),
          },
        },
      })
      if (quote !== latestQuote.current || !next) return
      setRates(next)
      setQuoted(true)
      // Keep the buyer's choice while it is still offered
      if (!next.some((r) => r.id === form.getValues('shippingRateId'))) setRateId(next[0]?.id ?? '')
      else if (!next.find((r) => r.id === form.getValues('shippingRateId'))?.pickupPoint)
        form.setValue('pickupPoint', '')
    } catch {
      // The shipping methods already shown stay: the order is checked again when it is placed
    } finally {
      if (quote === latestQuote.current) setRatesPending(false)
    }
  }

  // The email is kept with the cart when the shop sends cart reminders (the hint under the field says so)
  function saveContact() {
    if (!offerReminder) return
    const email = form.getValues('email').trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return
    void saveReminderContact({ data: { token, email } }).catch(() => {
      // A reminder is a nicety: never get in the way of the order
    })
  }

  // Shipping is offered but none chosen (carriers still waiting for an address): the schema can't know
  const needsRate = rates.length > 0 || options.liveRates
  const onSubmit = form.handleSubmit(async () => {
    if (needsRate && !form.getValues('shippingRateId')) {
      form.setError('root', {
        message: ratesPending
          ? say('form.stillGetting')
          : rates.length === 0 && quoted
            ? say('form.cantShip')
            : say('form.chooseMethod'),
      })
      return
    }
    if (rate?.pickupPoint && !form.getValues('pickupPoint')) {
      form.setError('root', { message: say('pickup.choose') })
      return
    }
    try {
      // The raw strings: the server parses them with the same schema
      const result = await placeOrder({
        data: { token, values: form.getValues() as CheckoutFields, giftCardCode: giftCard?.code, language },
      })
      if (result.redirectTo) {
        window.location.assign(result.redirectTo)
        return
      }
      // Refused by the server: its messages go on the fields they belong to
      for (const [name, message] of Object.entries(result.fieldErrors ?? {}))
        form.setError(name as keyof typeof buyer.shape, { message })
      form.setError('root', { message: result.error ?? say('form.couldNotPlace') })
    } catch (error) {
      form.setError('root', { message: error instanceof Error ? error.message : say('form.couldNotPlace') })
    }
  })

  const isOpen = (name: string) => opened.includes(name)
  const optionalFields = (items: OptionalField[]) =>
    opened.map((name) => {
      const item = items.find((i) => i.name === name)
      return (
        item && <TextField key={name} control={control} name={item.name} label={item.label} autoFocus {...item.props} />
      )
    })
  const addLinks = (items: { name: string; label: string }[]) => {
    const closed = items.filter((i) => !isOpen(i.name))
    if (closed.length === 0) return null
    return (
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {closed.map((i) => (
          <AddLink key={i.name} label={i.label} onClick={() => setOpened((o) => [...o, i.name])} />
        ))}
      </div>
    )
  }

  const label = formState.isSubmitting
    ? say('form.placing')
    : method?.offsite
      ? say('form.continueToPayment')
      : say('form.placeOrder')

  // The shop decides for each one: hidden (not asked), optional (behind "+ Add") or required (always shown)
  const extraAddressFields: OptionalField[] = [
    { name: 'address2', label: say('form.address2'), props: { autoComplete: 'address-line2' } },
    { name: 'company', label: say('form.company'), props: { autoComplete: 'organization' } },
    { name: 'phone', label: say('form.phone'), props: { type: 'tel', autoComplete: 'tel' } },
  ]
  const optionalAddressFields = extraAddressFields.filter((f) => options.fields[f.name] === 'optional')
  const requiredAddressFields = extraAddressFields.filter((f) => options.fields[f.name] === 'required')

  return (
    <form
      onSubmit={onSubmit}
      onBlurCapture={(e) => {
        const name = (e.target as unknown as { name?: string }).name ?? ''
        if (['address1', 'city', 'zip', 'province'].includes(name)) void refreshRates()
        if (name === 'email') saveContact()
      }}
      noValidate
      className="space-y-8"
    >
      <FieldSet>
        <FieldLegend>{say('form.contact')}</FieldLegend>
        <FieldGroup>
          <TextField
            control={control}
            name="email"
            label={say('form.email')}
            type="email"
            autoComplete="email"
            required
            hint={offerReminder ? say('form.emailHint') : undefined}
          />
        </FieldGroup>
      </FieldSet>

      <FieldSet>
        <FieldLegend>{say('form.shippingAddress')}</FieldLegend>
        <FieldGroup>
          <Field data-invalid={countryField.fieldState.error ? true : undefined}>
            <FieldLabel htmlFor="countryCode" className={REQUIRED_MARK}>
              {say('form.country')}
            </FieldLabel>
            <select
              id="countryCode"
              name={countryField.field.name}
              ref={countryField.field.ref}
              value={countryField.field.value}
              autoComplete="country"
              onBlur={countryField.field.onBlur}
              onChange={(e) => {
                countryField.field.onChange(e.target.value)
                // What was typed for the old country may not fit the new one
                for (const name of ['zip', 'province'] as const) if (form.getValues(name)) void form.trigger(name)
                void refreshRates()
              }}
              className="h-9 w-full rounded-md border bg-background px-2.5 text-sm"
            >
              {countries.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <FieldError errors={[countryField.fieldState.error]} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField control={control} name="firstName" label={say('form.firstName')} autoComplete="given-name" />
            <TextField
              control={control}
              name="lastName"
              label={say('form.lastName')}
              autoComplete="family-name"
              required
            />
          </div>
          <div
            className="relative"
            onInput={() => (typed.current = true)}
            onKeyDown={(e) => e.key === 'Escape' && setSuggestions([])}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setSuggestions([])
            }}
          >
            <TextField
              control={control}
              name="address1"
              label={say('form.address')}
              autoComplete="address-line1"
              required
            />
            {suggestions.length > 0 && (
              <ul
                role="listbox"
                className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md"
              >
                {suggestions.map((item) => (
                  <li key={item.id} role="option" aria-selected={false}>
                    <button
                      type="button"
                      className="w-full px-3 py-2 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void pickSuggestion(item)}
                    >
                      {item.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField
              control={control}
              name="zip"
              label={say('form.postalCode')}
              required={postalCodeRequired(country)}
              autoComplete="postal-code"
            />
            <TextField control={control} name="city" label={say('form.city')} autoComplete="address-level2" required />
            <TextField
              control={control}
              name="province"
              label={say('form.state')}
              required={regionRequired(country)}
              autoComplete="address-level1"
            />
          </div>
          {requiredAddressFields.map((item) => (
            <TextField key={item.name} control={control} name={item.name} label={item.label} required {...item.props} />
          ))}
          {optionalFields(optionalAddressFields)}
          {addLinks(optionalAddressFields)}
        </FieldGroup>
      </FieldSet>

      {(rates.length > 0 || options.liveRates) && (
        <FieldSet>
          <FieldLegend>{say('form.shippingMethod')}</FieldLegend>
          {rates.length === 0 && (
            <FieldDescription>
              {ratesPending ? say('form.gettingRates') : quoted ? say('form.cantShip') : say('form.seeMethods')}
            </FieldDescription>
          )}
          <Choices
            name="shippingRateId"
            value={rateId}
            onChange={setRateId}
            choices={rates.map((r) => ({
              id: r.id,
              label: r.title,
              aside: r.priceCents === 0 ? say('free') : money(r.priceCents),
              hint:
                r.freeAboveCents != null && r.priceCents > 0
                  ? say('form.freeFrom', { amount: money(r.freeAboveCents) })
                  : (r.description ?? undefined),
            }))}
          />
          {rate?.pickupPoint && (
            <PickupPointPicker
              key={rate.id}
              token={token}
              rateId={rate.id}
              near={() => {
                const v = form.getValues()
                return { countryCode: v.countryCode, zip: v.zip, city: v.city, address1: v.address1 }
              }}
              value={pickupPoint}
              onChange={(json) => {
                form.setValue('pickupPoint', json)
                form.clearErrors('root')
              }}
            />
          )}
        </FieldSet>
      )}

      <FieldSet>
        <FieldLegend>{say('form.payment')}</FieldLegend>
        <FieldDescription>{method?.offsite ? say('form.payOnNextPage') : say('form.payInstructions')}</FieldDescription>
        <Choices
          name="paymentMethodId"
          value={methodId}
          onChange={setMethodId}
          choices={options.paymentMethods.map((m) => ({ id: m.id, label: m.name }))}
        />
        {method?.additionalDetails && (
          <p className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm text-muted-foreground">
            {method.additionalDetails}
          </p>
        )}
        <FieldError errors={[formState.errors.paymentMethodId]} />
      </FieldSet>

      {isOpen('note') ? (
        <TextareaField control={control} name="note" label={say('form.note')} rows={2} autoFocus />
      ) : (
        addLinks([{ name: 'note', label: say('form.note') }])
      )}

      <div className="space-y-3">
        <FormError form={form} />
        <Button
          data-ph-capture="place-order"
          type="submit"
          size="lg"
          className="w-full"
          disabled={formState.isSubmitting}
        >
          {label}
        </Button>
      </div>
    </form>
  )
}

// Where the parcel can be collected, for a carrier rate that needs a pickup point. Searches near the address typed
// above as soon as it shows, then near the postal code or city the buyer asks for. The choice is kept as the point's
// JSON in the form; the server checks it again.
function PickupPointPicker({
  token,
  rateId,
  near,
  value,
  onChange,
}: {
  token: string
  rateId: string
  near: () => { countryCode: string; zip?: string; city?: string; address1?: string }
  value: string
  onChange: (json: string) => void
}) {
  const { language, say } = useSay()
  const [query, setQuery] = useState(() => near().zip || near().city || '')
  const [points, setPoints] = useState<PickupPoint[]>([])
  const [state, setState] = useState<'idle' | 'searching' | 'done'>('idle')
  const latest = useRef(0)
  const chosen = useMemo(() => {
    try {
      return value ? (JSON.parse(value) as PickupPoint) : null
    } catch {
      return null
    }
  }, [value])

  async function search(text: string) {
    const place = near()
    if (!place.countryCode) return
    const term = text.trim()
    // Digits (and the letters some countries use) look like a postal code; anything else is a city
    const isZip = /\d/.test(term)
    const ask = ++latest.current
    setState('searching')
    try {
      const found = await findPickupPoints({
        data: {
          token,
          rateId,
          near: term
            ? { countryCode: place.countryCode, ...(isZip ? { zip: term } : { city: term }) }
            : { countryCode: place.countryCode, zip: place.zip, city: place.city, address1: place.address1 },
        },
      })
      if (ask !== latest.current) return
      setPoints(found ?? [])
    } catch {
      if (ask === latest.current) setPoints([])
    } finally {
      if (ask === latest.current) setState('done')
    }
  }

  // First search: near the address already typed
  useEffect(() => {
    void search(query)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rateId])

  const distance = (m: number) =>
    m >= 1000
      ? `${new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(m / 1000)} km`
      : `${Math.round(m)} m`

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div>
        <p className="text-sm font-medium">{say('pickup.title')}</p>
        <p className="text-xs text-muted-foreground">{say('pickup.hint')}</p>
      </div>
      <div className="flex gap-2">
        <input
          aria-label={say('pickup.near')}
          placeholder={say('pickup.near')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void search(query)
            }
          }}
          className="h-9 min-w-0 flex-1 rounded-md border bg-background px-2.5 text-sm"
        />
        <Button type="button" variant="outline" onClick={() => void search(query)} disabled={state === 'searching'}>
          {say('pickup.search')}
        </Button>
      </div>
      {state === 'searching' && <p className="text-sm text-muted-foreground">{say('pickup.searching')}</p>}
      {state === 'done' && points.length === 0 && <p className="text-sm text-muted-foreground">{say('pickup.none')}</p>}
      {points.length > 0 && (
        <div
          className="max-h-80 divide-y overflow-y-auto rounded-md border"
          role="radiogroup"
          aria-label={say('pickup.title')}
        >
          {points.map((p) => (
            <PickupPointRow
              key={p.id}
              point={p}
              checked={chosen?.id === p.id}
              distance={p.distanceMeters != null ? say('pickup.away', { distance: distance(p.distanceMeters) }) : null}
              onChoose={() => onChange(JSON.stringify(p))}
            />
          ))}
        </div>
      )}
      {chosen && !points.some((p) => p.id === chosen.id) && (
        <p className="text-sm">
          <span className="font-medium">{chosen.name}</span>, {chosen.address1},{' '}
          {[chosen.zip, chosen.city].filter(Boolean).join(' ')}
        </p>
      )}
    </div>
  )
}

// One pickup point in the list: name, address and distance, with the opening hours and a map link behind "Details"
// (a list of ten points is long on a phone). The details button sits outside the label so opening it doesn't choose the point.
function PickupPointRow({
  point: p,
  checked,
  distance,
  onChoose,
}: {
  point: PickupPoint
  checked: boolean
  distance: string | null
  onChoose: () => void
}) {
  const { say } = useSay()
  const [open, setOpen] = useState(false)
  const hasMap = typeof p.latitude === 'number' && typeof p.longitude === 'number'
  const hasDetails = Boolean(p.openingHours) || hasMap
  const detailsId = `pickup-details-${p.id}`
  return (
    <div className="p-3 text-sm has-checked:bg-muted/60">
      <div className="flex gap-3">
        <label className="flex min-w-0 flex-1 cursor-pointer gap-3">
          <input
            type="radio"
            name="pickupPointChoice"
            checked={checked}
            onChange={onChoose}
            className="mt-0.5 size-4 accent-primary"
          />
          <span className="min-w-0 flex-1">
            <span className="font-medium">{p.name}</span>
            <span className="block text-muted-foreground">
              {[p.address1, [p.zip, p.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')}
            </span>
          </span>
        </label>
        {distance && <span className="whitespace-nowrap text-xs text-muted-foreground">{distance}</span>}
      </div>
      {hasDetails && (
        <div className="pl-7">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen((o) => !o)}
            className="mt-1 text-xs font-medium text-muted-foreground underline-offset-2 hover:underline"
          >
            {open ? say('pickup.hideDetails') : say('pickup.details')}
          </button>
          {open && (
            <div id={detailsId} className="mt-1 space-y-1 text-xs text-muted-foreground">
              {p.openingHours && <p>{p.openingHours}</p>}
              {hasMap && (
                <a
                  href={`https://www.openstreetmap.org/?mlat=${String(p.latitude)}&mlon=${String(p.longitude)}#map=17/${String(p.latitude)}/${String(p.longitude)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-block font-medium text-foreground underline underline-offset-2"
                >
                  {say('pickup.viewMap')}
                </a>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

type OptionalField = {
  name: 'address2' | 'company' | 'phone'
  label: string
  props?: Pick<ComponentProps<'input'>, 'type' | 'autoComplete'>
}

function AddLink({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <PlusIcon className="size-3.5" />
      {label}
    </button>
  )
}

// Radio list styled as selectable rows. A lone choice is just shown: nothing to pick.
function Choices({
  name,
  value,
  onChange,
  choices,
}: {
  name: string
  value: string
  onChange: (id: string) => void
  choices: { id: string; label: string; aside?: string; hint?: string }[]
}) {
  const single = choices.length === 1
  return (
    <div className="divide-y rounded-lg border">
      {choices.map((c) => (
        <label
          key={c.id}
          className={`flex items-center gap-3 p-3 text-sm has-checked:bg-muted/60 ${single ? '' : 'cursor-pointer'}`}
        >
          {!single && (
            <input
              type="radio"
              name={name}
              value={c.id}
              checked={value === c.id}
              onChange={() => onChange(c.id)}
              className="size-4 accent-primary"
            />
          )}
          <span className="flex-1">
            {c.label}
            {c.hint && <span className="block text-xs text-muted-foreground">{c.hint}</span>}
          </span>
          {c.aside && <span className="tabular-nums">{c.aside}</span>}
        </label>
      ))}
    </div>
  )
}
