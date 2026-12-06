// Settings → Policies: refund, privacy, terms, shipping and contact policies, written by the storefront from the shop's own
// settings. Nothing to set up; this screen is for the two facts they can't know (the support email and the return window),
// for switching one off, and for seeing which ones the shop replaced with a page of its own.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { POLICIES } from '@shopnex/content/contract'
import { shopInput } from '@shopnex/tenancy/contract'
import { FormError, IntegerField, TextField, setServerError, useZodForm } from '@/components/admin/form'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc, type Outputs } from '@/lib/orpc'

type Shop = Outputs['admin']['shop']['get']

const policiesInput = shopInput.pick({ supportEmail: true, returnWindowDays: true, hiddenPolicies: true })
const toValues = (shop: Shop) => ({
  supportEmail: shop.supportEmail,
  returnWindowDays: shop.returnWindowDays,
  hiddenPolicies: shop.hiddenPolicies,
})

export function PoliciesCard() {
  const shop = useQuery(orpc.admin.shop.get.queryOptions())
  const pages = useQuery(orpc.admin.pages.list.queryOptions())
  return (
    <Card>
      <CardHeader>
        <CardTitle>Store policies</CardTitle>
        <CardDescription>
          Your storefront publishes these for you, written from your shop settings, and keeps them up to date as you
          change them. They are linked in the footer. To write one yourself, create a page with the same address under
          Online store → Pages. The texts are a starting point, not legal advice: read them, and add anything your
          business needs.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {shop.data && pages.data ? (
          <PoliciesForm key={shop.data.id} shop={shop.data} pages={pages.data} />
        ) : shop.error || pages.error ? (
          <p className="text-sm text-destructive">{(shop.error ?? pages.error)?.message}</p>
        ) : (
          <Skeleton className="h-64 w-full" />
        )}
      </CardContent>
    </Card>
  )
}

function PoliciesForm({ shop, pages }: { shop: Shop; pages: Outputs['admin']['pages']['list'] }) {
  const queryClient = useQueryClient()
  const form = useZodForm(policiesInput, { defaultValues: toValues(shop) })
  const update = useMutation(orpc.admin.shop.update.mutationOptions())
  const hidden = form.watch('hiddenPolicies')

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const saved = await update.mutateAsync(values)
      queryClient.setQueryData(orpc.admin.shop.get.queryKey(), saved)
      form.reset(toValues(saved))
      toast.success('Policies saved')
    } catch (error) {
      setServerError(form, error)
    }
  })

  const { isSubmitting, isDirty } = form.formState
  return (
    <form onSubmit={onSubmit} noValidate>
      <FieldGroup>
        <ul className="divide-y rounded-md border">
          {POLICIES.map(({ handle, title, aliases }) => {
            const own = pages.find((p) => p.handle === handle || (aliases as readonly string[]).includes(p.handle))
            const off = hidden.includes(handle)
            return (
              <li key={handle} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                <input
                  type="checkbox"
                  id={`policy-${handle}`}
                  className="size-4 accent-brand"
                  checked={!off}
                  disabled={Boolean(own)}
                  onChange={(e) =>
                    form.setValue(
                      'hiddenPolicies',
                      e.target.checked ? hidden.filter((h) => h !== handle) : [...hidden, handle],
                      { shouldDirty: true },
                    )
                  }
                />
                <label htmlFor={`policy-${handle}`} className="flex-1 font-medium">
                  {title}
                  <span className="ml-2 font-normal text-muted-foreground">/pages/{handle}</span>
                </label>
                {own ? (
                  <>
                    <Badge variant="outline">Your page</Badge>
                    <Link
                      to="/admin/online-store/pages/$id"
                      params={{ id: own.id }}
                      className="text-muted-foreground hover:underline"
                    >
                      Edit
                    </Link>
                  </>
                ) : off ? (
                  <Badge variant="outline">Off</Badge>
                ) : (
                  <Badge>Automatic</Badge>
                )}
                {shop.storefrontUrl && !off && (
                  <a
                    href={`${shop.storefrontUrl.replace(/\/$/, '')}/pages/${handle}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-muted-foreground hover:underline"
                  >
                    View
                  </a>
                )}
              </li>
            )
          })}
        </ul>
        <TextField
          control={form.control}
          name="supportEmail"
          label="Support email"
          nullable
          placeholder="help@example.com"
          description="Printed in the refund, privacy, shipping, terms and contact policies. Left out when empty."
          autoComplete="off"
        />
        <IntegerField
          control={form.control}
          name="returnWindowDays"
          label="Return window (days)"
          nullable
          min={1}
          placeholder="14"
          description="How long customers have to return an item. Leave empty and the refund policy promises no window. The address and VAT number come from General → Business details."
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
