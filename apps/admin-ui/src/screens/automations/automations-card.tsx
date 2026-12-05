// The list of automations and the log of each one's runs. An automation is drawn and edited in the flow editor (flow-editor.tsx).
import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { PlusIcon } from 'lucide-react'
import { allSteps } from '@shopnex/automations/steps'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { formatDateTime } from '@/lib/format'
import { orpc, type Outputs } from '@/lib/orpc'
import { topicLabel, waitText } from './flow-model'

type Automation = Outputs['admin']['automations']['list'][number]
type Run = Outputs['admin']['automations']['runs']['items'][number]

const describe = (s: Automation['steps'][number]) =>
  s.type === 'wait'
    ? `Wait ${waitText(s.minutes)}`
    : s.type === 'send_email'
      ? 'Email'
      : s.type === 'set_field'
        ? 'Set field'
        : s.type === 'branch'
          ? 'If / else'
          : 'Request'

const col = columnHelper<Automation>()
const columns = [
  col.accessor('name', {
    header: 'Automation',
    cell: ({ row: { original: a } }) => (
      <div className="min-w-0">
        <Link to="/admin/automations/$id" params={{ id: a.id }} className="block truncate font-medium hover:underline">
          {a.name}
        </Link>
        <div className="truncate text-xs text-muted-foreground">
          When {topicLabel(a.trigger).toLowerCase()}
          {a.conditions.length > 0 && ` and ${a.conditions.length} condition${a.conditions.length === 1 ? '' : 's'}`}
          {' → '}
          {a.steps.map(describe).join(' → ')}
        </div>
      </div>
    ),
    meta: { className: 'max-w-96' },
  }),
  col.accessor('active', {
    header: 'Status',
    cell: ({ row: { original: a } }) =>
      a.active ? <Badge variant="secondary">On</Badge> : <Badge variant="outline">Draft</Badge>,
  }),
  col.display({
    id: 'actions',
    cell: ({ row: { original: a } }) => (
      <div className="flex justify-end gap-1">
        <RunsSheet automation={a} />
        <Button variant="ghost" size="sm" render={<Link to="/admin/automations/$id" params={{ id: a.id }} />}>
          Edit
        </Button>
      </div>
    ),
    meta: { className: 'text-right' },
  }),
]

export function AutomationsCard() {
  const { data, error, isPending } = useQuery(orpc.admin.automations.list.queryOptions())
  return (
    <Card>
      <CardHeader>
        <CardTitle>Automations</CardTitle>
        <CardDescription>
          When something happens in your shop, do something about it: wait, email a customer, set a field, or call
          another service. No code, no server to run.
        </CardDescription>
        <CardAction>
          <Button variant="outline" size="sm" render={<Link to="/admin/automations/new" />}>
            <PlusIcon />
            New automation
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        <DataTable
          columns={columns}
          data={data}
          getRowId={(a) => a.id}
          isPending={isPending}
          error={error}
          empty="No automations yet. Try: when an order is paid, wait a day, then email the customer."
        />
      </CardContent>
    </Card>
  )
}

const PAGE_SIZE = 20

const runBadge = (r: Run) =>
  r.status === 'succeeded' ? (
    <Badge variant="secondary">Done</Badge>
  ) : r.status === 'failed' ? (
    <Badge variant="destructive">Failed</Badge>
  ) : r.status === 'cancelled' ? (
    <Badge variant="outline">Cancelled</Badge>
  ) : r.attempts > 0 ? (
    <Badge variant="outline">Retrying</Badge>
  ) : (
    <Badge variant="outline">Waiting</Badge>
  )

// Where a run is: the place of its step in the automation (steps inside a branch are drawn after it)
const stepPlace = (steps: Automation['steps'], id: string | null) => {
  const i = id ? allSteps(steps).findIndex((s) => s.id === id) : -1
  return i < 0 ? 'End' : `Step ${i + 1}`
}

const runCol = columnHelper<Run>()
const runColumns = (steps: Automation['steps']) => [
  runCol.accessor('createdAt', {
    header: 'Started',
    cell: ({ row: { original: r } }) => <span className="tabular-nums">{formatDateTime(r.createdAt)}</span>,
  }),
  runCol.accessor('status', {
    header: 'Status',
    cell: ({ row: { original: r } }) => (
      <div className="space-y-1">
        {runBadge(r)}
        {r.status === 'pending' && (
          <div className="text-xs text-muted-foreground">
            {stepPlace(steps, r.stepId)} · next {formatDateTime(r.nextRunAt)}
          </div>
        )}
        {r.lastError && (
          <div className="max-w-56 text-xs text-muted-foreground" title={r.lastError}>
            {stepPlace(steps, r.stepId)}: {r.lastError}
          </div>
        )}
      </div>
    ),
  }),
]

// The log of one automation: what started it, and where each run is
function RunsSheet({ automation }: { automation: Automation }) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const columns = useMemo(() => runColumns(automation.steps), [automation.steps])
  const runs = useQuery({
    ...orpc.admin.automations.runs.queryOptions({
      input: { automationId: automation.id, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
    }),
    enabled: open,
    // Watch runs move along
    refetchInterval: 5000,
  })
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={<Button variant="ghost" size="sm" />}>Runs</SheetTrigger>
      <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Recent runs</SheetTitle>
          <SheetDescription>{automation.name}. Runs are kept for 30 days.</SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          <DataTable
            columns={columns}
            data={runs.data?.items}
            getRowId={(r) => r.id}
            isPending={runs.isPending}
            error={runs.error}
            empty="Nothing has run yet."
            pagination={{ page, pageSize: PAGE_SIZE, total: runs.data?.total, onPageChange: setPage }}
          />
        </div>
      </SheetContent>
    </Sheet>
  )
}
