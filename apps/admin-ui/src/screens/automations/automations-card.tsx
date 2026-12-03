import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useFieldArray, useWatch, type Control, type UseFormReturn } from 'react-hook-form'
import { toast } from 'sonner'
import { automationInput } from '@shopnex/automations/contract'
import {
  AUTOMATION_TRIGGERS,
  CONDITION_OPERATORS,
  MAX_CONDITIONS,
  MAX_STEPS,
  type Step,
} from '@shopnex/automations/steps'
import { WEBHOOK_TOPIC_DESCRIPTIONS } from '@shopnex/webhooks/schema'
import { DataTable, columnHelper } from '@/components/admin/data-table'
import { DialogDeleteButton } from '@/components/admin/dialog-delete-button'
import {
  CheckboxField,
  FormError,
  IntegerField,
  SelectField,
  TextField,
  setServerError,
  useZodForm,
} from '@/components/admin/form'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldGroup } from '@/components/ui/field'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { formatDateTime } from '@/lib/format'
import { orpc, type Outputs } from '@/lib/orpc'
import type { z } from 'zod'

type Automation = Outputs['admin']['automations']['list'][number]
type Run = Outputs['admin']['automations']['runs']['items'][number]
type Values = z.input<typeof automationInput>
type Output = z.output<typeof automationInput>
type AutomationForm = UseFormReturn<Values, unknown, Output>
type AutomationControl = Control<Values, unknown, Output>

const OPERATOR_LABELS: Record<(typeof CONDITION_OPERATORS)[number], string> = {
  eq: 'is',
  neq: 'is not',
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  contains: 'contains',
  exists: 'has a value',
}
const STEP_LABELS: Record<Step['type'], string> = {
  wait: 'Wait',
  send_email: 'Send an email',
  http_request: 'Send a request to a URL',
}
const triggerOptions = AUTOMATION_TRIGGERS.map((t) => ({ value: t, label: t }))
const operatorOptions = CONDITION_OPERATORS.map((o) => ({ value: o, label: OPERATOR_LABELS[o] }))
const stepOptions = (Object.keys(STEP_LABELS) as Step['type'][]).map((t) => ({ value: t, label: STEP_LABELS[t] }))

const newStep = (type: Step['type']): Step =>
  type === 'wait'
    ? { type, minutes: 60 }
    : type === 'send_email'
      ? { type, templateId: '', to: '{{ email }}' }
      : { type, url: '' }

const describe = (s: Step) =>
  s.type === 'wait'
    ? `Wait ${s.minutes >= 60 && s.minutes % 60 === 0 ? `${s.minutes / 60} h` : `${s.minutes} min`}`
    : s.type === 'send_email'
      ? 'Email'
      : 'Request'

