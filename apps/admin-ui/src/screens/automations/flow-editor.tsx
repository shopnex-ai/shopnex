// Edit one automation as a flow: the sentence it reads as, the cards it is drawn with, and the controls of the selected card.
// `id` omitted: a new one.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { allSteps, type Step } from '@shopnex/automations/steps'
import { Page } from '@/components/admin/page'
import { PageHeader } from '@/components/admin/page-header'
import { UnsavedBar } from '@/components/admin/unsaved-bar'
import { LoadError } from '@/components/not-found'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc, type Outputs } from '@/lib/orpc'
import { cn } from 'cn'
import { FlowCanvas } from './flow-canvas'
import {
  conditionProblem,
  conditionsText,
  findStep,
  firstProblem,
  insertStep,
  newStep,
  removeStep,
  replaceStep,
  stepProblem,
  stepText,
  topicLabel,
  type Draft,
  type Place,
} from './flow-model'
import { StepInspector, TriggerInspector } from './flow-inspector'
import { RunsSheet } from './runs-sheet'

type Automation = Outputs['admin']['automations']['get']

const BACK = { to: '/admin/automations', label: 'Automations' } as const

const toDraft = (a: Automation): Draft => ({
  name: a.name,
  trigger: a.trigger,
  conditions: a.conditions,
  steps: a.steps,
  active: a.active,
})

const blank = (): Draft => ({
  name: '',
  trigger: 'order.paid',
  conditions: [],
  steps: [newStep('send_email')],
  active: false,
})

export function FlowEditor({ id }: { id?: string }) {
  const { data, error } = useQuery({
    ...orpc.admin.automations.get.queryOptions({ input: { id: id! } }),
    enabled: !!id,
  })
  if (id && error) return <LoadError error={error} noun="Automation" back={BACK} />
  if (id && !data) return <Skeleton className="h-96 w-full" />
  return <Editor key={id ?? 'new'} id={id} initial={data ? toDraft(data) : blank()} />
}

function Editor({ id, initial }: { id?: string; initial: Draft }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [draft, setDraft] = useState(initial)
  const [saved, setSaved] = useState(initial)
  // The id of the selected step, or null for the event at the top
  const [selected, setSelected] = useState<string | null>(null)

  const create = useMutation(orpc.admin.automations.create.mutationOptions())
  const update = useMutation(orpc.admin.automations.update.mutationOptions())

  // What the event carries (conditions pick from it), the shop's own emails and its custom fields (steps pick from them)
  const eventFields = useQuery({
    ...orpc.admin.automations.fields.queryOptions({ input: { trigger: draft.trigger } }),
    placeholderData: keepPreviousData,
  })
  const templates = useQuery(orpc.admin.emailTemplates.list.queryOptions())
  const customFields = useQuery(orpc.admin.customFields.list.queryOptions({ input: {} }))

  const emailNames = new Map((templates.data ?? []).map((t) => [t.id, t.name]))
  const steps = allSteps(draft.steps)
  const problems = new Map(
    steps.flatMap((s) => [[s.id, stepProblem(s)] as const]).filter(([, p]) => p) as [string, string][],
  )
  const startProblem = draft.conditions.map(conditionProblem).find(Boolean)
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const step = selected ? findStep(draft.steps, selected) : undefined

  const patch = (next: Partial<Draft>) => setDraft((d) => ({ ...d, ...next }))
  const add = (place: Place, index: number, type: Step['type']) => {
    const created = newStep(type)
    setDraft((d) => ({ ...d, steps: insertStep(d.steps, place, index, created) }))
    setSelected(created.id)
  }

  const save = async () => {
    if (update.isPending || create.isPending) return
    if (draft.name.trim() === '') return void toast.error('Give the automation a name')
    const problem = firstProblem(draft)
    if (problem) {
      setSelected(problem.id)
      return void toast.error(problem.message)
    }
    try {
      if (id) {
        const next = await update.mutateAsync({ id, ...draft })
        setDraft(toDraft(next))
        setSaved(toDraft(next))
        toast.success('Automation saved')
      } else {
        const next = await create.mutateAsync(draft)
        toast.success('Automation created')
        await navigate({ to: '/admin/automations/$id', params: { id: next.id }, replace: true })
      }
      await queryClient.invalidateQueries({ queryKey: orpc.admin.automations.key() })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save')
    }
  }

  const inBranch = step?.type === 'branch' ? step.then.length + step.else.length : 0

  return (
    <Page width="wide">
      <PageHeader
        back={BACK}
        title={id ? saved.name : 'Create automation'}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {id && <RunsSheet automation={{ id, name: saved.name, steps: saved.steps }} />}
            {id && <DeleteAutomation id={id} name={saved.name} />}
            <Switch checked={draft.active} onChange={(active) => patch({ active })} />
          </div>
        }
      />
      {id && (
        <UnsavedBar
          dirty={dirty}
          saving={update.isPending}
          onDiscard={() => {
            setDraft(saved)
            setSelected(null)
          }}
          onSave={save}
        />
      )}

      <Card>
        <CardContent className="space-y-4">
          <Field>
            <FieldLabel htmlFor="automation-name">Name</FieldLabel>
            <Input
              id="automation-name"
              value={draft.name}
              placeholder="Thank customers after a big order"
              autoComplete="off"
              onChange={(e) => patch({ name: e.target.value })}
            />
          </Field>
          <Sentence
            draft={draft}
            emailNames={emailNames}
            problems={problems}
            selected={selected}
            onSelect={setSelected}
          />
        </CardContent>
      </Card>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardContent className="overflow-x-auto">
            <FlowCanvas
              draft={draft}
              selected={selected}
              emailNames={emailNames}
              problems={problems}
              startProblem={startProblem}
              onSelect={setSelected}
              onAdd={add}
            />
          </CardContent>
        </Card>
        <Card className="lg:sticky lg:top-4">
          <CardContent className="flex flex-col gap-4">
            {step ? (
              <StepInspector
                key={step.id}
                step={step}
                fields={eventFields.data ?? []}
                ready={eventFields.isSuccess}
                templates={templates.data}
                customFields={customFields.data}
                onChange={(next) => setDraft((d) => ({ ...d, steps: replaceStep(d.steps, next) }))}
                onRemove={() => {
                  setDraft((d) => ({ ...d, steps: removeStep(d.steps, step.id) }))
                  setSelected(null)
                }}
                confirmRemove={
                  inBranch > 0 ? `Remove the split and its ${inBranch} step${inBranch === 1 ? '' : 's'}?` : undefined
                }
              />
            ) : (
              <TriggerInspector
                draft={draft}
                fields={eventFields.data ?? []}
                ready={eventFields.isSuccess}
                onChange={patch}
              />
            )}
          </CardContent>
        </Card>
      </div>
      {!id && (
        <div className="flex justify-end">
          <Button data-ph-capture="create-automation" disabled={create.isPending} onClick={save}>
            {create.isPending ? 'Creating…' : 'Create automation'}
          </Button>
        </div>
      )}
    </Page>
  )
}

