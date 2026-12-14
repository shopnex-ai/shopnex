import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PlusIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { orpc } from '@/lib/orpc'
import type { Product } from './product-detail'

const MAX_OPTIONS = 3
const MAX_VARIANTS = 1000

type Draft = { name: string; values: string[]; typing: string }

const keyOf = (picked: Record<string, string>) =>
  JSON.stringify(Object.entries(picked).sort(([a], [b]) => a.localeCompare(b)))

// Every combination of one value per option, in option order: [{Size: S, Color: Red}, {Size: S, Color: Blue}, …]
function combinations(options: { name: string; values: string[] }[]) {
  let rows: Record<string, string>[] = [{}]
  for (const option of options) {
    rows = rows.flatMap((row) => option.values.map((value) => ({ ...row, [option.name]: value })))
  }
  return rows
}

export function OptionsDialog({
  product,
  open,
  onOpenChange,
}: {
  product: Product
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        {/* Remounts on open, so a cancelled edit never lingers */}
        {open && <OptionsForm product={product} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function OptionsForm({ product, onDone }: { product: Product; onDone: () => void }) {
  const queryClient = useQueryClient()
  const [drafts, setDrafts] = useState<Draft[]>(
    product.options.length
      ? product.options.map((o) => ({ name: o.name, values: o.values, typing: '' }))
      : [{ name: '', values: [], typing: '' }],
  )
  const [error, setError] = useState<string | null>(null)
  const save = useMutation(orpc.admin.products.setVariants.mutationOptions())

  const patch = (index: number, change: Partial<Draft>) =>
    setDrafts((all) => all.map((d, i) => (i === index ? { ...d, ...change } : d)))

  // A value typed but not yet confirmed with Enter still counts when saving
  const addValues = (index: number, text: string) => {
    const incoming = text
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
    const current = drafts[index]!
    const values = [...current.values]
    for (const v of incoming) if (!values.includes(v)) values.push(v)
    patch(index, { values, typing: '' })
  }

  const options = drafts
    .map((d) => {
      const typed = d.typing
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t && !d.values.includes(t))
      return { name: d.name.trim(), values: [...d.values, ...new Set(typed)] }
    })
    .filter((o) => o.name || o.values.length)

  const names = options.map((o) => o.name.toLowerCase())
  const problem = options.some((o) => !o.name)
    ? 'Give every option a name.'
    : options.some((o) => o.values.length === 0)
      ? 'Add at least one value to every option.'
      : new Set(names).size !== names.length
        ? 'Two options have the same name.'
        : null

  const rows = problem ? [] : combinations(options)
  const tooMany = rows.length > MAX_VARIANTS

  // Existing variants keep their price, SKU and stock when their combination survives; new ones copy the first
  // variant's price, so the table never shows a made-up number
  const existing = new Map(product.variants.map((v) => [keyOf(v.options), v]))
  const template = product.variants[0]
  const kept = rows.filter((r) => existing.has(keyOf(r))).length
  // The hidden default variant of a product without options isn't a real variant: its price carries over, no warning
  const removed = product.options.length === 0 ? 0 : product.variants.length - kept
  const added = rows.length - kept

  const onSave = async () => {
    setError(null)
    try {
      await save.mutateAsync({
        id: product.id,
        options,
        variants: rows.map((picked) => {
          const old = existing.get(keyOf(picked))
          const from = old ?? template
          return {
            options: options.length ? picked : undefined,
            priceCents: from?.priceCents ?? 0,
            compareAtPriceCents: old?.compareAtPriceCents ?? null,
            sku: old?.sku ?? null,
            inventoryQuantity: old ? old.inventoryQuantity : null,
            imageUrl: old?.imageUrl ?? null,
          }
        }),
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: orpc.admin.products.get.queryKey({ input: { id: product.id } }) }),
        queryClient.invalidateQueries({ queryKey: orpc.admin.products.list.key() }),
      ])
      toast.success('Options saved')
      onDone()
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not save the options'
      setError(message)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{product.options.length ? 'Edit options' : 'Add options'}</DialogTitle>
        <DialogDescription>
          Options like size or color. Each combination becomes a variant with its own price and stock.
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        {drafts.map((d, index) => (
          <div key={index} className="space-y-2 rounded-lg border p-3">
            <div className="flex items-center gap-2">
              <Input
                aria-label={`Option ${index + 1} name`}
                placeholder="Option name, e.g. Size"
                value={d.name}
                maxLength={60}
                onChange={(e) => patch(index, { name: e.target.value })}
              />
              {drafts.length > 1 || d.name || d.values.length ? (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove option ${index + 1}`}
                  onClick={() =>
                    setDrafts((all) =>
                      all.length > 1 ? all.filter((_, i) => i !== index) : [{ name: '', values: [], typing: '' }],
                    )
                  }
                >
                  <Trash2Icon />
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {d.values.map((value) => (
                <Badge key={value} variant="secondary" className="h-6 gap-1 pr-1">
                  {value}
                  <button
                    type="button"
                    aria-label={`Remove ${value}`}
                    className="rounded-full p-0.5 hover:bg-foreground/10"
                    onClick={() => patch(index, { values: d.values.filter((v) => v !== value) })}
                  >
                    <XIcon />
                  </button>
                </Badge>
              ))}
            </div>
            <Input
              aria-label={`Option ${index + 1} values`}
              placeholder="Add a value and press Enter"
              value={d.typing}
              maxLength={60}
              onChange={(e) => {
                const text = e.target.value
                // A comma confirms the value, like Enter
                if (text.includes(',')) addValues(index, text)
                else patch(index, { typing: text })
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addValues(index, d.typing)
                }
              }}
              onBlur={() => d.typing && addValues(index, d.typing)}
            />
          </div>
        ))}

        {drafts.length < MAX_OPTIONS && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDrafts((all) => [...all, { name: '', values: [], typing: '' }])}
          >
            <PlusIcon /> Add another option
          </Button>
        )}

        <div className="rounded-lg bg-muted/50 p-3 text-sm" aria-live="polite">
          {problem ? (
            <span className="text-muted-foreground">{problem}</span>
          ) : options.length === 0 ? (
            <span className="text-muted-foreground">
              No options: the product has a single variant for its price and stock.
            </span>
          ) : tooMany ? (
            <span className="text-destructive">
              These make {rows.length} variants; a product can have at most {MAX_VARIANTS}.
            </span>
          ) : (
            <span>
              {rows.length} {rows.length === 1 ? 'variant' : 'variants'}
              {added > 0 && ` (${added} new, priced like the first one — edit them afterwards)`}
            </span>
          )}
          {!problem && !tooMany && removed > 0 && (
            <p className="mt-1 text-destructive">
              {removed === 1
                ? '1 existing variant will be deleted with its price and stock, as its combination no longer exists.'
                : `${removed} existing variants will be deleted with their price and stock, as their combinations no longer exist.`}
            </p>
          )}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button onClick={onSave} disabled={!!problem || tooMany || save.isPending}>
          {save.isPending ? 'Saving…' : 'Save options'}
        </Button>
      </DialogFooter>
    </>
  )
}
