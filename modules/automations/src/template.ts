// Reading a field of an event by its path, filling `{{ path }}` in a text, and checking conditions. No logic in a text on purpose:
// a merchant writes it, and it ends up in an email.
import type { Condition } from './steps'

export function getPath(source: unknown, path: string): unknown {
  let current = source
  for (const key of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined
    // Own properties only: `constructor` or `__proto__` are not fields of an event
    if (!Object.hasOwn(current, key)) return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

const show = (value: unknown) =>
  value === undefined || value === null
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value as string | number | boolean)

/** Replaces each `{{ path }}` with the field of the event, or nothing when it has none */
export function render(template: string, event: unknown) {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, path: string) => show(getPath(event, path)))
}

function compare(op: Condition['op'], actual: unknown, expected: Condition['value']) {
  if (op === 'exists') return actual !== undefined && actual !== null && actual !== ''
  if (expected === undefined) return false
  if (op === 'contains') return show(actual).toLowerCase().includes(String(expected).toLowerCase())
  if (op === 'eq') return show(actual) === String(expected)
  if (op === 'neq') return show(actual) !== String(expected)
  // Ordering compares numbers: a text that is not one (or a missing field) never matches
  const a =
    typeof actual === 'number' ? actual : typeof actual === 'string' && actual.trim() !== '' ? Number(actual) : NaN
  const b = typeof expected === 'number' ? expected : Number(expected)
  if (Number.isNaN(a) || Number.isNaN(b)) return false
  return op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b
}

/** Every condition holds for the event (no conditions: it always does) */
export const matches = (conditions: readonly Condition[], event: unknown) =>
  conditions.every((c) => compare(c.op, getPath(event, c.path), c.value))
