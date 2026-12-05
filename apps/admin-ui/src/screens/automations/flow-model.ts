// What the flow editor does to an automation, as plain functions on its data: adding, removing and replacing steps, saying in a few
// words what a step does, and what is still missing from one. No React here, so the rules can be tested without a screen.
import {
  allSteps,
  type ActionStep,
  type AutomationTrigger,
  type Condition,
  type ConditionOperator,
  type Step,
} from '@shopnex/automations/steps'

/** The automation as the editor holds it while it is being drawn: the same shape the API takes */
export interface Draft {
  name: string
  trigger: AutomationTrigger
  conditions: Condition[]
  steps: Step[]
  active: boolean
}

/** Where a step goes: the main list, or one side of a branch */
export type Place = { branch?: undefined } | { branch: string; side: 'then' | 'else' }

export const newId = () => crypto.randomUUID()

export const emptyCondition = (): Condition => ({ path: '', op: 'eq', value: '' })

export function newStep(type: Step['type']): Step {
  const id = newId()
  switch (type) {
    case 'wait':
      return { id, type, minutes: 60 }
    case 'send_email':
      return { id, type, templateId: '', to: '{{ email }}' }
    case 'http_request':
      return { id, type, url: '' }
    case 'set_field':
      return { id, type, resource: 'customer', key: '', value: '' }
    case 'branch':
      return { id, type, conditions: [emptyCondition()], then: [], else: [] }
  }
}

const isAction = (step: Step): step is ActionStep => step.type !== 'branch'

/** The steps with `step` added at `index` of the place. A branch cannot go inside another branch: that leaves the steps as they are. */
export function insertStep(steps: Step[], place: Place, index: number, step: Step): Step[] {
  const put = <T extends Step>(list: T[], item: T) => [...list.slice(0, index), item, ...list.slice(index)]
  if (!place.branch) return put(steps, step)
  if (!isAction(step)) return steps
  return steps.map((s) =>
    s.type === 'branch' && s.id === place.branch ? { ...s, [place.side]: put(s[place.side], step) } : s,
  )
}

/** The steps without the step with this id (a branch takes its own steps with it) */
export function removeStep(steps: Step[], id: string): Step[] {
  return steps
    .filter((s) => s.id !== id)
    .map((s) =>
      s.type === 'branch'
        ? { ...s, then: s.then.filter((t) => t.id !== id), else: s.else.filter((t) => t.id !== id) }
        : s,
    )
}

/** The steps with the one that has `next.id` replaced by `next`. A step is never replaced by one of another kind of place (a branch inside a branch). */
export function replaceStep(steps: Step[], next: Step): Step[] {
  return steps.map((s) => {
    if (s.id === next.id) return next
    if (s.type !== 'branch' || !isAction(next)) return s
    return {
      ...s,
      then: s.then.map((t) => (t.id === next.id ? next : t)),
      else: s.else.map((t) => (t.id === next.id ? next : t)),
    }
  })
}

export const findStep = (steps: Step[], id: string) => allSteps(steps).find((s) => s.id === id)

// ---- Words

const WORD = /([a-z0-9])([A-Z])/g

/** `customer.firstName` → "Customer › first name": what the editor shows for a field of the event */
export function fieldLabel(path: string) {
  const words = path.split('.').map((p) => p.replace(WORD, '$1 $2').toLowerCase())
  const text = words.join(' › ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** `order.paid` → "Order paid" */
export function topicLabel(topic: string) {
  const text = topic.replace('.', ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export const OPERATOR_SYMBOLS: Record<ConditionOperator, string> = {
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  contains: 'contains',
  exists: 'has a value',
}

export const conditionText = (c: Condition) =>
  c.path === ''
    ? 'a condition'
    : c.op === 'exists'
      ? `${fieldLabel(c.path)} has a value`
      : `${fieldLabel(c.path)} ${OPERATOR_SYMBOLS[c.op]} ${String(c.value ?? '')}`.trim()

export const conditionsText = (list: Condition[]) =>
  list.length ? list.map(conditionText).join(' and ') : 'a condition'

export const UNIT_MINUTES = { minutes: 1, hours: 60, days: 1440 } as const
export type WaitUnit = keyof typeof UNIT_MINUTES

/** 4320 minutes → 3 days: the largest unit that divides it evenly */
export function waitParts(minutes: number): { n: number; unit: WaitUnit } {
  const unit: WaitUnit = minutes % 1440 === 0 ? 'days' : minutes % 60 === 0 ? 'hours' : 'minutes'
  return { n: minutes / UNIT_MINUTES[unit], unit }
}

export function waitText(minutes: number) {
  const { n, unit } = waitParts(minutes)
  return `${n} ${n === 1 ? unit.slice(0, -1) : unit}`
}

const host = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** What a step does, in a few words (the sentence on top of the editor, and the cards) */
export function stepText(step: Step, emailNames: ReadonlyMap<string, string>) {
  switch (step.type) {
    case 'wait':
      return `wait ${waitText(step.minutes)}`
    case 'send_email':
      return `email “${emailNames.get(step.templateId) ?? '…'}” to ${step.to || '…'}`
    case 'http_request':
      return `call ${step.url ? host(step.url) : 'a URL'}`
    case 'set_field':
      return `set ${step.resource} ${step.key || 'field'} to ${String(step.value) || '…'}`
    case 'branch':
      return `if ${conditionsText(step.conditions)}`
  }
}

// ---- What is still missing

/** Why a condition cannot be saved yet, or undefined */
export function conditionProblem(c: Condition) {
  if (c.path === '') return 'Pick a field'
  if (c.op !== 'exists' && (c.value === undefined || c.value === '')) return 'Give the condition a value'
  return undefined
}

/** Why a step cannot be saved yet, or undefined */
export function stepProblem(step: Step): string | undefined {
  switch (step.type) {
    case 'wait':
      return Number.isInteger(step.minutes) && step.minutes >= 1 ? undefined : 'Wait at least a minute'
    case 'send_email':
      return !step.templateId ? 'Pick an email' : step.to.trim() === '' ? 'Say who gets it' : undefined
    case 'http_request':
      return /^https?:\/\/\S+$/.test(step.url) ? undefined : 'Enter a URL that starts with https://'
    case 'set_field':
      return step.key === '' ? 'Pick a field' : step.value === '' ? 'Give it a value' : undefined
    case 'branch':
      return step.conditions.map(conditionProblem).find(Boolean)
  }
}

/** The first thing keeping the automation from being saved: which step (null: the start) and why */
export function firstProblem(draft: Draft): { id: string | null; message: string } | undefined {
  const start = draft.conditions.map(conditionProblem).find(Boolean)
  if (start) return { id: null, message: start }
  for (const step of allSteps(draft.steps)) {
    const message = stepProblem(step)
    if (message) return { id: step.id, message }
  }
  return undefined
}
