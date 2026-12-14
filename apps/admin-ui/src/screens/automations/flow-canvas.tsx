// The automation drawn as a column of cards: the event on top, then each step, with a "+" between them. A branch splits into Yes
// and No and joins again. A card shows an icon and the one value that matters; the rest is in the panel beside it.
import { ClockIcon, LinkIcon, MailIcon, PlusIcon, SlidersHorizontalIcon, SplitIcon, ZapIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { Step } from '@shopnex/automations/steps'
import { cn } from 'cn'
import { conditionsText, topicLabel, waitText, type Draft, type Place } from './flow-model'

const CARD = 'w-64'

const TONES = {
  trigger: 'bg-foreground text-background',
  wait: 'bg-muted text-foreground',
  branch: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  send_email: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  set_field: 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-200',
  http_request: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200',
} as const

const ICONS = {
  trigger: ZapIcon,
  wait: ClockIcon,
  branch: SplitIcon,
  send_email: MailIcon,
  set_field: SlidersHorizontalIcon,
  http_request: LinkIcon,
} as const

function FlowCard({
  kind,
  title,
  subtitle,
  selected,
  problem,
  onClick,
}: {
  kind: keyof typeof TONES
  title: string
  subtitle?: string
  selected: boolean
  problem?: string
  onClick: () => void
}) {
  const Icon = ICONS[kind]
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        CARD,
        'relative flex items-center gap-3 rounded-xl bg-card p-3 text-left ring-1 transition-shadow outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'ring-2 ring-primary shadow-md' : 'ring-border shadow-xs hover:shadow-sm',
      )}
    >
      <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg', TONES[kind])}>
        <Icon className="size-[18px]" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold">{title}</span>
        {subtitle && <span className="block truncate text-xs text-muted-foreground">{subtitle}</span>}
      </span>
      {problem && (
        <span
          role="img"
          aria-label={problem}
          title={problem}
          className="absolute -top-1.5 -right-1.5 size-3.5 rounded-full bg-destructive ring-2 ring-card"
        />
      )}
    </button>
  )
}

const Line = ({ h = 12 }: { h?: number }) => <div className="w-0.5 bg-border" style={{ height: h }} />

const ADDABLE: { type: Step['type']; label: string; icon: keyof typeof ICONS }[] = [
  { type: 'send_email', label: 'Email', icon: 'send_email' },
  { type: 'wait', label: 'Wait', icon: 'wait' },
  { type: 'branch', label: 'Split', icon: 'branch' },
  { type: 'set_field', label: 'Set field', icon: 'set_field' },
  { type: 'http_request', label: 'Call URL', icon: 'http_request' },
]

// A line with a "+" on it: opens the kinds of step to put there
function Connector({ onAdd, allowBranch }: { onAdd: (type: Step['type']) => void; allowBranch: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex flex-col items-center" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
      <Line />
      <button
        type="button"
        aria-label="Add a step here"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex size-6 items-center justify-center rounded-full bg-card text-muted-foreground ring-1 ring-border outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <PlusIcon className="size-3" aria-hidden />
      </button>
      {open && (
        <div className="my-1.5 flex gap-1 rounded-xl bg-card p-1.5 shadow-lg ring-1 ring-border">
          {ADDABLE.filter((a) => allowBranch || a.type !== 'branch').map((a) => {
            const Icon = ICONS[a.icon]
            return (
              <button
                key={a.type}
                type="button"
                onClick={() => {
                  setOpen(false)
                  onAdd(a.type)
                }}
                className="flex w-14 flex-col items-center gap-1 rounded-lg px-1 py-2 text-[11px] font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Icon className="size-5" aria-hidden />
                {a.label}
              </button>
            )
          })}
        </div>
      )}
      <Line />
    </div>
  )
}

export function FlowCanvas({
  draft,
  selected,
  emailNames,
  problems,
  startProblem,
  onSelect,
  onAdd,
}: {
  draft: Draft
  /** The id of the selected step, or null for the event at the top */
  selected: string | null
  emailNames: ReadonlyMap<string, string>
  /** Why a step cannot be saved yet, by step id */
  problems: ReadonlyMap<string, string>
  startProblem?: string
  onSelect: (id: string | null) => void
  onAdd: (place: Place, index: number, type: Step['type']) => void
}) {
  const card = (step: Step): ReactNode => {
    const common = { selected: selected === step.id, problem: problems.get(step.id), onClick: () => onSelect(step.id) }
    switch (step.type) {
      case 'wait':
        return <FlowCard kind="wait" title={waitText(step.minutes)} {...common} />
      case 'send_email':
        return (
          <FlowCard
            kind="send_email"
            title={emailNames.get(step.templateId) ?? 'Pick an email'}
            subtitle={step.to || undefined}
            {...common}
          />
        )
      case 'set_field':
        return (
          <FlowCard
            kind="set_field"
            title={step.key || 'Pick a field'}
            subtitle={step.key ? `${step.resource} = ${String(step.value)}` : step.resource}
            {...common}
          />
        )
      case 'http_request':
        return <FlowCard kind="http_request" title={hostOf(step.url) || 'Enter a URL'} {...common} />
      case 'branch':
        return <FlowCard kind="branch" title={conditionsText(step.conditions)} {...common} />
    }
  }

  // The steps of a list, each with a "+" before it and one after the last
  const list = (steps: Step[], place: Place) => (
    <>
      {steps.map((step, i) => (
        <div key={step.id} className="flex flex-col items-center">
          <Connector allowBranch={!place.branch} onAdd={(type) => onAdd(place, i, type)} />
          {step.type === 'branch' ? branch(step) : card(step)}
        </div>
      ))}
      <Connector allowBranch={!place.branch} onAdd={(type) => onAdd(place, steps.length, type)} />
    </>
  )

  const branch = (step: Extract<Step, { type: 'branch' }>) => (
    <div className="flex flex-col items-center">
      {card(step)}
      <Line h={14} />
      {/* The bar joins the middles of the two columns */}
      <div className="h-0.5 bg-border" style={{ width: 'calc(16rem + 1.5rem)' }} />
      <div className="flex items-start gap-6">
        {(['then', 'else'] as const).map((side) => (
          <div key={side} className={cn(CARD, 'flex flex-col items-center')}>
            <Line h={14} />
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground">
              {side === 'then' ? 'Yes' : 'No'}
            </span>
            {list(step[side], { branch: step.id, side })}
          </div>
        ))}
      </div>
      <div className="h-0.5 bg-border" style={{ width: 'calc(16rem + 1.5rem)' }} />
    </div>
  )

  return (
    <div className="flex min-w-[34rem] flex-col items-center py-2">
      <FlowCard
        kind="trigger"
        title={topicLabel(draft.trigger)}
        subtitle={draft.conditions.length ? conditionsText(draft.conditions) : undefined}
        selected={selected === null}
        problem={startProblem}
        onClick={() => onSelect(null)}
      />
      {list(draft.steps, {})}
      <span className="size-2.5 rounded-full bg-border" aria-label="End" role="img" />
    </div>
  )
}

function hostOf(url: string) {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}
