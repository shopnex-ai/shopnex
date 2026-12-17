import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronLeftIcon, CopyIcon, ShoppingBagIcon } from 'lucide-react'
import { toast } from 'sonner'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { EmptyState } from '@/components/admin/empty-state'
import { useListParams } from '@/components/admin/list-params'
import { PageHeader } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatDateTime } from '@/lib/format'
import { formatMoney } from '@/lib/money'
import { orpc, type Outputs } from '@/lib/orpc'

type Checkout = Outputs['admin']['abandonedCheckouts']['list']['items'][number]

const col = columnHelper<Checkout>()
const columns = [
  col.accessor('email', { header: 'Customer', cell: (c) => c.getValue() ?? '—' }),
  col.accessor('items', {
    header: 'Items',
    cell: ({ row: { original: c } }) => {
      const count = c.items.reduce((sum, i) => sum + i.quantity, 0)
      const first = c.items[0]?.title
      return first ? `${first}${c.items.length > 1 ? ` and ${c.items.length - 1} more` : ''} (${count})` : '—'
    },
  }),
  col.accessor('subtotalCents', {
    header: 'Total',
    cell: (c) => formatMoney(c.getValue(), c.row.original.currency),
    meta: { className: 'text-right tabular-nums' },
  }),
  col.accessor('abandonedAt', {
    header: 'Abandoned',
    cell: (c) => (c.getValue() ? formatDateTime(c.getValue()!) : '—'),
    meta: { className: 'tabular-nums' },
  }),
  col.accessor('recovered', {
    header: 'Status',
    cell: (c) =>
      c.getValue() ? <Badge variant="secondary">Recovered</Badge> : <Badge variant="outline">Not recovered</Badge>,
  }),
  col.display({
    id: 'link',
    header: '',
    cell: ({ row: { original: c } }) =>
      c.recovered ? null : (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Copy recovery link"
          onClick={async () => {
            await navigator.clipboard.writeText(c.recoveryUrl)
            toast.success('Recovery link copied')
          }}
        >
          <CopyIcon />
        </Button>
      ),
  }),
]

// `recovered` is true once the buyer ordered after being announced
const VIEWS: { key: string; label: string; recovered?: boolean; empty: string }[] = [
  { key: '', label: 'All', empty: 'No abandoned checkouts yet.' },
  { key: 'open', label: 'Not recovered', recovered: false, empty: 'Nothing waiting to be recovered.' },
  { key: 'recovered', label: 'Recovered', recovered: true, empty: 'No recovered checkouts yet.' },
]

export function AbandonedCheckoutList() {
  const { page, pageSize, range, setPage, filter, setFilter } = useListParams()
  const view = VIEWS.find((v) => v.key === filter('view')) ?? VIEWS[0]!
  const { data, error, isPending } = useQuery({
    ...orpc.admin.abandonedCheckouts.list.queryOptions({ input: { ...range, recovered: view.recovered } }),
    placeholderData: keepPreviousData,
  })

  return (
    <div className="space-y-4">
      <PageHeader
        title="Abandoned checkouts"
        actions={
          <Button variant="outline" render={<Link to="/admin/orders" />}>
            <ChevronLeftIcon /> Orders
          </Button>
        }
      />
      <p className="text-sm text-muted-foreground">
        Buyers who left their email at checkout and did not order within the abandoned cart delay (Settings →
        Notifications). Apps get the same data from the <code>checkout.abandoned</code> webhook.
      </p>
      <div className="flex flex-wrap gap-1" role="group" aria-label="Abandoned checkout views">
        {VIEWS.map((v) => (
          <Button
            key={v.key || 'all'}
            size="sm"
            variant={v === view ? 'secondary' : 'ghost'}
            aria-pressed={v === view}
            onClick={() => setFilter('view', v.key)}
          >
            {v.label}
          </Button>
        ))}
      </div>
      <DataTable
        columns={columns}
        data={data?.items}
        getRowId={(c) => c.id}
        selectable={false}
        isPending={isPending}
        error={error}
        empty={view.empty}
        blank={
          view.key ? undefined : (
            <EmptyState icon={ShoppingBagIcon} title="No abandoned checkouts yet">
              When a buyer leaves their email at checkout and does not order, the checkout shows up here. Turn on
              abandoned cart emails in Settings → Notifications.
            </EmptyState>
          )
        }
        pagination={{ page, pageSize, total: data?.total, onPageChange: setPage }}
      />
    </div>
  )
}
