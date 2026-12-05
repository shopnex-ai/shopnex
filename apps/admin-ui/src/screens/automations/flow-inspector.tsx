// The panel beside the flow: the controls of the selected card. The control follows the kind of value (a number gets a stepper and
// comparison symbols, a field with a fixed set of values gets those as chips), so little needs explaining in words.
import { Link } from '@tanstack/react-router'
import { MinusIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import {
  AUTOMATION_TRIGGERS,
  MAX_CONDITIONS,
  type Condition,
  type ConditionOperator,
  type Step,
} from '@shopnex/automations/steps'
import { WEBHOOK_TOPIC_DESCRIPTIONS } from '@shopnex/webhooks/schema'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import type { Outputs } from '@/lib/orpc'
import { cn } from 'cn'
import {
  OPERATOR_SYMBOLS,
  UNIT_MINUTES,
  emptyCondition,
  fieldLabel,
  topicLabel,
  waitParts,
  waitText,
  type Draft,
  type WaitUnit,
} from './flow-model'

export type EventField = Outputs['admin']['automations']['fields'][number]
export type EmailTemplate = Outputs['admin']['emailTemplates']['list'][number]
export type CustomFieldDefinition = Outputs['admin']['customFields']['list'][number]

// ---- Small controls

export function Chip({
  active,
  onClick,
  children,
  className,
}: {
  active: boolean
  onClick: () => void
  children: ReactNode
  className?: string
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'rounded-lg px-3 py-2 text-sm font-medium ring-1 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
        active ? 'bg-primary/10 text-primary ring-primary' : 'bg-card text-foreground ring-border hover:bg-muted',
        className,
      )}
    >
      {children}
    </button>
  )
}

function Stepper({
  value,
  onChange,
  min = 1,
  step = 1,
  label,
}: {
  value: number
  onChange: (value: number) => void
  min?: number
  step?: number
  label: string
}) {
  return (
    <div className="flex items-center gap-2" role="group" aria-label={label}>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label="Less"
        onClick={() => onChange(Math.max(min, value - step))}
      >
        <MinusIcon />
      </Button>
      <Input
        type="number"
        inputMode="numeric"
        min={min}
        value={value}
        aria-label={label}
        onChange={(e) => {
          const n = Number(e.target.value)
          if (Number.isFinite(n)) onChange(Math.max(min, Math.trunc(n)))
        }}
        className="h-9 w-24 text-center text-lg font-semibold tabular-nums"
      />
      <Button type="button" variant="outline" size="icon" aria-label="More" onClick={() => onChange(value + step)}>
        <PlusIcon />
      </Button>
    </div>
  )
}