function DeleteAutomation({ id, name }: { id: string; name: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const remove = useMutation(orpc.admin.automations.delete.mutationOptions())

  async function onDelete() {
    try {
      await remove.mutateAsync({ id })
      await queryClient.invalidateQueries({ queryKey: orpc.admin.automations.key() })
      toast.success('Automation deleted')
      await navigate(BACK)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete the automation')
      setOpen(false)
    }
  }

  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Delete
      </Button>
      <Dialog open={open} onOpenChange={(next) => !remove.isPending && setOpen(next)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete “{name}”?</DialogTitle>
            <DialogDescription>Runs that are still waiting are cancelled. This cannot be undone.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={remove.isPending} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={remove.isPending} onClick={() => void onDelete()}>
              {remove.isPending ? 'Deleting…' : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function Switch({ checked, onChange }: { checked: boolean; onChange: (next: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">{checked ? 'On' : 'Draft'}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label="Turn on"
        onClick={() => onChange(!checked)}
        className={cn(
          'flex h-6 w-11 items-center rounded-full p-0.5 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
          checked ? 'bg-emerald-600' : 'bg-border',
        )}
      >
        <span className={cn('size-5 rounded-full bg-white shadow transition-transform', checked && 'translate-x-5')} />
      </button>
    </label>
  )
}

// ---- The sentence

function SentenceChip({
  children,
  active,
  problem,
  onClick,
}: {
  children: ReactNode
  active: boolean
  problem?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      title={problem}
      onClick={onClick}
      className={cn(
        'rounded-md px-2 py-1 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring',
        active ? 'bg-primary/10 text-primary ring-1 ring-primary' : 'bg-muted hover:bg-muted/70',
        problem && 'text-destructive',
      )}
    >
      {children}
    </button>
  )
}

// The whole automation as one line, each part a chip that selects its card
function Sentence({
  draft,
  emailNames,
  problems,
  selected,
  onSelect,
}: {
  draft: Draft
  emailNames: ReadonlyMap<string, string>
  problems: ReadonlyMap<string, string>
  selected: string | null
  onSelect: (id: string | null) => void
}) {
  const chip = (s: Step) => (
    <SentenceChip key={s.id} active={selected === s.id} problem={problems.get(s.id)} onClick={() => onSelect(s.id)}>
      {stepText(s, emailNames)}
    </SentenceChip>
  )
  const word = (text: string, key: string) => (
    <span key={key} className="text-sm text-muted-foreground">
      {text}
    </span>
  )
  return (
    <div className="flex flex-wrap items-center gap-2 leading-tight">
      {word('When', 'when')}
      <SentenceChip active={selected === null} onClick={() => onSelect(null)}>
        {topicLabel(draft.trigger)}
      </SentenceChip>
      {draft.conditions.length > 0 && (
        <>
          {word('and', 'and')}
          <SentenceChip active={false} onClick={() => onSelect(null)}>
            {conditionsText(draft.conditions)}
          </SentenceChip>
        </>
      )}
      {draft.steps.map((s) =>
        s.type === 'branch' ? (
          <span key={s.id} className="contents">
            {word('→', `${s.id}-a`)}
            {chip(s)}
            {s.then.length > 0 && word('then', `${s.id}-t`)}
            {s.then.map(chip)}
            {s.else.length > 0 && word('otherwise', `${s.id}-e`)}
            {s.else.map(chip)}
          </span>
        ) : (
          <span key={s.id} className="contents">
            {word('→', `${s.id}-a`)}
            {chip(s)}
          </span>
        ),
      )}
    </div>
  )
}
