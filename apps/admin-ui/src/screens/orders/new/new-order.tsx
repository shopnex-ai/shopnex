import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { SearchIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { PageHeader } from '@/components/admin/page-header'
import { ProductThumb } from '@/components/admin/product-thumb'
import { UnsavedBar } from '@/components/admin/unsaved-bar'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { formatMoney } from '@/lib/money'
import { orpc, type Outputs } from '@/lib/orpc'

type Product = Outputs['admin']['products']['list']['items'][number]
type Customer = Outputs['admin']['customers']['list']['items'][number]

type CustomerChoice =
  { kind: 'existing'; customer: Customer } | { kind: 'new'; email: string; name: string; phone: string } | null

type Line = {
  variantId: string
  title: string
  variantTitle: string | null
  imageUrl: string | null
  priceCents: number
  quantity: number
  // null = stock is not tracked
  stock: number | null
}

// Waits for the typing to pause, so a search isn't sent for every key
function useDebounced(value: string, ms = 250) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return debounced
}

// A staff member's own order: pick who it is for and what they bought. Prices come from the catalog.
export function NewOrder({ currency }: { currency: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [customer, setCustomer] = useState<CustomerChoice>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [discountCode, setDiscountCode] = useState('')
  const [paid, setPaid] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // An old error is about an old order: drop it as soon as anything changes
  useEffect(() => setError(null), [customer, lines, discountCode, paid])

  const create = useMutation(orpc.admin.orders.create.mutationOptions())
  const markAsPaid = useMutation(orpc.admin.orders.markAsPaid.mutationOptions())
  const money = (cents: number) => formatMoney(cents, currency)
  const subtotal = lines.reduce((sum, l) => sum + l.priceCents * l.quantity, 0)

  const addLine = (product: Product, variant: Product['variants'][number]) =>
    setLines((all) => {
      const existing = all.find((l) => l.variantId === variant.id)
      if (existing) return all.map((l) => (l === existing ? { ...l, quantity: Math.min(999, l.quantity + 1) } : l))
      return [
        ...all,
        {
          variantId: variant.id,
          title: product.title,
          variantTitle: product.options.length ? variant.title : null,
          imageUrl: variant.imageUrl ?? product.images[0]?.url ?? null,
          priceCents: variant.priceCents,
          quantity: 1,
          stock: variant.inventoryQuantity,
        },
      ]
    })

  const email = customer?.kind === 'new' ? customer.email.trim() : ''
  const ready =
    lines.length > 0 &&
    customer !== null &&
    (customer.kind === 'existing' || /^\S+@\S+\.\S+$/.test(email)) &&
    lines.every((l) => Number.isInteger(l.quantity) && l.quantity >= 1 && l.quantity <= 999)

  const busy = create.isPending || markAsPaid.isPending
  // The bar shows once there is something to create (it stays until the order is made or discarded)
  const dirty = lines.length > 0 || customer !== null || discountCode !== '' || paid

  const submit = async () => {
    if (!customer || !ready) return
    setError(null)
    let orderId: string | null = null
    try {
      const order = await create.mutateAsync({
        ...(customer.kind === 'existing'
          ? { customerId: customer.customer.id }
          : {
              email,
              name: customer.name.trim() || undefined,
              phone: customer.phone.trim() || undefined,
            }),
        items: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
        discountCode: discountCode.trim() || undefined,
      })
      orderId = order.id
      if (paid) await markAsPaid.mutateAsync({ id: order.id })
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not create the order'
      if (orderId) {
        // The order exists, only marking it paid failed: don't leave the person on a form that would create it twice
        toast.error(`Order created, but it could not be marked as paid: ${message}`)
      } else {
        setError(message)
        return
      }
    }
    await queryClient.invalidateQueries({ queryKey: orpc.admin.orders.key() })
    if (orderId) {
      toast.success('Order created')
      navigate({ to: '/admin/orders/$id', params: { id: orderId } })
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Create order" back={{ to: '/admin/orders', label: 'Orders' }} />
      <UnsavedBar
        dirty={dirty}
        saving={busy}
        saveDisabled={!ready}
        message="New order"
        saveLabel="Create order"
        savingLabel="Creating…"
        onDiscard={() => navigate({ to: '/admin/orders' })}
        onSave={submit}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Products</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <ProductPicker onPick={addLine} currency={currency} />
              {lines.length > 0 && (
                <ul className="divide-y rounded-lg border">
                  {lines.map((line) => (
                    <li key={line.variantId} className="flex items-center gap-3 p-3">
                      <ProductThumb src={line.imageUrl} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{line.title}</p>
                        {line.variantTitle && <p className="text-sm text-muted-foreground">{line.variantTitle}</p>}
                        {line.stock != null && line.quantity > line.stock && (
                          <p className="text-sm text-destructive">Only {line.stock} in stock</p>
                        )}
                      </div>
                      <span className="text-sm text-muted-foreground tabular-nums">{money(line.priceCents)}</span>
                      <Input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={999}
                        aria-label={`Quantity of ${line.title}${line.variantTitle ? `, ${line.variantTitle}` : ''}`}
                        className="w-20 tabular-nums"
                        value={Number.isNaN(line.quantity) ? '' : line.quantity}
                        onChange={(e) =>
                          setLines((all) =>
                            all.map((l) => (l === line ? { ...l, quantity: e.target.valueAsNumber } : l)),
                          )
                        }
                      />
                      <span className="w-24 text-right text-sm font-medium tabular-nums">
                        {Number.isFinite(line.quantity) ? money(line.priceCents * line.quantity) : '—'}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove ${line.title}`}
                        onClick={() => setLines((all) => all.filter((l) => l !== line))}
                      >
                        <Trash2Icon />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Payment</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={paid}
                  onChange={(e) => setPaid(e.target.checked)}
                  className="mt-0.5 size-4 cursor-pointer accent-primary"
                />
                <span>
                  Payment received
                  <span className="block text-muted-foreground">
                    The order is marked as paid. Leave it off to collect the payment later and mark it as paid then.
                  </span>
                </span>
              </label>
              <div className="space-y-1 border-t pt-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span className="tabular-nums">{money(subtotal)}</span>
                </div>
                <p className="text-muted-foreground">
                  Discounts are applied and the total is set when the order is created.
                </p>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Customer</CardTitle>
            </CardHeader>
            <CardContent>
              <CustomerPicker customer={customer} onChange={setCustomer} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Field>
                <FieldLabel htmlFor="order-discount">Discount code</FieldLabel>
                <Input
                  id="order-discount"
                  value={discountCode}
                  maxLength={100}
                  autoComplete="off"
                  onChange={(e) => setDiscountCode(e.target.value)}
                />
              </Field>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}

function ProductPicker({
  onPick,
  currency,
}: {
  onPick: (product: Product, variant: Product['variants'][number]) => void
  currency: string
}) {
  const [text, setText] = useState('')
  const search = useDebounced(text.trim())
  const { data, isFetching } = useQuery({
    ...orpc.admin.products.list.queryOptions({ input: { limit: 8, offset: 0, search: search || undefined } }),
    enabled: search.length > 0,
  })
  const items = search ? (data?.items ?? []) : []
  return (
    <div className="space-y-2">
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Search products"
          placeholder="Search products"
          className="pl-8"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {search && (
        <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border">
          {items.length === 0 && (
            <li className="p-3 text-sm text-muted-foreground">{isFetching ? 'Searching…' : 'No products found.'}</li>
          )}
          {items.map((product) => (
            <li key={product.id} className="p-2">
              <div className="flex items-center gap-3 p-1">
                <ProductThumb src={product.images[0]?.url} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{product.title}</span>
                {product.status !== 'active' && <span className="text-xs text-muted-foreground">{product.status}</span>}
              </div>
              <ul className="ml-[3.25rem] space-y-0.5">
                {product.variants.map((variant) => {
                  const soldOut = variant.inventoryQuantity != null && variant.inventoryQuantity <= 0
                  return (
                    <li key={variant.id}>
                      <button
                        type="button"
                        disabled={soldOut}
                        onClick={() => onPick(product, variant)}
                        className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50 disabled:hover:bg-transparent"
                      >
                        <span>{product.options.length ? variant.title : 'Add to order'}</span>
                        <span className="text-muted-foreground tabular-nums">
                          {soldOut ? 'Sold out' : formatMoney(variant.priceCents, currency)}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function CustomerPicker({ customer, onChange }: { customer: CustomerChoice; onChange: (c: CustomerChoice) => void }) {
  const [text, setText] = useState('')
  const search = useDebounced(text.trim())
  const { data, isFetching } = useQuery({
    ...orpc.admin.customers.list.queryOptions({ input: { limit: 5, offset: 0, search: search || undefined } }),
    enabled: !customer && search.length > 0,
  })

  if (customer?.kind === 'existing') {
    return (
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{customer.customer.name ?? customer.customer.email}</p>
          {customer.customer.name && (
            <p className="truncate text-sm text-muted-foreground">{customer.customer.email}</p>
          )}
        </div>
        <Button variant="ghost" size="icon" aria-label="Change customer" onClick={() => onChange(null)}>
          <XIcon />
        </Button>
      </div>
    )
  }

  if (customer?.kind === 'new') {
    const set = (patch: Partial<typeof customer>) => onChange({ ...customer, ...patch })
    return (
      <div className="space-y-3">
        <Field>
          <FieldLabel htmlFor="new-customer-email">Email</FieldLabel>
          <Input
            id="new-customer-email"
            type="email"
            autoComplete="off"
            value={customer.email}
            onChange={(e) => set({ email: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="new-customer-name">Name</FieldLabel>
          <Input
            id="new-customer-name"
            autoComplete="off"
            value={customer.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="new-customer-phone">Phone</FieldLabel>
          <Input
            id="new-customer-phone"
            type="tel"
            autoComplete="off"
            value={customer.phone}
            onChange={(e) => set({ phone: e.target.value })}
          />
        </Field>
        <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onChange(null)}>
          Search existing customers instead
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div className="relative">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          aria-label="Search customers"
          placeholder="Search customers"
          className="pl-8"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      {search && (
        <ul className="divide-y rounded-lg border">
          {(data?.items ?? []).length === 0 && (
            <li className="p-3 text-sm text-muted-foreground">{isFetching ? 'Searching…' : 'No customers found.'}</li>
          )}
          {(data?.items ?? []).map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => onChange({ kind: 'existing', customer: c })}
                className="w-full px-3 py-2 text-left text-sm hover:bg-muted"
              >
                <span className="block truncate font-medium">{c.name ?? c.email}</span>
                {c.name && <span className="block truncate text-muted-foreground">{c.email}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button
        variant="outline"
        size="sm"
        onClick={() => onChange({ kind: 'new', email: search.includes('@') ? search : '', name: '', phone: '' })}
      >
        New customer
      </Button>
    </div>
  )
}
