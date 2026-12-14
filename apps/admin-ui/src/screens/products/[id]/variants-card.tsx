import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ImageIcon, ImagePlusIcon, PlusIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { useController, type Control } from 'react-hook-form'
import { toast } from 'sonner'
import type { z } from 'zod'
import { variantInput } from '@shopnex/catalog/contract'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { FormError, IntegerField, MoneyField, TextField, setServerError, useZodForm } from '@/components/admin/form'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { cn } from 'cn'
import { formatMoney } from '@/lib/money'
import { client, orpc } from '@/lib/orpc'
import { OptionsDialog } from './options-dialog'
import type { Product } from './product-detail'

type Variant = Product['variants'][number]

const IMAGE_TYPES = 'image/jpeg,image/png,image/gif,image/webp,image/avif'

const variantForm = variantInput.pick({
  priceCents: true,
  compareAtPriceCents: true,
  sku: true,
  inventoryQuantity: true,
  imageUrl: true,
})

// A product without options has one hidden default variant: show it as "Pricing & inventory"
const isDefaultOnly = (p: Product) => p.options.length === 0

export function VariantsCard({ product, currency }: { product: Product; currency: string }) {
  const [editing, setEditing] = useState<Variant | null>(null)
  const [editingOptions, setEditingOptions] = useState(false)
  const queryClient = useQueryClient()
  const setVariants = useMutation(orpc.admin.products.setVariants.mutationOptions())
  const productKey = orpc.admin.products.get.queryKey({ input: { id: product.id } })

  // Variants are replaced as a whole: send the ones that stay. Option values no remaining variant uses go too,
  // so deleting every "Blue" also removes Blue from the option. Called once per 100 rows, each from the latest state.
  const deleteVariants = async (ids: string[]) => {
    const current = queryClient.getQueryData<Product>(productKey) ?? product
    const keep = current.variants.filter((v) => !ids.includes(v.id))
    if (keep.length === 0) {
      throw new Error('A product needs at least one variant. To sell it without variants, remove its options instead.')
    }
    const saved = await setVariants.mutateAsync({
      id: product.id,
      options: current.options.map((o) => ({
        name: o.name,
        values: o.values.filter((value) => keep.some((v) => v.options[o.name] === value)),
      })),
      variants: keep.map((v) => ({
        options: v.options,
        priceCents: v.priceCents,
        compareAtPriceCents: v.compareAtPriceCents,
        sku: v.sku,
        inventoryQuantity: v.inventoryQuantity,
        imageUrl: v.imageUrl,
      })),
    })
    queryClient.setQueryData(productKey, saved)
  }
  const money = (cents: number | null) => (cents == null ? '—' : formatMoney(cents, currency))

  const col = columnHelper<Variant>()
  const columns = [
    ...(isDefaultOnly(product)
      ? []
      : [
          col.accessor('title', {
            header: 'Variant',
            cell: (c) => (
              <span className="flex items-center gap-2">
                <VariantThumb url={c.row.original.imageUrl} />
                {c.getValue()}
              </span>
            ),
          }),
        ]),
    col.accessor('priceCents', {
      header: 'Price',
      cell: (c) => money(c.getValue()),
      meta: { className: 'tabular-nums' },
    }),
    col.accessor('compareAtPriceCents', {
      header: 'Compare-at',
      cell: (c) => <span className="text-muted-foreground">{money(c.getValue())}</span>,
      meta: { className: 'tabular-nums' },
    }),
    col.accessor('sku', { header: 'SKU', cell: (c) => c.getValue() ?? '—' }),
    col.accessor('inventoryQuantity', {
      header: 'Available',
      cell: (c) => {
        const qty = c.getValue()
        if (qty == null) return <span className="text-muted-foreground">Not tracked</span>
        return <span className={qty <= 0 ? 'text-destructive' : undefined}>{qty}</span>
      },
      meta: { className: 'text-right tabular-nums' },
    }),
  ]

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {isDefaultOnly(product) ? 'Pricing & inventory' : `Variants (${product.variants.length})`}
        </CardTitle>
        <CardAction>
          <Button variant="outline" size="sm" onClick={() => setEditingOptions(true)}>
            {isDefaultOnly(product) ? (
              <>
                <PlusIcon /> Add options
              </>
            ) : (
              'Edit options'
            )}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <DataTable
          columns={columns}
          data={product.variants}
          getRowId={(v) => v.id}
          onRowClick={setEditing}
          // A product without options has one variant, which can't be deleted
          bulkDelete={
            isDefaultOnly(product)
              ? undefined
              : { entity: 'variant', remove: deleteVariants, invalidate: orpc.admin.products.key() }
          }
          empty="No variants."
        />
      </CardContent>
      <OptionsDialog product={product} open={editingOptions} onOpenChange={setEditingOptions} />
      <Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent>
          {editing && (
            <>
              <DialogHeader>
                <DialogTitle>{isDefaultOnly(product) ? 'Pricing & inventory' : editing.title}</DialogTitle>
                <DialogDescription>{product.title}</DialogDescription>
              </DialogHeader>
              <VariantForm
                key={editing.id}
                productId={product.id}
                images={product.images}
                variant={editing}
                currency={currency}
                onSaved={() => setEditing(null)}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  )
}

function VariantForm({
  productId,
  images,
  variant,
  currency,
  onSaved,
}: {
  productId: string
  images: Product['images']
  variant: Variant
  currency: string
  onSaved: () => void
}) {
  const queryClient = useQueryClient()
  const form = useZodForm(variantForm, {
    defaultValues: {
      priceCents: variant.priceCents,
      compareAtPriceCents: variant.compareAtPriceCents,
      sku: variant.sku,
      inventoryQuantity: variant.inventoryQuantity,
      imageUrl: variant.imageUrl,
    },
  })
  const update = useMutation(orpc.admin.products.updateVariant.mutationOptions())

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await update.mutateAsync({ variantId: variant.id, ...values })
      // Price changes also move the product's price range: refresh the product and the list
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.admin.products.get.queryKey({ input: { id: productId } }) }),
        queryClient.invalidateQueries({ queryKey: orpc.admin.products.list.key() }),
      ])
      toast.success('Variant saved')
      onSaved()
    } catch (error) {
      setServerError(form, error, { CONFLICT: 'sku' })
    }
  })

  const { isSubmitting, isDirty } = form.formState

  return (
    <form onSubmit={onSubmit} noValidate>
      <FieldGroup>
        <div className="grid grid-cols-2 gap-4">
          <MoneyField control={form.control} name="priceCents" label="Price" currency={currency} />
          <MoneyField
            control={form.control}
            name="compareAtPriceCents"
            label="Compare-at price"
            currency={currency}
            nullable
          />
        </div>
        <TextField control={form.control} name="sku" label="SKU" nullable autoComplete="off" />
        <IntegerField
          control={form.control}
          name="inventoryQuantity"
          label="Available"
          nullable
          min={0}
          placeholder="Not tracked"
          description="Leave empty to sell without tracking stock."
        />
        <VariantImagePicker control={form.control} productId={productId} images={images} />
        <FormError form={form} />
        <Field orientation="horizontal" className="justify-end">
          <Button type="submit" disabled={isSubmitting || !isDirty}>
            {isSubmitting ? 'Saving…' : 'Save'}
          </Button>
        </Field>
      </FieldGroup>
    </form>
  )
}

