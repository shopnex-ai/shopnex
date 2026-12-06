// Translations: one place to translate the shop's products, collections and pages. A language and a kind of record at the top,
// the records on the left with whether each is translated, outdated or missing, and the open record on the right, each field with
// the original beside the translation. The two panes scroll on their own under a fixed toolbar (the layout of the theme editors).
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { CheckIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { sourceDigest } from '@shopnex/languages/contract'
import { PageHeader } from '@/components/admin/page-header'
import { RichTextEditor } from '@/components/admin/rich-text-editor'
import {
  nameOf,
  translatableProductFields,
  useTranslationDrafts,
  type Resource,
  type TranslatableField,
  type TranslationRow,
} from '@/components/admin/translations-card'
import { UnsavedBar } from '@/components/admin/unsaved-bar'
import { Workspace, WorkspaceBody } from '@/components/admin/workspace'
import { CheckoutEditor, checkoutRecords } from './checkout-fields'
import { OriginalBox, TranslationBox } from './text-box'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { client, orpc } from '@/lib/orpc'
import { cn } from '@/lib/utils'

/** What is translated: a kind of record, or the checkout's own texts */
type Kind = Resource | 'checkout'

export interface WorkspaceSearch {
  resource?: Kind
  id?: string
  language?: string
}

type Status = 'translated' | 'outdated' | 'missing'
type Filter = 'all' | Exclude<Status, 'translated'>

interface TranslatableRecord {
  id: string
  title: string
  fields: TranslatableField[]
}

const RESOURCES: { value: Kind; label: string; noun: string }[] = [
  { value: 'product', label: 'Products', noun: 'products' },
  { value: 'collection', label: 'Collections', noun: 'collections' },
  { value: 'page', label: 'Pages', noun: 'pages' },
  { value: 'checkout', label: 'Checkout', noun: 'groups of texts' },
]
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'missing', label: 'Needs translation' },
  { value: 'outdated', label: 'Outdated' },
]
const PAGE_SIZE = 100

const withText = (row: { title: string; description: string | null; descriptionHtml: string | null }) => [
  { key: 'title', label: 'Title', kind: 'text' as const, source: row.title },
  {
    key: 'description',
    label: 'Description',
    kind: 'html' as const,
    source: row.descriptionHtml ?? row.description ?? '',
  },
]

/** Products and collections come page by page, pages all at once */
function useRecords(resource: Kind, search: string, language: string) {
  const products = useInfiniteQuery({
    queryKey: ['translation-records', 'product', search],
    enabled: resource === 'product',
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      client.admin.products.list({ limit: PAGE_SIZE, offset: pageParam, search: search || undefined }),
    getNextPageParam: (last, all) => {
      const loaded = all.reduce((n, p) => n + p.items.length, 0)
      return loaded < last.total ? loaded : undefined
    },
  })
  const collections = useInfiniteQuery({
    queryKey: ['translation-records', 'collection'],
    enabled: resource === 'collection',
    initialPageParam: 0,
    queryFn: ({ pageParam }) => client.admin.collections.list({ limit: PAGE_SIZE, offset: pageParam }),
    // Collections come without a total: another page exists when this one was full
    getNextPageParam: (last, all) => (last.length === PAGE_SIZE ? all.reduce((n, p) => n + p.length, 0) : undefined),
  })
  const pages = useQuery({ ...orpc.admin.pages.list.queryOptions(), enabled: resource === 'page' })

  return useMemo(() => {
    if (resource === 'checkout') {
      const records = checkoutRecords(language)
      return { records, total: records.length, loading: false, error: null, more: undefined }
    }
    const q = search.trim().toLowerCase()
    const match = (r: TranslatableRecord) => resource === 'product' || !q || r.title.toLowerCase().includes(q)
    if (resource === 'product') {
      const rows = (products.data?.pages ?? []).flatMap((p) => p.items)
      return {
        records: rows.map((r): TranslatableRecord => ({
          id: r.id,
          title: r.title,
          fields: translatableProductFields(r),
        })),
        total: products.data?.pages[0]?.total ?? 0,
        loading: products.isPending,
        error: products.error,
        more: products.hasNextPage ? () => void products.fetchNextPage() : undefined,
      }
    }
    if (resource === 'collection') {
      const rows = (collections.data?.pages ?? []).flat()
      const records = rows
        .map((r): TranslatableRecord => ({ id: r.id, title: r.title, fields: withText(r) }))
        .filter(match)
      return {
        records,
        total: rows.length,
        loading: collections.isPending,
        error: collections.error,
        more: collections.hasNextPage ? () => void collections.fetchNextPage() : undefined,
      }
    }
    const records = (pages.data ?? [])
      .map((r): TranslatableRecord => ({
        id: r.id,
        title: r.title,
        fields: [
          { key: 'title', label: 'Title', kind: 'text', source: r.title },
          { key: 'body', label: 'Content', kind: 'html', source: r.bodyHtml },
        ],
      }))
      .filter(match)
    return { records, total: pages.data?.length ?? 0, loading: pages.isPending, error: pages.error, more: undefined }
  }, [resource, search, language, products, collections, pages])
}