const col = columnHelper<Automation>()
const columns = [
  col.accessor('name', {
    header: 'Automation',
    cell: ({ row: { original: a } }) => (
      <div className="min-w-0">
        <div className="truncate font-medium">{a.name}</div>
        <div className="truncate text-xs text-muted-foreground">
          When <span className="font-mono">{a.trigger}</span>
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
        <AutomationDialog automation={a} />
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
          When something happens in your shop, do something about it: wait, email a customer, or call another service.
          No code, no server to run.
        </CardDescription>
        <CardAction>
          <AutomationDialog />
        </CardAction>
      </CardHeader>
      <CardContent>
        <DataTable
          columns={columns}
          data={data}
          getRowId={(a) => a.id}
          isPending={isPending}
          error={error}
          empty="No automations yet. Try: when an order is created, wait a day, then email the customer."
        />
      </CardContent>
    </Card>
  )
}

const empty: Values = {
  name: '',
  trigger: 'order.created',
  conditions: [],
  steps: [newStep('send_email')],
  active: false,
}

// Create when `automation` is omitted, otherwise edit (or delete) it
function AutomationDialog({ automation }: { automation?: Automation }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const toValues = (): Values =>
    automation
      ? {
          name: automation.name,
          trigger: automation.trigger,
          conditions: automation.conditions,
          steps: automation.steps,
          active: automation.active,
        }
      : empty
  const form = useZodForm(automationInput, { defaultValues: toValues() })
  const create = useMutation(orpc.admin.automations.create.mutationOptions())
  const update = useMutation(orpc.admin.automations.update.mutationOptions())
  const remove = useMutation(orpc.admin.automations.delete.mutationOptions())
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.automations.key() })

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      if (automation) await update.mutateAsync({ id: automation.id, ...values })
      else await create.mutateAsync(values)
      await refresh()
      toast.success(automation ? 'Automation saved' : 'Automation added')
      setOpen(false)
    } catch (error) {
      setServerError(form, error)
    }
  })

  async function onDelete() {
    try {
      await remove.mutateAsync({ id: automation!.id })
      await refresh()
      toast.success('Automation deleted')
      setOpen(false)
    } catch (error) {
      setServerError(form, error)
    }
  }

  const trigger = useWatch({ control: form.control, name: 'trigger' })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) form.reset(toValues())
      }}
    >
      <DialogTrigger render={<Button variant={automation ? 'ghost' : 'outline'} size="sm" />}>
        {automation ? (
          'Edit'
        ) : (
          <>
            <PlusIcon />
            New automation
          </>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{automation ? 'Edit automation' : 'New automation'}</DialogTitle>
          <DialogDescription>
            An event starts it, conditions decide whether it goes on, and steps run one after the other.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate>
          <FieldGroup>
            <TextField
              control={form.control}
              name="name"
              label="Name"
              placeholder="Thank customers after a big order"
              autoComplete="off"
            />
            <SelectField
              control={form.control}
              name="trigger"
              label="When this happens"
              options={triggerOptions}
              description={WEBHOOK_TOPIC_DESCRIPTIONS[trigger as keyof typeof WEBHOOK_TOPIC_DESCRIPTIONS]}
            />
            <ConditionsEditor form={form} />
            <StepsEditor form={form} />
            <CheckboxField
              control={form.control}
              name="active"
              label="Turn on"
              description="A draft never starts. Turning it off cancels the runs that are still waiting."
            />
            <FormError form={form} />
            <Field orientation="horizontal" className="justify-between">
              {automation ? <DialogDeleteButton onDelete={onDelete} pending={remove.isPending} /> : <span />}
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? 'Saving…' : automation ? 'Save' : 'Add automation'}
              </Button>
            </Field>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ConditionsEditor({ form }: { form: AutomationForm }) {
  const { fields, append, remove } = useFieldArray({ control: form.control, name: 'conditions' })
  const control = form.control
  return (
    <div className="space-y-3">
      <div>
        <div className="text-sm font-medium">Only if</div>
        <FieldDescription>
          Every condition must hold. A field is a path into the event, such as <code>totalCents</code>,{' '}
          <code>email</code> or <code>customer.name</code>. Money is in cents.
        </FieldDescription>
      </div>
      {fields.map((f, i) => (
        <ConditionRow key={f.id} index={i} control={control} onRemove={() => remove(i)} />
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={fields.length >= MAX_CONDITIONS}
        onClick={() => append({ path: '', op: 'eq', value: '' })}
      >
        <PlusIcon />
        Add condition
      </Button>
    </div>
  )
}

function ConditionRow({
  index,
  control,
  onRemove,
}: {
  index: number
  control: AutomationControl
  onRemove: () => void
}) {
  const op = useWatch({ control, name: `conditions.${index}.op` })
  return (
    <div className="grid grid-cols-[1fr_9rem_1fr_auto] items-start gap-2">
      <TextField control={control} name={`conditions.${index}.path`} label="Field" placeholder="totalCents" />
      <SelectField control={control} name={`conditions.${index}.op`} label="Is" options={operatorOptions} />
      {op === 'exists' ? (
        <span />
      ) : (
        <TextField control={control} name={`conditions.${index}.value`} label="Value" placeholder="10000" />
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Remove condition"
        className="mt-6"
        onClick={onRemove}
      >
        <Trash2Icon />
      </Button>
    </div>
  )
}

function StepsEditor({ form }: { form: AutomationForm }) {
  const { fields, append, remove } = useFieldArray({ control: form.control, name: 'steps' })
  const control = form.control
  return (
    <div className="space-y-3">
      <div>
        <div className="text-sm font-medium">Then</div>
        <FieldDescription>
          Steps run in order. Put event fields in text with <code>{'{{ email }}'}</code>. A step that fails is tried
          again a few times, then the run stops.
        </FieldDescription>
      </div>
      {fields.map((f, i) => (
        <div key={f.id} className="space-y-3">
          {i > 0 && <ArrowDownIcon className="mx-auto size-4 text-muted-foreground" aria-hidden />}
          <StepCard index={i} form={form} control={control} onRemove={() => remove(i)} canRemove={fields.length > 1} />
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={fields.length >= MAX_STEPS}
        onClick={() => append(newStep('send_email'))}
      >
        <PlusIcon />
        Add step
      </Button>
    </div>
  )
}

function StepCard({
  index,
  form,
  control,
  onRemove,
  canRemove,
}: {
  index: number
  form: AutomationForm
  control: AutomationControl
  onRemove: () => void
  canRemove: boolean
}) {
  const type = useWatch({ control, name: `steps.${index}.type` }) as Step['type']
  const name = (key: string) => `steps.${index}.${key}` as never
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex items-start gap-2">
        <div className="flex-1">
          <SelectField
            control={control}
            name={`steps.${index}.type`}
            label={`Step ${index + 1}`}
            options={stepOptions}
          />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Remove step"
          className="mt-6"
          disabled={!canRemove}
          onClick={onRemove}
        >
          <Trash2Icon />
        </Button>
      </div>
      <StepTypeWatcher form={form} index={index} type={type} />
      {type === 'wait' && <IntegerField control={control} name={name('minutes')} label="Minutes" min={1} />}
      {type === 'send_email' && <EmailStepFields control={control} index={index} />}
      {type === 'http_request' && (
        <TextField
          control={control}
          name={name('url')}
          label="URL"
          type="url"
          placeholder="https://hooks.example.com/…"
          description={
            <>
              We POST JSON: <code>{'{ automation, event }'}</code>.
            </>
          }
        />
      )}
    </div>
  )
}

// An email step picks one of the shop's own emails (written under Settings → Notifications) and says who gets it
function EmailStepFields({ control, index }: { control: AutomationControl; index: number }) {
  const { data, error } = useQuery(orpc.admin.emailTemplates.list.queryOptions())
  const options = (data ?? []).map((t) => ({ value: t.id, label: t.name }))
  return (
    <>
      {data && data.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          You have no emails yet.{' '}
          <Link to="/admin/settings/notifications" className="underline">
            Write one under Settings → Notifications
          </Link>
          , then pick it here.
        </p>
      ) : (
        <SelectField
          control={control}
          name={`steps.${index}.templateId` as never}
          label="Email"
          options={options}
          description={
            <>
              {error ? error.message : 'Written under '}
              <Link to="/admin/settings/notifications" className="underline">
                Settings → Notifications
              </Link>
              .
            </>
          }
        />
      )}
      <TextField
        control={control}
        name={`steps.${index}.to` as never}
        label="Send to"
        placeholder="{{ email }}"
        description="An address, or a field of the event like {{ email }}. People who opted out are skipped."
      />
    </>
  )
}

// Picking another type starts that type's step from its defaults, so no field of the old one is left behind
function StepTypeWatcher({ form, index, type }: { form: AutomationForm; index: number; type: Step['type'] }) {
  useEffect(() => {
    const current = form.getValues(`steps.${index}`) as Step | undefined
    if (current && current.type !== type) form.setValue(`steps.${index}`, newStep(type))
  }, [form, index, type])
  return null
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

const runCol = columnHelper<Run>()
const runColumns = [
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
            Step {r.stepIndex + 1} · next {formatDateTime(r.nextRunAt)}
          </div>
        )}
        {r.lastError && (
          <div className="max-w-56 text-xs text-muted-foreground" title={r.lastError}>
            Step {r.stepIndex + 1}: {r.lastError}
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
            columns={runColumns}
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