// Picks one of the product's images for the variant, or uploads a new one (it joins the product's media too).
// "Default" (nothing picked) falls back to the product's first image on the storefront.
function VariantImagePicker({
  control,
  productId,
  images,
}: {
  control: Control<z.input<typeof variantForm>>
  productId: string
  images: Product['images']
}) {
  const queryClient = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const update = useMutation(orpc.admin.products.update.mutationOptions())
  const { field } = useController({ control, name: 'imageUrl' })
  const value = field.value ?? null
  // The image was removed from the product after it was picked: say so, saving with "Default" clears it
  const stale = value !== null && !images.some((i) => i.url === value)
  // "Default" is the product's first image, so it is shown once, as that tile, and left out of the list after it
  const [first, ...others] = images
  const isDefault = value === null || value === first?.url
  const productKey = orpc.admin.products.get.queryKey({ input: { id: productId } })

  const upload = async (file: File) => {
    setUploading(true)
    try {
      const saved = await client.admin.files.upload({ file })
      // Latest images from the cache, so this doesn't overwrite a change made meanwhile
      const current = (queryClient.getQueryData<Product>(productKey)?.images ?? images).map(({ url, alt }) => ({
        url,
        alt,
      }))
      const product = await update.mutateAsync({
        id: productId,
        images: [...current, { url: saved.url, alt: saved.alt }],
      })
      queryClient.setQueryData(productKey, product)
      await queryClient.invalidateQueries({ queryKey: orpc.admin.products.list.key() })
      field.onChange(saved.url)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not add the image')
    } finally {
      setUploading(false)
    }
  }

  const tile = 'flex size-14 flex-col items-center justify-center gap-0.5 rounded-md border text-[11px] leading-tight'
  return (
    <Field>
      <FieldLabel>Image</FieldLabel>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Variant image">
        <button
          type="button"
          role="radio"
          aria-checked={isDefault}
          aria-label="Default: the product's first image"
          onClick={() => field.onChange(null)}
          className={cn(
            'relative size-14 overflow-hidden rounded-md border',
            !first && 'flex flex-col items-center justify-center gap-0.5 text-[11px] text-muted-foreground',
            isDefault && 'ring-2 ring-primary',
          )}
        >
          {first ? (
            <>
              <img src={first.url} alt="" className="size-full object-cover" />
              <span className="absolute inset-x-0 bottom-0 bg-background/80 py-0.5 text-center text-[10px] leading-tight">
                Default
              </span>
            </>
          ) : (
            <>
              <ImageIcon className="size-4" />
              Default
            </>
          )}
        </button>
        {others.map((image) => (
          <button
            key={image.id}
            type="button"
            role="radio"
            aria-checked={value === image.url}
            aria-label={image.alt || 'Product image'}
            onClick={() => field.onChange(image.url)}
            className={cn('size-14 overflow-hidden rounded-md border', value === image.url && 'ring-2 ring-primary')}
          >
            <img src={image.url} alt="" className="size-full object-cover" />
          </button>
        ))}
        <button
          type="button"
          disabled={uploading}
          onClick={() => input.current?.click()}
          className={cn(tile, 'border-dashed bg-muted/30 text-muted-foreground hover:border-foreground/40')}
        >
          <ImagePlusIcon className="size-4" />
          {uploading ? 'Adding…' : 'Add'}
        </button>
        <input
          ref={input}
          type="file"
          accept={IMAGE_TYPES}
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void upload(file)
            e.target.value = ''
          }}
        />
      </div>
      <FieldDescription>
        Shown when a customer picks this variant. “Default” uses the product’s first image; “Add” uploads a new one to
        the product.
      </FieldDescription>
      {stale && (
        <p className="text-sm text-muted-foreground">
          The picked image was removed from the product. Choose another or Default.
        </p>
      )}
    </Field>
  )
}

// The variant's image in the table. Without one it is an empty dashed slot (the storefront falls back to the product's
// first image); the row opens the variant, where the image is picked.
function VariantThumb({ url }: { url: string | null }) {
  return (
    <span
      className={cn(
        'flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-md border text-muted-foreground',
        !url && 'border-dashed bg-muted/30',
      )}
    >
      {url ? <img src={url} alt="" className="size-full object-cover" /> : <ImagePlusIcon className="size-4" />}
    </span>
  )
}