function Pick({
  value,
  onChange,
  items,
  placeholder,
  label,
}: {
  value: string
  onChange: (value: string) => void
  items: { value: string; label: string }[]
  placeholder: string
  label: string
}) {
  return (
    <Select items={items} value={value || null} onValueChange={(v) => onChange(v ?? '')}>
      <SelectTrigger className="w-full" aria-label={label}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {items.map((i) => (
          <SelectItem key={i.value} value={i.value}>
            {i.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="space-y-2">
    <div className="text-xs font-medium text-muted-foreground">{title}</div>
    {children}
  </div>
)

// ---- Conditions

// Which comparisons make sense for a field: a name is never "more than" something, and a date is only there or not
const OPERATORS_BY_TYPE: Record<EventField['type'], ConditionOperator[]> = {
  number: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte'],
  string: ['eq', 'neq', 'contains', 'exists'],
  boolean: ['eq'],
  date: ['exists'],
  enum: ['eq', 'neq'],
}
const ALL_OPERATORS = Object.keys(OPERATOR_SYMBOLS) as ConditionOperator[]
const WORDS: Partial<Record<ConditionOperator, string>> = { eq: 'is', neq: 'is not' }

function ConditionRow({
  condition,
  fields,
  ready,
  onChange,
  onRemove,
}: {
  condition: Condition
  fields: EventField[]
  ready: boolean
  onChange: (next: Condition) => void
  onRemove?: () => void
}) {
  const field = fields.find((f) => f.path === condition.path)
  const ops = field ? OPERATORS_BY_TYPE[field.type] : ALL_OPERATORS
  const items = fields.map((f) => ({ value: f.path, label: fieldLabel(f.path) }))
  // A path from before the event was changed stays in the list, so the row still shows what it holds
  if (condition.path && !field) items.unshift({ value: condition.path, label: fieldLabel(condition.path) })

  // Choosing another field starts from a comparison and a value that make sense for it
  const choose = (path: string) => {
    const next = fields.find((f) => f.path === path)
    if (!next) return onChange({ ...condition, path })
    const allowed = OPERATORS_BY_TYPE[next.type]
    const sameKind = field?.type === next.type
    onChange({
      path,
      op: allowed.includes(condition.op) ? condition.op : allowed[0]!,
      value: sameKind && next.type !== 'enum' ? condition.value : next.type === 'boolean' ? 'true' : '',
    })
  }
  const value = condition.value === undefined ? '' : String(condition.value)

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Pick value={condition.path} onChange={choose} items={items} placeholder="Pick a field" label="Field" />
        </div>
        {onRemove && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove condition" onClick={onRemove}>
            <Trash2Icon />
          </Button>
        )}
      </div>
      {ready && condition.path && !field && (
        <p className="text-xs text-destructive">This event has no such field. Pick another, or it never matches.</p>
      )}
      {condition.path && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Comparison">
          {ops.map((op) => (
            <Chip
              key={op}
              active={condition.op === op}
              onClick={() => onChange({ ...condition, op })}
              className="px-2.5 py-1.5"
            >
              {field?.type === 'number' ? OPERATOR_SYMBOLS[op] : (WORDS[op] ?? OPERATOR_SYMBOLS[op])}
            </Chip>
          ))}
        </div>
      )}
      {condition.path && condition.op !== 'exists' && field?.type === 'enum' && (
        <div className="flex flex-wrap gap-1.5">
          {(field.values ?? []).map((v) => (
            <Chip
              key={v}
              active={value === v}
              onClick={() => onChange({ ...condition, value: v })}
              className="px-2.5 py-1.5"
            >
              {v}
            </Chip>
          ))}
        </div>
      )}
      {condition.path && condition.op !== 'exists' && field?.type === 'boolean' && (
        <div className="flex gap-1.5">
          {[
            ['true', 'Yes'],
            ['false', 'No'],
          ].map(([v, label]) => (
            <Chip
              key={v}
              active={value === v}
              onClick={() => onChange({ ...condition, value: v })}
              className="px-2.5 py-1.5"
            >
              {label}
            </Chip>
          ))}
        </div>
      )}
      {condition.path && condition.op !== 'exists' && field?.type !== 'enum' && field?.type !== 'boolean' && (
        <Input
          aria-label="Value"
          type={field?.type === 'number' ? 'number' : 'text'}
          value={value}
          placeholder={field?.type === 'number' ? '0' : 'Value'}
          onChange={(e) => {
            const raw = e.target.value
            onChange({
              ...condition,
              value: field?.type === 'number' && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw,
            })
          }}
        />
      )}
      {field?.path.endsWith('Cents') && <p className="text-xs text-muted-foreground">In cents: 10000 is 100.00</p>}
    </div>
  )
}

export function ConditionsEditor({
  conditions,
  fields,
  ready,
  onChange,
  required,
}: {
  conditions: Condition[]
  fields: EventField[]
  ready: boolean
  onChange: (next: Condition[]) => void
  /** A branch needs at least one; the start of an automation may have none */
  required?: boolean
}) {
  return (
    <div className="space-y-2">
      {conditions.map((c, i) => (
        <ConditionRow
          key={i}
          condition={c}
          fields={fields}
          ready={ready}
          onChange={(next) => onChange(conditions.map((x, j) => (j === i ? next : x)))}
          onRemove={
            required && conditions.length === 1 ? undefined : () => onChange(conditions.filter((_, j) => j !== i))
          }
        />
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={conditions.length >= MAX_CONDITIONS}
        onClick={() => onChange([...conditions, emptyCondition()])}
      >
        <PlusIcon />
        {conditions.length === 0 ? 'Only if…' : 'And…'}
      </Button>
    </div>
  )
}

// ---- The start

export function TriggerInspector({
  draft,
  fields,
  ready,
  onChange,
}: {
  draft: Draft
  fields: EventField[]
  ready: boolean
  onChange: (patch: Partial<Draft>) => void
}) {
  return (
    <>
      <div>
        <h2 className="text-base font-semibold">{topicLabel(draft.trigger)}</h2>
        <p className="text-sm text-muted-foreground">{WEBHOOK_TOPIC_DESCRIPTIONS[draft.trigger]}</p>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Event">
        {AUTOMATION_TRIGGERS.map((t) => (
          <Chip key={t} active={draft.trigger === t} onClick={() => onChange({ trigger: t })} className="px-2.5 py-1.5">
            {topicLabel(t)}
          </Chip>
        ))}
      </div>
      <Section title="Only start when all of these hold">
        <ConditionsEditor
          conditions={draft.conditions}
          fields={fields}
          ready={ready}
          onChange={(conditions) => onChange({ conditions })}
        />
      </Section>
    </>
  )
}

// ---- Steps

export function StepInspector({
  step,
  fields,
  ready,
  templates,
  customFields,
  onChange,
  onRemove,
  confirmRemove,
}: {
  step: Step
  fields: EventField[]
  ready: boolean
  templates: EmailTemplate[] | undefined
  customFields: CustomFieldDefinition[] | undefined
  onChange: (next: Step) => void
  onRemove: () => void
  /** Removing takes other steps with it: ask once more */
  confirmRemove?: string
}) {
  return (
    <>
      {step.type === 'wait' && <WaitFields step={step} onChange={onChange} />}
      {step.type === 'branch' && (
        <>
          <div>
            <h2 className="text-base font-semibold">If</h2>
            <p className="text-sm text-muted-foreground">
              When all of these hold the Yes steps run, otherwise the No steps. Both go on after the split.
            </p>
          </div>
          <ConditionsEditor
            required
            conditions={step.conditions}
            fields={fields}
            ready={ready}
            onChange={(conditions) => onChange({ ...step, conditions })}
          />
        </>
      )}
      {step.type === 'send_email' && (
        <EmailFields step={step} fields={fields} templates={templates} onChange={onChange} />
      )}
      {step.type === 'set_field' && <SetFieldFields step={step} customFields={customFields} onChange={onChange} />}
      {step.type === 'http_request' && (
        <>
          <h2 className="text-base font-semibold">Call a URL</h2>
          <Input
            aria-label="URL"
            type="url"
            value={step.url}
            placeholder="https://hooks.example.com/…"
            onChange={(e) => onChange({ ...step, url: e.target.value })}
          />
          <p className="text-sm text-muted-foreground">
            We send what happened as JSON: <code>{'{ automation, event }'}</code>.
          </p>
        </>
      )}
      <div className="flex-1" />
      <RemoveButton onRemove={onRemove} confirm={confirmRemove} />
    </>
  )
}

function RemoveButton({ onRemove, confirm }: { onRemove: () => void; confirm?: string }) {
  const [asking, setAsking] = useState(false)
  if (asking && confirm) {
    return (
      <div className="space-y-2">
        <p className="text-sm">{confirm}</p>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setAsking(false)}>
            Keep it
          </Button>
          <Button type="button" variant="destructive" size="sm" onClick={onRemove}>
            Remove
          </Button>
        </div>
      </div>
    )
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="self-start text-destructive"
      onClick={() => (confirm ? setAsking(true) : onRemove())}
    >
      <Trash2Icon />
      Remove
    </Button>
  )
}

function WaitFields({ step, onChange }: { step: Extract<Step, { type: 'wait' }>; onChange: (next: Step) => void }) {
  const { n, unit } = waitParts(step.minutes)
  const set = (nextN: number, nextUnit: WaitUnit) => onChange({ ...step, minutes: nextN * UNIT_MINUTES[nextUnit] })
  return (
    <>
      <h2 className="text-base font-semibold">Wait {waitText(step.minutes)}</h2>
      <Stepper value={n} onChange={(v) => set(v, unit)} label="How long" />
      <div className="flex gap-2" role="group" aria-label="Unit">
        {(['minutes', 'hours', 'days'] as const).map((u) => (
          <Chip key={u} active={unit === u} onClick={() => set(n, u)} className="flex-1 capitalize">
            {u}
          </Chip>
        ))}
      </div>
    </>
  )
}

function EmailFields({
  step,
  fields,
  templates,
  onChange,
}: {
  step: Extract<Step, { type: 'send_email' }>
  fields: EventField[]
  templates: EmailTemplate[] | undefined
  onChange: (next: Step) => void
}) {
  // Where the event has an address, offer it: nobody remembers the name of the field
  const addresses = fields.filter((f) => f.type === 'string' && /email/i.test(f.path))
  return (
    <>
      <h2 className="text-base font-semibold">Send an email</h2>
      {templates && templates.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          You have no emails yet.{' '}
          <Link to="/admin/settings/notifications" className="underline">
            Write one under Settings → Notifications
          </Link>
          , then pick it here.
        </p>
      ) : (
        <Section title="Which email">
          <div className="grid gap-2 sm:grid-cols-2">
            {(templates ?? []).map((t) => (
              <button
                key={t.id}
                type="button"
                aria-pressed={step.templateId === t.id}
                onClick={() => onChange({ ...step, templateId: t.id })}
                className={cn(
                  'space-y-2 rounded-lg p-2.5 text-left ring-1 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  step.templateId === t.id ? 'bg-primary/10 ring-primary' : 'bg-card ring-border hover:bg-muted',
                )}
              >
                {/* A hint of an email, not its content */}
                <span className="block space-y-1 rounded bg-muted p-2" aria-hidden>
                  <span className="block h-1.5 w-3/5 rounded bg-border" />
                  <span className="block h-1 w-11/12 rounded bg-border/70" />
                  <span className="block h-1 w-3/4 rounded bg-border/70" />
                  <span className="mt-1 block h-3 w-2/5 rounded bg-foreground/80" />
                </span>
                <span className="block truncate text-xs font-medium">{t.name}</span>
              </button>
            ))}
          </div>
          <Link to="/admin/settings/notifications" className="text-xs text-muted-foreground underline">
            Write or edit emails
          </Link>
        </Section>
      )}
      <Section title="Send to">
        <Input
          aria-label="Send to"
          value={step.to}
          placeholder="{{ email }}"
          onChange={(e) => onChange({ ...step, to: e.target.value })}
        />
        {addresses.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {addresses.map((f) => (
              <Chip
                key={f.path}
                active={step.to.trim() === `{{ ${f.path} }}`}
                onClick={() => onChange({ ...step, to: `{{ ${f.path} }}` })}
                className="px-2.5 py-1.5"
              >
                {fieldLabel(f.path)}
              </Chip>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">People who opted out are skipped.</p>
      </Section>
    </>
  )
}

function SetFieldFields({
  step,
  customFields,
  onChange,
}: {
  step: Extract<Step, { type: 'set_field' }>
  customFields: CustomFieldDefinition[] | undefined
  onChange: (next: Step) => void
}) {
  const defs = (customFields ?? []).filter((f) => f.resource === step.resource)
  const def = defs.find((f) => f.key === step.key)
  const items = defs.map((f) => ({ value: f.key, label: f.label }))
  // A field that was deleted since stays in the list, so the card still says what it was
  if (step.key && !def && customFields) items.unshift({ value: step.key, label: step.key })
  const start = (d: CustomFieldDefinition | undefined) => (d?.type === 'boolean' ? true : '')
  return (
    <>
      <h2 className="text-base font-semibold">Set a custom field</h2>
      <div className="flex gap-2" role="group" aria-label="Of the">
        {(['customer', 'order'] as const).map((r) => (
          <Chip
            key={r}
            active={step.resource === r}
            onClick={() => onChange({ ...step, resource: r, key: '', value: '' })}
            className="flex-1 capitalize"
          >
            {r}
          </Chip>
        ))}
      </div>
      {customFields && defs.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No {step.resource} has a custom field yet.{' '}
          <Link to="/admin/settings/custom-fields" className="underline">
            Add one under Settings → Custom fields
          </Link>
          .
        </p>
      ) : (
        <Pick
          value={step.key}
          onChange={(key) => onChange({ ...step, key, value: start(defs.find((f) => f.key === key)) })}
          items={items}
          placeholder="Pick a field"
          label="Field"
        />
      )}
      {def?.type === 'choice' && (
        <div className="flex flex-wrap gap-1.5">
          {def.options.map((o) => (
            <Chip
              key={o}
              active={step.value === o}
              onClick={() => onChange({ ...step, value: o })}
              className="px-2.5 py-1.5"
            >
              {o}
            </Chip>
          ))}
        </div>
      )}
      {def?.type === 'boolean' && (
        <div className="flex gap-2">
          {[
            [true, 'Yes'],
            [false, 'No'],
          ].map(([v, label]) => (
            <Chip
              key={String(v)}
              active={step.value === v}
              onClick={() => onChange({ ...step, value: v as boolean })}
              className="flex-1"
            >
              {label as string}
            </Chip>
          ))}
        </div>
      )}
      {def && def.type !== 'choice' && def.type !== 'boolean' && (
        <Input
          aria-label="Value"
          type={def.type === 'number' ? 'number' : 'text'}
          value={String(step.value)}
          placeholder="Value"
          onChange={(e) => {
            const raw = e.target.value
            onChange({
              ...step,
              value: def.type === 'number' && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw,
            })
          }}
        />
      )}
      <p className="text-xs text-muted-foreground">
        Sets it on the customer or order the event is about. If it already has that value, nothing changes.
      </p>
    </>
  )
}
