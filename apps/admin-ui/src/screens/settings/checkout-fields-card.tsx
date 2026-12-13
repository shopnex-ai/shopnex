// Settings → General → Checkout fields: whether the hosted checkout asks for the buyer's phone, company and second
// address line, and whether it needs them (Shopify: Settings → Checkout → Customer information). Required is enforced
// by the server too, so orders placed through the Storefront API follow the same rules.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { shopInput } from '@shopnex/tenancy/contract'
import { FormError, SelectField, setServerError, useZodForm } from '@/components/admin/form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc, type Outputs } from '@/lib/orpc'

type Shop = Outputs['admin']['shop']['get']

const fieldsInput = shopInput.pick({ checkoutPhone: true, checkoutCompany: true, checkoutAddress2: true })
const toFields = (shop: Shop) => ({
  checkoutPhone: shop.checkoutPhone,
  checkoutCompany: shop.checkoutCompany,
  checkoutAddress2: shop.checkoutAddress2,
})

const RULES = [
  { value: 'hidden', label: 'Hidden' },
  { value: 'optional', label: 'Optional' },
  { value: 'required', label: 'Required' },
] as const

export function CheckoutFieldsCard() {
  const shop = useQuery(orpc.admin.shop.get.queryOptions())
  return (
    <Card>
      <CardHeader>
        <CardTitle>Checkout fields</CardTitle>
        <CardDescription>
          Which details checkout asks for besides the address. Optional ones sit behind an “Add” link; required ones are
          always shown and an order can’t be placed without them.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {shop.data ? (
          <CheckoutFieldsForm key={shop.data.id} shop={shop.data} />
        ) : shop.error ? (
          <p className="text-sm text-destructive">{shop.error.message}</p>
        ) : (
          <Skeleton className="h-32 w-full" />
        )}
      </CardContent>
    </Card>
  )
}

function CheckoutFieldsForm({ shop }: { shop: Shop }) {
  const queryClient = useQueryClient()
  const form = useZodForm(fieldsInput, { defaultValues: toFields(shop) })
  const update = useMutation(orpc.admin.shop.update.mutationOptions())

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const saved = await update.mutateAsync(values)
      queryClient.setQueryData(orpc.admin.shop.get.queryKey(), saved)
      form.reset(toFields(saved))
      toast.success('Checkout fields saved')
    } catch (error) {
      setServerError(form, error)
    }
  })

  const { isSubmitting, isDirty } = form.formState
  return (
    <form onSubmit={onSubmit} noValidate>
      <FieldGroup>
        <SelectField
          control={form.control}
          name="checkoutPhone"
          label="Phone number"
          description="Required is useful when your carriers text the buyer (pickup points, delivery slots)."
          options={RULES}
        />
        <SelectField control={form.control} name="checkoutCompany" label="Company name" options={RULES} />
        <SelectField
          control={form.control}
          name="checkoutAddress2"
          label="Address line 2 (apartment, suite, etc.)"
          options={RULES}
        />
        <FormError form={form} />
        {isDirty && (
          <Field orientation="horizontal" className="justify-end">
            <Button type="button" variant="ghost" disabled={isSubmitting} onClick={() => form.reset()}>
              Discard
            </Button>
            <Button type="submit" variant="outline" disabled={isSubmitting}>
              {isSubmitting ? 'Saving…' : 'Save'}
            </Button>
          </Field>
        )}
      </FieldGroup>
    </form>
  )
}
