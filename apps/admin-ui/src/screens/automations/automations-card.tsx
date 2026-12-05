import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { useEffect, useMemo, useState } from 'react'
import { useFieldArray, useWatch, type Control, type UseFormReturn } from 'react-hook-form'
import { toast } from 'sonner'
import { automationInput } from '@shopnex/automations/contract'
import {
  AUTOMATION_TRIGGERS,
  CONDITION_OPERATORS,
  MAX_CONDITIONS,
  MAX_STEPS,
  allSteps,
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
// A field of the event an automation starts from (what the API says the event carries)
type EventField = Outputs['admin']['automations']['fields'][number]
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
// The editor builds flat automations; a branch is shown, kept as it is, and edited in the flow editor
type FlatType = Exclude<Step['type'], 'branch'>
const STEP_LABELS: Record<FlatType, string> = {
  wait: 'Wait',
  send_email: 'Send an email',
  http_request: 'Send a request to a URL',
  set_field: 'Set a custom field',
}
// Which comparisons make sense for a field: a name is never "more than" something, and a date is only there or not
const OPERATORS_BY_TYPE: Record<EventField['type'], (typeof CONDITION_OPERATORS)[number][]> = {
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'exists'],
  string: ['eq', 'neq', 'contains', 'exists'],
  boolean: ['eq'],
  date: ['exists'],
  enum: ['eq', 'neq'],
}
const boolOptions = [
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
]
const triggerOptions = AUTOMATION_TRIGGERS.map((t) => ({ value: t, label: t }))
const operatorOptions = CONDITION_OPERATORS.map((o) => ({ value: o, label: OPERATOR_LABELS[o] }))
const stepOptions = (Object.keys(STEP_LABELS) as FlatType[]).map((t) => ({ value: t, label: STEP_LABELS[t] }))

// A step keeps its id for good: a run that waits remembers where it is by it
const newStep = (type: FlatType): Step => {
  const id = crypto.randomUUID()
  return type === 'wait'
    ? { id, type, minutes: 60 }
    : type === 'send_email'
      ? { id, type, templateId: '', to: '{{ email }}' }
      : type === 'set_field'
        ? { id, type, resource: 'customer', key: '', value: '' }
        : { id, type, url: '' }
}

const describe = (s: Step) =>
  s.type === 'wait'
    ? `Wait ${s.minutes >= 60 && s.minutes % 60 === 0 ? `${s.minutes / 60} h` : `${s.minutes} min`}`
    : s.type === 'send_email'
      ? 'Email'
      : s.type === 'set_field'
        ? 'Set field'
        : s.type === 'branch'
          ? 'If'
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
  // What the chosen event carries: the conditions pick from it, and an email step suggests the address in it
  const eventFields = useQuery({
    ...orpc.admin.automations.fields.queryOptions({ input: { trigger } }),
    enabled: open,
    placeholderData: keepPreviousData,
  })
  const fields = eventFields.data ?? []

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
            <ConditionsEditor form={form} fields={fields} ready={eventFields.isSuccess} />
            <StepsEditor form={form} fields={fields} />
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

