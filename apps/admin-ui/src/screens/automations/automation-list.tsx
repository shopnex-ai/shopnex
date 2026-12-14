// The automations of the shop, in the same list as products and collections: a row opens the editor.
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { PlusIcon, WorkflowIcon } from 'lucide-react'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { EmptyState } from '@/components/admin/empty-state'
import { PageHeader } from '@/components/admin/page-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { client, orpc, type Outputs } from '@/lib/orpc'
import { topicLabel, waitText } from './flow-model'

type Automation = Outputs['admin']['automations']['list'][number]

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
        <div className="truncate font-medium">{a.name}</div>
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
]

export function AutomationList() {
  const { data, error, isPending } = useQuery(orpc.admin.automations.list.queryOptions())
  const createButton = (
    <Button render={<Link to="/admin/automations/new" />}>
      <PlusIcon />
      Create automation
    </Button>
  )
  return (
    <div className="space-y-4">
      <PageHeader title="Automations" actions={createButton} />
      <DataTable
        columns={columns}
        data={data}
        getRowId={(a) => a.id}
        rowLink={(a) => ({ to: '/admin/automations/$id', params: { id: a.id } })}
        isPending={isPending}
        error={error}
        blank={
          <EmptyState icon={WorkflowIcon} title="Do things without lifting a finger" action={createButton}>
            Try: when an order is paid, wait a day, then email the customer. No code, no server to run.
          </EmptyState>
        }
        bulkDelete={{
          entity: 'automation',
          remove: (ids) => Promise.all(ids.map((id) => client.admin.automations.delete({ id }))),
          invalidate: orpc.admin.automations.key(),
        }}
      />
    </div>
  )
}