/** Translated when every field that has text has a translation of that text; outdated when one was made from older text */
function statusOfRecord(record: TranslatableRecord, digests: Map<string, string>): Status {
  let missing = false
  let outdated = false
  for (const field of record.fields) {
    if (!field.source.trim()) continue
    const digest = digests.get(`${record.id}:${field.key}`)
    if (digest === undefined) missing = true
    else if (digest !== sourceDigest(field.source)) outdated = true
  }
  return outdated ? 'outdated' : missing ? 'missing' : 'translated'
}

function StatusBadge({ status, checkout }: { status: Status; checkout?: boolean }) {
  // The checkout always has text of its own: a group is either the shop's wording or ours
  if (checkout) {
    return status === 'translated' ? (
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        <CheckIcon className="size-3" /> Reworded
      </span>
    ) : (
      <span className="text-xs text-muted-foreground">Our text</span>
    )
  }
  if (status === 'translated') {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
        <CheckIcon className="size-3" /> Translated
      </span>
    )
  }
  return (
    <Badge variant={status === 'outdated' ? 'secondary' : 'outline'}>
      {status === 'outdated' ? 'Outdated' : 'Needs translation'}
    </Badge>
  )
}

export function TranslationWorkspace({
  search,
  onChange,
}: {
  search: WorkspaceSearch
  onChange: (patch: Partial<WorkspaceSearch>) => void
}) {
  const languages = useQuery(orpc.admin.languages.list.queryOptions())
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')

  const published = languages.data?.languages ?? []
  // A shop with no other language has the checkout to reword in its own
  const resource = search.resource ?? (languages.data && published.length === 0 ? 'checkout' : 'product')
  // The checkout can be reworded in the shop's own language too; records are only translated into the others
  const choices = resource === 'checkout' && languages.data ? [languages.data.default, ...published] : published
  const language = search.language && choices.includes(search.language) ? search.language : choices[0]

  const records = useRecords(resource, query, language ?? 'en')
  const texts = useQuery({
    ...orpc.admin.languages.checkoutTexts.list.queryOptions({ input: { language: language ?? 'en' } }),
    enabled: resource === 'checkout' && !!language,
  })
  const savedTexts = useMemo(() => Object.fromEntries((texts.data ?? []).map((t) => [t.key, t.value])), [texts.data])
  const statuses = useQuery({
    ...orpc.admin.languages.translations.status.queryOptions({
      input: { resource: resource === 'checkout' ? 'product' : resource, language: language ?? 'en' },
    }),
    enabled: !!language && resource !== 'checkout',
  })
  const digests = useMemo(
    () => new Map((statuses.data ?? []).map((r) => [`${r.resourceId}:${r.field}`, r.sourceDigest])),
    [statuses.data],
  )
  const withStatus = useMemo(
    () =>
      records.records.map((record) => ({
        record,
        status:
          resource === 'checkout'
            ? record.fields.some((f) => savedTexts[f.key])
              ? ('translated' as const)
              : ('missing' as const)
            : statusOfRecord(record, digests),
      })),
    [records.records, digests, resource, savedTexts],
  )
  const shown = withStatus.filter((r) => resource === 'checkout' || filter === 'all' || r.status === filter)
  const open = shown.find((r) => r.record.id === search.id) ?? shown[0]
  const noun = RESOURCES.find((r) => r.value === resource)?.noun ?? 'items'

  return (
    <Workspace>
      <PageHeader title="Translations" />

      {languages.isPending ? (
        <Skeleton className="m-4 h-24" />
      ) : languages.error ? (
        <p className="p-4 text-sm text-destructive">{languages.error.message}</p>
      ) : !language ? (
        <div className="m-4 max-w-xl space-y-2 text-sm text-muted-foreground">
          <p>You have not published another language yet.</p>
          <p>
            <Link to="/admin/translations" search={{ resource: 'checkout' }} className="underline">
              Reword the checkout in your own language
            </Link>
          </p>
          <p>
            <Link to="/admin/settings/languages" className="underline">
              Add a language in Settings → Languages
            </Link>{' '}
            and come back here to translate your products, collections and pages into it.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 border-b px-4 py-2 sm:flex sm:flex-wrap sm:items-center">
            <Select
              items={choices.map((code) => ({ value: code, label: nameOf(code) }))}
              value={language}
              onValueChange={(value) => onChange({ language: value ?? undefined, id: undefined })}
            >
              <SelectTrigger className="col-span-2 w-full sm:w-52" aria-label="Language to translate into">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {choices.map((code) => (
                  <SelectItem key={code} value={code}>
                    {nameOf(code)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              items={RESOURCES}
              value={resource}
              onValueChange={(value) => onChange({ resource: (value as Kind | null) ?? 'product', id: undefined })}
            >
              <SelectTrigger className="w-full sm:w-40" aria-label="Kind of record">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RESOURCES.map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {resource !== 'checkout' && (
              <Select
                items={FILTERS}
                value={filter}
                onValueChange={(value) => setFilter((value as Filter | null) ?? 'all')}
              >
                <SelectTrigger className="w-full sm:w-44" aria-label="Show">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {FILTERS.map((f) => (
                    <SelectItem key={f.value} value={f.value}>
                      {f.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by title"
              aria-label="Search by title"
              className="col-span-2 w-full sm:ml-auto sm:w-56"
            />
          </div>

          <WorkspaceBody className="flex-col md:flex-row">
            {/* On a phone the list sits above the record instead of beside it */}
            <aside className="flex h-52 w-full shrink-0 flex-col border-b md:h-auto md:w-80 md:border-r md:border-b-0">
              <p className="px-4 py-3 text-sm text-muted-foreground">
                {records.loading ? 'Loading…' : `${String(shown.length)} of ${String(records.total)} ${noun}`}
              </p>
              <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-3 pb-3">
                {records.error && <li className="p-2 text-sm text-destructive">{records.error.message}</li>}
                {shown.map(({ record, status }) => (
                  <li key={record.id}>
                    <button
                      type="button"
                      onClick={() => onChange({ id: record.id })}
                      aria-current={open?.record.id === record.id}
                      className={cn(
                        'flex w-full flex-col items-start gap-1 rounded-md px-3 py-2 text-left text-sm hover:bg-muted/60',
                        open?.record.id === record.id && 'bg-muted',
                      )}
                    >
                      <span className="line-clamp-2 font-medium">{record.title || 'Untitled'}</span>
                      <StatusBadge status={status} checkout={resource === 'checkout'} />
                    </button>
                  </li>
                ))}
                {!records.loading && shown.length === 0 && (
                  <li className="p-2 text-sm text-muted-foreground">Nothing matches.</li>
                )}
                {records.more && (
                  <li className="pt-2">
                    <Button type="button" variant="outline" size="sm" className="w-full" onClick={records.more}>
                      Load more
                    </Button>
                  </li>
                )}
              </ul>
            </aside>

            <section className="min-h-0 min-w-0 flex-1 overflow-y-auto">
              {open && resource === 'checkout' ? (
                <CheckoutEditor
                  key={`${open.record.id}:${language}`}
                  record={open.record}
                  language={language}
                  saved={savedTexts}
                />
              ) : open ? (
                <RecordEditor
                  key={`${resource}:${open.record.id}:${language}`}
                  resource={resource as Resource}
                  record={open.record}
                  language={language}
                />
              ) : (
                !records.loading && (
                  <p className="p-6 text-sm text-muted-foreground">Choose something on the left to translate.</p>
                )
              )}
            </section>
          </WorkspaceBody>
        </>
      )}
    </Workspace>
  )
}

function RecordEditor({
  resource,
  record,
  language,
}: {
  resource: Resource
  record: TranslatableRecord
  language: string
}) {
  const queryClient = useQueryClient()
  const rows = useQuery(
    orpc.admin.languages.translations.list.queryOptions({ input: { resource, resourceId: record.id, language } }),
  )
  if (rows.isPending) return <Skeleton className="m-6 h-64" />
  if (rows.error) return <p className="p-6 text-sm text-destructive">{rows.error.message}</p>
  return (
    <RecordFields
      resource={resource}
      record={record}
      language={language}
      saved={Object.fromEntries(rows.data.map((r) => [r.field, r]))}
      onSaved={() => queryClient.invalidateQueries({ queryKey: orpc.admin.languages.translations.key() })}
    />
  )
}

function RecordFields({
  resource,
  record,
  language,
  saved,
  onSaved,
}: {
  resource: Resource
  record: TranslatableRecord
  language: string
  saved: Record<string, TranslationRow>
  onSaved: () => Promise<unknown>
}) {
  const t = useTranslationDrafts({ resource, resourceId: record.id, language, fields: record.fields, saved, onSaved })
  // Fields of one group (a product's options) get a card of their own
  const groups = [...new Set(record.fields.map((f) => f.group ?? ''))]

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div className="flex items-center gap-3">
        <h2 className="min-w-0 flex-1 truncate text-lg font-semibold">{record.title || 'Untitled'}</h2>
        {t.anyOutdated && (
          <Button type="button" variant="outline" size="sm" disabled={t.saving} onClick={() => t.save(true)}>
            Mark as up to date
          </Button>
        )}
      </div>

      <UnsavedBar dirty={t.dirty} saving={t.saving} onDiscard={t.discard} onSave={() => t.save(false)} />

      {groups.map((group) => (
        <Card key={group}>
          {group && (
            <CardHeader>
              <CardTitle>{group}</CardTitle>
              <CardDescription>Names and values shoppers pick from. Variants are made of them.</CardDescription>
            </CardHeader>
          )}
          <CardContent>
            <div className="mb-3 hidden gap-4 text-xs font-medium text-muted-foreground lg:grid lg:grid-cols-2">
              <span>Original</span>
              <span>{nameOf(language)}</span>
            </div>
            <FieldGroup>
              {record.fields
                .filter((f) => (f.group ?? '') === group)
                .map((field) => {
                  const id = `workspace-${field.key}`
                  return (
                    <Field key={field.key}>
                      <div className="flex items-center gap-2">
                        <FieldLabel htmlFor={id}>{field.label}</FieldLabel>
                        {t.isOutdated(field) && <Badge variant="outline">Outdated</Badge>}
                        {/* The original's headings, paragraphs and bullets to overwrite one by one, in the same order */}
                        {field.kind === 'html' && field.source.trim() && !(t.drafts[field.key] ?? '').trim() && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="ml-auto"
                            onClick={() => t.setDraft(field.key, field.source)}
                          >
                            Copy original
                          </Button>
                        )}
                      </div>
                      <div
                        className="grid gap-3 lg:grid-cols-2 lg:gap-4"
                        // The original and the translation scroll together, so a line stays level with its translation
                        onScrollCapture={(e) => {
                          const scrolled = e.target as HTMLElement
                          if (!scrolled.classList.contains('ProseMirror')) return
                          for (const other of e.currentTarget.querySelectorAll<HTMLElement>('.ProseMirror')) {
                            if (other !== scrolled) other.scrollTop = scrolled.scrollTop
                          }
                        }}
                      >
                        {field.kind === 'html' && field.source.trim() ? (
                          <RichTextEditor value={field.source} onChange={() => undefined} readOnly grow />
                        ) : (
                          <OriginalBox value={field.source} empty="Nothing to translate yet" />
                        )}
                        {field.kind === 'html' ? (
                          <RichTextEditor
                            key={t.version}
                            id={id}
                            value={t.drafts[field.key] ?? ''}
                            onChange={(html) => t.setDraft(field.key, html)}
                            grow
                          />
                        ) : (
                          <TranslationBox
                            id={id}
                            value={t.drafts[field.key] ?? ''}
                            onChange={(value) => t.setDraft(field.key, value)}
                          />
                        )}
                      </div>
                    </Field>
                  )
                })}
            </FieldGroup>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}