function ConditionsEditor({
  form,
  fields: eventFields,
  ready,
}: {
  form: AutomationForm
  fields: EventField[]
  ready: boolean
}) {
  const { fields, append, remove } = useFieldArray({ control: form.control, name: 'conditions' })
  return (
    <div className="space-y-3">
      <div>
        <div className="text-sm font-medium">Only if</div>
        <FieldDescription>
          Every condition must hold. Pick a field of the event: the choices are what this event carries. Amounts are in
          cents.
        </FieldDescription>
      </div>
      {fields.map((f, i) => (
        <ConditionRow key={f.id} index={i} form={form} fields={eventFields} ready={ready} onRemove={() => remove(i)} />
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
  form,
  fields,
  ready,
  onRemove,
}: {
  index: number
  form: AutomationForm
  fields: EventField[]
  ready: boolean
  onRemove: () => void
}) {
  const control = form.control
  const path = useWatch({ control, name: `conditions.${index}.path` })
  const op = useWatch({ control, name: `conditions.${index}.op` })
  const field = fields.find((f) => f.path === path)

  // Choosing another field starts from a comparison and a value that make sense for it; one that already does is left alone
  useEffect(() => {
    if (!field) return
    const allowed = OPERATORS_BY_TYPE[field.type]
    const current = form.getValues(`conditions.${index}`)
    if (!allowed.includes(current.op)) {
      form.setValue(`conditions.${index}.op`, allowed[0]!)
      form.setValue(`conditions.${index}.value`, '')
      return
    }
    const value = String(current.value ?? '')
    const fits =
      field.type === 'enum'
        ? value === '' || field.values?.includes(value)
        : field.type !== 'boolean' || value === '' || value === 'true' || value === 'false'
    if (!fits) form.setValue(`conditions.${index}.value`, '')
  }, [field, form, index])

  // A path from before the event was changed stays in the list, so the row still shows what it holds
  const pathOptions = [...fields.map((f) => ({ value: f.path, label: f.path }))]
  if (path && !field) pathOptions.unshift({ value: path, label: path })
  const ops = field ? OPERATORS_BY_TYPE[field.type] : CONDITION_OPERATORS
  const valueName = `conditions.${index}.value` as const

  return (
    <div className="space-y-1">
      <div className="grid grid-cols-[1fr_9rem_1fr_auto] items-start gap-2">
        <SelectField control={control} name={`conditions.${index}.path`} label="Field" options={pathOptions} />
        <SelectField
          control={control}
          name={`conditions.${index}.op`}
          label="Is"
          options={operatorOptions.filter((o) => ops.includes(o.value))}
        />
        {op === 'exists' ? (
          <span />
        ) : field?.type === 'enum' ? (
          <SelectField
            control={control}
            name={valueName}
            label="Value"
            options={(field.values ?? []).map((v) => ({ value: v, label: v }))}
          />
        ) : field?.type === 'boolean' ? (
          <SelectField control={control} name={valueName} label="Value" options={boolOptions} />
        ) : (
          <TextField
            control={control}
            name={valueName}
            label="Value"
            type={field?.type === 'number' ? 'number' : undefined}
            placeholder={field?.type === 'number' ? '10000' : ''}
            description={field?.path.endsWith('Cents') ? 'In cents: 10000 is 100.00' : undefined}
          />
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
      {ready && path && !field && (
        <p className="text-xs text-destructive">
          This event has no field “{path}”. Pick another, or the condition never matches.
        </p>
      )}
    </div>
  )
}

function StepsEditor({ form, fields }: { form: AutomationForm; fields: EventField[] }) {
  const { fields: steps, append, remove } = useFieldArray({ control: form.control, name: 'steps' })
  const eventFields = fields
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
      {steps.map((f, i) => (
        <div key={f.id} className="space-y-3">
          {i > 0 && <ArrowDownIcon className="mx-auto size-4 text-muted-foreground" aria-hidden />}
          <StepCard
            index={i}
            form={form}
            fields={eventFields}
            control={control}
            onRemove={() => remove(i)}
            canRemove={steps.length > 1}
          />
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={steps.length >= MAX_STEPS}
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
  fields,
  control,
  onRemove,
  canRemove,
}: {
  index: number
  form: AutomationForm
  fields: EventField[]
  control: AutomationControl
  onRemove: () => void
  canRemove: boolean
}) {
  const type = useWatch({ control, name: `steps.${index}.type` }) as Step['type']
  const name = (key: string) => `steps.${index}.${key}` as never
  if (type === 'branch') {
    return (
      <div className="flex items-center gap-2 rounded-lg border p-3 text-sm text-muted-foreground">
        <span className="flex-1">An if / else step. Its steps are kept as they are.</span>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove step" onClick={onRemove}>
          <Trash2Icon />
        </Button>
      </div>
    )
  }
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
      {type === 'send_email' && <EmailStepFields form={form} control={control} index={index} fields={fields} />}
      {type === 'set_field' && (
        <div className="grid gap-3 sm:grid-cols-3">
          <SelectField
            control={control}
            name={name('resource')}
            label="Of the"
            options={[
              { value: 'customer', label: 'Customer' },
              { value: 'order', label: 'Order' },
            ]}
          />
          <TextField control={control} name={name('key')} label="Field key" placeholder="segment" />
          <TextField control={control} name={name('value')} label="Value" placeholder="vip" />
        </div>
      )}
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
function EmailStepFields({
  form,
  control,
  index,
  fields,
}: {
  form: AutomationForm
  control: AutomationControl
  index: number
  fields: EventField[]
}) {
  const { data, error } = useQuery(orpc.admin.emailTemplates.list.queryOptions())
  const options = (data ?? []).map((t) => ({ value: t.id, label: t.name }))
  // Where the event has an address, offer it: nobody remembers the name of the field
  const addresses = fields.filter((f) => f.type === 'string' && /email/i.test(f.path))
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
      {addresses.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          This event has:
          {addresses.map((f) => (
            <button
              key={f.path}
              type="button"
              className="rounded border px-1.5 py-0.5 font-mono hover:bg-muted"
              onClick={() =>
                form.setValue(`steps.${index}.to` as never, `{{ ${f.path} }}` as never, { shouldDirty: true })
              }
            >
              {`{{ ${f.path} }}`}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

// Picking another type starts that type's step from its defaults, so no field of the old one is left behind
function StepTypeWatcher({ form, index, type }: { form: AutomationForm; index: number; type: Step['type'] }) {
  useEffect(() => {
    const current = form.getValues(`steps.${index}`) as Step | undefined
    if (current && current.type !== type && type !== 'branch') form.setValue(`steps.${index}`, newStep(type))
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
