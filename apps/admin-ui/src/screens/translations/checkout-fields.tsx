// The hosted checkout's own texts, in the translation workspace as a kind of its own ("Checkout"): each group of texts is a record,
// our text is on the left (what the checkout says by itself in that language) and the shop's wording on the right. An empty box
// leaves ours, so only what the shop rewords is stored.
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { UnsavedBar } from '@/components/admin/unsaved-bar'
import { nameOf, type TranslatableField } from '@/components/admin/translations-card'
import { Card, CardContent } from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { OriginalBox, TranslationBox } from './text-box'
import { bundledCheckoutText, checkoutKeys } from '@/screens/checkout/i18n'
import { client, orpc } from '@/lib/orpc'

// The checkout's texts are grouped by where they appear (the first word of the key); the rest are the page itself
const GROUPS: [id: string, title: string][] = [
  ['general', 'The page and the order summary'],
  ['form', 'The form'],
  ['validation', 'Messages under a field'],
  ['code', 'Discount code and gift card'],
  ['confirmation', 'After the order'],
  ['offsite', 'Paying on the next page'],
]
const groupOf = (key: string) => {
  const first = key.split('.')[0]!
  return key.includes('.') && GROUPS.some(([id]) => id === first) ? first : 'general'
}

/** form.placeOrder → Place order, hideSummary → Hide summary */
const inWords = (key: string) => {
  const words = key
    .split('.')
    .pop()!
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The groups as records of the workspace; a field's `source` is our text in the language */
export function checkoutRecords(language: string) {
  return GROUPS.map(([id, title]) => ({
    id,
    title,
    fields: checkoutKeys
      .filter((key) => groupOf(key) === id)
      .map((key): TranslatableField => ({
        key,
        // The English sentence says which text this is; in English that is the box beside it, so the key in words does
        label: language === 'en' ? inWords(key) : bundledCheckoutText('en', key),
        kind: 'text',
        source: bundledCheckoutText(language, key),
      })),
  })).filter((record) => record.fields.length > 0)
}

export function CheckoutEditor({
  record,
  language,
  saved,
}: {
  record: { id: string; title: string; fields: TranslatableField[] }
  language: string
  /** The shop's wording in this language, by key */
  saved: Record<string, string>
}) {
  const queryClient = useQueryClient()
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const valueOf = (key: string) => drafts[key] ?? saved[key] ?? ''
  const changed = record.fields.filter((f) => f.key in drafts && drafts[f.key]!.trim() !== (saved[f.key] ?? ''))

  async function save() {
    setSaving(true)
    try {
      await Promise.all(
        changed.map((f) => client.admin.languages.checkoutTexts.set({ language, key: f.key, value: drafts[f.key]! })),
      )
      await queryClient.invalidateQueries({ queryKey: orpc.admin.languages.checkoutTexts.key() })
      setDrafts({})
      toast.success('Checkout text saved')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h2 className="text-lg font-semibold">{record.title}</h2>
        <p className="text-sm text-muted-foreground">
          What buyers read on the checkout. Leave a text empty to keep ours. Keep placeholders such as {'{{ name }}'}{' '}
          where they are: they are filled in for each order.
        </p>
      </div>
      <UnsavedBar
        dirty={changed.length > 0}
        saving={saving}
        onDiscard={() => setDrafts({})}
        onSave={() => void save()}
      />
      <Card>
        <CardContent>
          <div className="mb-3 hidden gap-4 text-xs font-medium text-muted-foreground lg:grid lg:grid-cols-2">
            <span>Ours</span>
            <span>{nameOf(language)}</span>
          </div>
          <FieldGroup>
            {record.fields.map((field) => {
              const id = `checkout-text-${field.key}`
              return (
                <Field key={field.key}>
                  <FieldLabel htmlFor={id} className="font-normal text-muted-foreground">
                    {field.label}
                  </FieldLabel>
                  <div className="grid gap-3 lg:grid-cols-2 lg:gap-4">
                    <OriginalBox value={field.source} />
                    <TranslationBox
                      id={id}
                      value={valueOf(field.key)}
                      placeholder="Same as ours"
                      onChange={(value) => setDrafts((d) => ({ ...d, [field.key]: value }))}
                    />
                  </div>
                </Field>
              )
            })}
          </FieldGroup>
        </CardContent>
      </Card>
    </div>
  )
}
