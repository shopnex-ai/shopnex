// Settings → Checkout text: the shop's own wording of the hosted checkout, per language (its own or a published one). Each text
// shows what the checkout says by itself (as the placeholder) and the shop's wording over it; an empty box brings ours back.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { bundledCheckoutText, checkoutKeys, type CheckoutKey } from '@/screens/checkout/i18n'
import { languageOptions } from '@/lib/languages'
import { client, orpc } from '@/lib/orpc'

const nameOf = (code: string) => languageOptions(code).find((o) => o.value === code)?.label ?? code

// The checkout's texts are grouped by where they appear (the first word of the key)
const GROUPS: Record<string, string> = {
  form: 'The form',
  validation: 'Messages under a field',
  code: 'Discount code and gift card',
  confirmation: 'After the order',
  offsite: 'Paying on the next page',
}
const groupOf = (key: string) => (key.includes('.') ? key.split('.')[0]! : '')
const GROUP_TITLES = [...Object.keys(GROUPS), '']
const titleOf = (group: string) => GROUPS[group] ?? 'The page and the order summary'

export function CheckoutTextCard() {
  const languages = useQuery(orpc.admin.languages.list.queryOptions())
  const [chosen, setChosen] = useState<string>()
  const all = languages.data ? [languages.data.default, ...languages.data.languages] : []
  const language = chosen && all.includes(chosen) ? chosen : all[0]

  return (
    <Card>
      <CardHeader>
        <CardTitle>Checkout text</CardTitle>
        <CardDescription>
          Reword what buyers read on the checkout page, in each language. A text you leave empty keeps the
          checkout&apos;s own. Keep placeholders such as {'{{ name }}'} where they are: they are filled in for each
          order.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {languages.isPending ? (
          <Skeleton className="h-24" />
        ) : languages.error ? (
          <p className="text-sm text-destructive">{languages.error.message}</p>
        ) : (
          language && (
            <>
              <Field className="max-w-xs">
                <FieldLabel htmlFor="checkout-text-language">Language</FieldLabel>
                <Select
                  items={all.map((code) => ({ value: code, label: nameOf(code) }))}
                  value={language}
                  onValueChange={(value) => setChosen(value ?? undefined)}
                >
                  <SelectTrigger id="checkout-text-language">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {all.map((code) => (
                      <SelectItem key={code} value={code}>
                        {nameOf(code)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Texts key={language} language={language} />
            </>
          )
        )}
      </CardContent>
    </Card>
  )
}

function Texts({ language }: { language: string }) {
  const queryClient = useQueryClient()
  const saved = useQuery(orpc.admin.languages.checkoutTexts.list.queryOptions({ input: { language } }))
  const stored = useMemo(() => Object.fromEntries((saved.data ?? []).map((r) => [r.key, r.value])), [saved.data])
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)

  if (saved.isPending) return <Skeleton className="h-64" />
  if (saved.error) return <p className="text-sm text-destructive">{saved.error.message}</p>

  const valueOf = (key: string) => drafts[key] ?? stored[key] ?? ''
  const changed = checkoutKeys.filter((key) => key in drafts && drafts[key]!.trim() !== (stored[key] ?? ''))

  async function save() {
    setSaving(true)
    try {
      await Promise.all(
        changed.map((key) => client.admin.languages.checkoutTexts.set({ language, key, value: drafts[key]! })),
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
    <div className="space-y-6">
      {changed.length > 0 && (
        <div className="sticky top-2 z-10 flex items-center justify-between gap-3 rounded-xl bg-card/95 px-4 py-2 shadow-flyout backdrop-blur">
          <span className="text-sm font-medium">Unsaved changes</span>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setDrafts({})}>
              Discard
            </Button>
            <Button type="button" size="sm" disabled={saving} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </div>
      )}
      {GROUP_TITLES.map((group) => {
        const keys = checkoutKeys.filter((key) => groupOf(key) === group)
        return (
          keys.length > 0 && (
            <section key={group || 'general'} className="space-y-3">
              <h3 className="text-sm font-medium">{titleOf(group)}</h3>
              <FieldGroup>
                {keys.map((key) => (
                  <TextField
                    key={key}
                    textKey={key}
                    language={language}
                    value={valueOf(key)}
                    onChange={(value) => setDrafts((d) => ({ ...d, [key]: value }))}
                  />
                ))}
              </FieldGroup>
            </section>
          )
        )
      })}
    </div>
  )
}

function TextField({
  textKey,
  language,
  value,
  onChange,
}: {
  textKey: CheckoutKey
  language: string
  value: string
  onChange: (value: string) => void
}) {
  const own = bundledCheckoutText(language, textKey)
  const id = `checkout-text-${textKey}`
  // The label is the English sentence, so the merchant knows which one this is whatever the language
  return (
    <Field>
      <FieldLabel htmlFor={id} title={textKey} className="font-normal text-muted-foreground">
        {bundledCheckoutText('en', textKey)}
      </FieldLabel>
      <Input id={id} value={value} placeholder={own} onChange={(e) => onChange(e.target.value)} maxLength={1000} />
    </Field>
  )
}
