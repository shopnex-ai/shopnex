// The log of one automation's runs: what started each, and where it is. Opens from the editor.
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { allSteps } from '@shopnex/automations/steps'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { formatDateTime } from '@/lib/format'
import { orpc, type Outputs } from '@/lib/orpc'

// What the log needs of an automation: which one, its name, and its steps (to say where a run is)
type Automation = Pick<Outputs['admin']['automations']['get'], 'id' | 'name' | 'steps'>
type Run = Outputs['admin']['automations']['runs']['items'][number]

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
export function RunsSheet({ automation }: { automation: Automation }) {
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
