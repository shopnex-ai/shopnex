import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PlusIcon, TruckIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { shippingRateInput } from '@shopnex/cart/contract'
import { AddSampleButton } from '@/components/admin/add-sample-button'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { EmptyState } from '@/components/admin/empty-state'
import { DialogDeleteButton } from '@/components/admin/dialog-delete-button'
import { CheckboxField, FormError, MoneyField, TextField, setServerError, useZodForm } from '@/components/admin/form'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldGroup } from '@/components/ui/field'
import { formatMoney } from '@/lib/money'
import { orpc, type Outputs } from '@/lib/orpc'
import { sampleShippingRate } from './samples'

type Rate = Outputs['admin']['shippingRates']['list'][number]

export function ShippingRatesCard({ currency }: { currency: string }) {
  const { data, error, isPending } = useQuery(orpc.admin.shippingRates.list.queryOptions())
  const money = (cents: number) => formatMoney(cents, currency)
  const [editing, setEditing] = useState<Rate | null>(null)

  const col = columnHelper<Rate>()
  const columns = [
    col.accessor('name', {
      header: 'Name',
      cell: ({ row: { original: r } }) => (
        <span className="flex items-center gap-2">
          {r.name}
          {!r.active && <Badge variant="outline">Inactive</Badge>}
        </span>
      ),
    }),
    col.accessor('priceCents', {
      header: 'Price',
      cell: ({ row: { original: r } }) =>
        r.priceCents === 0
          ? 'Free'
          : `${money(r.priceCents)}${r.freeAboveCents != null ? ` · free from ${money(r.freeAboveCents)}` : ''}`,
      meta: { className: 'tabular-nums' },
    }),
  ]

  return (
    <Card>
      <CardHeader>
        <CardTitle>Shipping</CardTitle>
        <CardDescription>
          Rates buyers choose from at checkout, for every address. Without any, orders ship free.
        </CardDescription>
        <CardAction>
          <RateDialog currency={currency} />
        </CardAction>
      </CardHeader>
      <CardContent>
        <DataTable
          columns={columns}
          data={data}
          getRowId={(r) => r.id}
          selectable={false}
          onRowClick={setEditing}
          isPending={isPending}
          error={error}
          empty="No shipping rates — checkout charges no shipping."
          blank={
            <EmptyState
              icon={TruckIcon}
              title="Add a shipping rate"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <RateDialog currency={currency} size="default" />
                  <AddSample />
                </div>
              }
            >
              Without a rate, orders ship free. Add the rates buyers choose from at checkout, or try it with a sample.
            </EmptyState>
          }
        />
        {editing && <RateDialog key={editing.id} rate={editing} currency={currency} onClose={() => setEditing(null)} />}
      </CardContent>
    </Card>
  )
}

// For an empty list: one rate to try checkout with
function AddSample() {
  const add = useMutation(orpc.admin.shippingRates.create.mutationOptions())
  return (
    <AddSampleButton
      icon={TruckIcon}
      label="Add sample rate"
      added="Sample shipping rate added"
      invalidate={orpc.admin.shippingRates.key()}
      onAdd={() => add.mutateAsync(sampleShippingRate)}
    />
  )
}

const empty = { name: '', priceCents: 0, freeAboveCents: null, active: true }

// Create when `rate` is omitted, otherwise edit (or delete) it
function RateDialog({
  rate,
  currency,
  size = 'sm',
  onClose,
}: {
  rate?: Rate
  currency: string
  size?: 'sm' | 'default'
  onClose?: () => void
}) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  // Editing: the list opens it from a row and closes it. Creating: it has its own button
  const editing = Boolean(rate)
  const close = () => (editing ? onClose?.() : setOpen(false))
  const toValues = () =>
    rate
      ? { name: rate.name, priceCents: rate.priceCents, freeAboveCents: rate.freeAboveCents, active: rate.active }
      : empty
  const form = useZodForm(shippingRateInput, { defaultValues: toValues() })
  const create = useMutation(orpc.admin.shippingRates.create.mutationOptions())
  const update = useMutation(orpc.admin.shippingRates.update.mutationOptions())
  const remove = useMutation(orpc.admin.shippingRates.delete.mutationOptions())
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.shippingRates.key() })

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      if (rate) await update.mutateAsync({ id: rate.id, ...values })
      else await create.mutateAsync(values)
      await refresh()
      toast.success(rate ? 'Rate saved' : 'Rate added')
      close()
    } catch (error) {
      setServerError(form, error)
    }
  })

  async function onDelete() {
    try {
      await remove.mutateAsync({ id: rate!.id })
      await refresh()
      toast.success('Rate deleted')
      close()
    } catch (error) {
      setServerError(form, error)
    }
  }

  return (
    <Dialog
      open={editing || open}
      onOpenChange={(next) => {
        if (editing) {
          if (!next) onClose?.()
          return
        }
        setOpen(next)
        if (next) form.reset(toValues())
      }}
    >
      {!rate && (
        <DialogTrigger render={<Button variant="outline" size={size} />}>
          <PlusIcon />
          Add rate
        </DialogTrigger>
      )}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{rate ? 'Edit shipping rate' : 'Add shipping rate'}</DialogTitle>
          <DialogDescription>Buyers see the name and price at checkout.</DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate>
          <FieldGroup>
            <TextField
              control={form.control}
              name="name"
              label="Name"
              placeholder="Standard shipping"
              autoComplete="off"
            />
            <MoneyField
              control={form.control}
              name="priceCents"
              label="Price"
              currency={currency}
              description="0 for free shipping."
            />
            <MoneyField
              control={form.control}
              name="freeAboveCents"
              label="Free from (optional)"
              currency={currency}
              nullable
              description="Orders with at least this subtotal ship free."
            />
            <CheckboxField control={form.control} name="active" label="Offer at checkout" />
            <FormError form={form} />
            <Field orientation="horizontal" className="justify-between">
              {rate ? <DialogDeleteButton onDelete={onDelete} pending={remove.isPending} /> : <span />}
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? 'Saving…' : rate ? 'Save' : 'Add rate'}
              </Button>
            </Field>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  )
}
