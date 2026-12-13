// Forms validate with the same zod schemas the API uses (each module's `contract`), so the browser
// rejects exactly what the server would — before a round trip.
import { zodResolver } from '@hookform/resolvers/zod'
import { ORPCError } from '@orpc/client'
import { useEffect, useId, useState, type ComponentProps, type ReactNode } from 'react'
import {
  useController,
  useForm,
  type Control,
  type FieldPath,
  type FieldValues,
  type UseFormProps,
  type UseFormReturn,
} from 'react-hook-form'
import { CircleHelpIcon } from 'lucide-react'
import type { z } from 'zod'
import { cn } from 'cn'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { formatMinorInput, toMinor } from '@/lib/money'
import '@/lib/zod-messages'

export function useZodForm<TInput extends FieldValues, TOutput extends FieldValues>(
  schema: z.ZodType<TOutput, TInput>,
  props?: Omit<UseFormProps<TInput, unknown, TOutput>, 'resolver'>,
) {
  return useForm<TInput, unknown, TOutput>({ ...props, resolver: zodResolver(schema) })
}

// Fields don't care about the form's transformed (output) type
type AnyForm<T extends FieldValues> = UseFormReturn<T, any, any>

type BaseFieldProps<T extends FieldValues> = {
  control: Control<T, any, any>
  name: FieldPath<T>
  label: string
  description?: ReactNode
}

/** Class for a label of a required field: an asterisk after the text */
export const REQUIRED_MARK =
  "after:-ml-1 after:text-muted-foreground after:content-['*'] group-data-[invalid=true]/field:after:text-destructive"

// Label + control + description + error, wired for accessibility
function FieldShell({
  id,
  label,
  description,
  error,
  required,
  count,
  children,
}: {
  id: string
  label: string
  description?: ReactNode
  error?: { message?: string }
  /** Length so far and the usual target: a hint that turns to a warning past the target, never a limit */
  count?: { length: number; target: number }
  /** Marks the label with an asterisk (drawn by CSS, so the accessible name stays the label) */
  required?: boolean
  children: ReactNode
}) {
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id} className={required ? REQUIRED_MARK : undefined}>
        {label}
      </FieldLabel>
      {children}
      {description && <FieldDescription>{description}</FieldDescription>}
      {count && (
        <p
          className={cn(
            'text-xs tabular-nums',
            count.length > count.target ? 'text-amber-600 dark:text-amber-500' : 'text-muted-foreground',
          )}
        >
          {count.length} / {count.target}
        </p>
      )}
      <FieldError errors={[error]} />
    </Field>
  )
}

// Characters typed, or the placeholder's (what the page falls back to) while the field is empty
const countOf = (value: unknown, placeholder: string | undefined, target: number | undefined) =>
  target ? { length: (String(value ?? '') || placeholder || '').length, target } : undefined

type TextFieldProps<T extends FieldValues> = BaseFieldProps<T> & {
  /** Empty input becomes null (for nullable columns) instead of '' */
  nullable?: boolean
  /** A "?" inside the field that explains it on hover or focus */
  hint?: string
  /** Shows "length / target" under the field (e.g. 60 for a page title) */
  target?: number
  /** Called with the new text just before the form's value changes (so the old one is still readable) */
  onValueChange?: (value: string) => void
} & Omit<ComponentProps<'input'>, 'name' | 'value' | 'defaultValue' | 'onChange' | 'onBlur'>

export function TextField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  nullable,
  required,
  hint,
  target,
  onValueChange,
  ...inputProps
}: TextFieldProps<T>) {
  const id = useId()
  const { field, fieldState } = useController({ control, name })
  const input = (
    <Input
      {...inputProps}
      className={hint ? cn('pr-9', inputProps.className) : inputProps.className}
      required={required}
      id={id}
      ref={field.ref}
      name={field.name}
      value={field.value ?? ''}
      onBlur={field.onBlur}
      onChange={(e) => {
        onValueChange?.(e.target.value)
        field.onChange(nullable && e.target.value === '' ? null : e.target.value)
      }}
      aria-invalid={fieldState.invalid || undefined}
    />
  )
  return (
    <FieldShell
      id={id}
      label={label}
      description={description}
      error={fieldState.error}
      required={required}
      count={countOf(field.value, inputProps.placeholder, target)}
    >
      {hint ? (
        <div className="relative">
          {input}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label="More information"
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                />
              }
            >
              <CircleHelpIcon className="size-4" />
            </TooltipTrigger>
            <TooltipContent side="top" align="end">
              {hint}
            </TooltipContent>
          </Tooltip>
        </div>
      ) : (
        input
      )}
    </FieldShell>
  )
}

export function TextareaField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  nullable,
  target,
  ...props
}: BaseFieldProps<T> & { nullable?: boolean; target?: number } & Omit<
    ComponentProps<'textarea'>,
    'name' | 'value' | 'defaultValue' | 'onChange' | 'onBlur'
  >) {
  const id = useId()
  const { field, fieldState } = useController({ control, name })
  return (
    <FieldShell
      id={id}
      label={label}
      description={description}
      error={fieldState.error}
      count={countOf(field.value, props.placeholder, target)}
    >
      <Textarea
        {...props}
        id={id}
        ref={field.ref}
        name={field.name}
        value={field.value ?? ''}
        onBlur={field.onBlur}
        onChange={(e) => field.onChange(nullable && e.target.value === '' ? null : e.target.value)}
        aria-invalid={fieldState.invalid || undefined}
      />
    </FieldShell>
  )
}

export function SelectField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  options,
}: BaseFieldProps<T> & { options: readonly { value: string; label: string }[] }) {
  const id = useId()
  const { field, fieldState } = useController({ control, name })
  return (
    <FieldShell id={id} label={label} description={description} error={fieldState.error}>
      <Select items={options} value={field.value ?? null} onValueChange={(value) => field.onChange(value)}>
        <SelectTrigger id={id} ref={field.ref} onBlur={field.onBlur} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FieldShell>
  )
}

/** string[] edited as comma-separated text ("summer, linen") */
export function TagsField<T extends FieldValues>({ control, name, label, description }: BaseFieldProps<T>) {
  const id = useId()
  const { field, fieldState } = useController({ control, name })
  const joined = ((field.value as string[] | undefined) ?? []).join(', ')
  // Local text so typing a trailing comma/space isn't normalized away mid-edit
  const [text, setText] = useState(joined)
  useEffect(() => setText((current) => (split(current).join(', ') === joined ? current : joined)), [joined])
  return (
    <FieldShell id={id} label={label} description={description} error={fieldState.error}>
      <Input
        id={id}
        ref={field.ref}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          field.onChange(split(e.target.value))
        }}
        onBlur={() => {
          setText(joined)
          field.onBlur()
        }}
        aria-invalid={fieldState.invalid || undefined}
      />
    </FieldShell>
  )
}

const split = (text: string) =>
  text
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)

/**
 * Integer minor units edited as a decimal amount in the currency's own digits ("19.99", "1000" for yen).
 * `nullable`: empty means null (e.g. no compare-at price).
 */
export function MoneyField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  currency,
  nullable,
}: BaseFieldProps<T> & { currency: string; nullable?: boolean }) {
  const id = useId()
  const { field, fieldState } = useController({ control, name })
  // While the user types junk the form value is that raw string (so zod can report it); only a real
  // number is formatted back into the input, otherwise "abc" would be overwritten with "NaN".
  const value = field.value as number | string | null | undefined
  const cents = typeof value === 'number' && Number.isFinite(value) ? value : null
  const formatted = formatMinorInput(cents, currency)
  const [text, setText] = useState(formatted)
  useEffect(() => {
    if (typeof value === 'string') return
    setText((current) => (toMinor(current, currency) === cents ? current : formatted))
  }, [value, cents, formatted, currency])
  return (
    <FieldShell id={id} label={label} description={description} error={fieldState.error}>
      <div className="relative">
        <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-xs text-muted-foreground">
          {currency}
        </span>
        <Input
          id={id}
          ref={field.ref}
          inputMode="decimal"
          value={text}
          className="pl-12 tabular-nums"
          onChange={(e) => {
            setText(e.target.value)
            const next = toMinor(e.target.value, currency)
            if (next === null)
              field.onChange(nullable ? null : undefined) // empty: null, or "required"
            else if (Number.isNaN(next))
              field.onChange(e.target.value) // junk: zod reports "expected number"
            else field.onChange(next)
          }}
          onBlur={() => {
            if (Number.isFinite(toMinor(text, currency)) && toMinor(text, currency) !== null) setText(formatted)
            field.onBlur()
          }}
          aria-invalid={fieldState.invalid || undefined}
        />
      </div>
    </FieldShell>
  )
}

/** Whole number; `nullable`: empty means null (e.g. stock not tracked) */
export function IntegerField<T extends FieldValues>(
  props: BaseFieldProps<T> & { nullable?: boolean } & Pick<ComponentProps<'input'>, 'placeholder' | 'min' | 'disabled'>,
) {
  return <NumberField {...props} step={1} />
}

/** Number, decimals allowed unless `step` says otherwise (e.g. a tax rate of 8.875) */
export function NumberField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  nullable,
  step = 'any',
  ...props
}: BaseFieldProps<T> & { nullable?: boolean } & Pick<
    ComponentProps<'input'>,
    'placeholder' | 'min' | 'max' | 'step' | 'disabled'
  >) {
  const id = useId()
  const { field, fieldState } = useController({ control, name })
  return (
    <FieldShell id={id} label={label} description={description} error={fieldState.error}>
      <Input
        {...props}
        id={id}
        ref={field.ref}
        type="number"
        inputMode={step === 1 ? 'numeric' : 'decimal'}
        step={step}
        value={field.value ?? ''}
        className="tabular-nums"
        onBlur={field.onBlur}
        onChange={(e) => field.onChange(e.target.value === '' ? (nullable ? null : undefined) : e.target.valueAsNumber)}
        aria-invalid={fieldState.invalid || undefined}
      />
    </FieldShell>
  )
}

/** Date + time in the browser's time zone; empty means null */
export function DateTimeField<T extends FieldValues>({ control, name, label, description }: BaseFieldProps<T>) {
  const id = useId()
  const { field, fieldState } = useController({ control, name })
  const value = field.value as Date | string | null | undefined
  return (
    <FieldShell id={id} label={label} description={description} error={fieldState.error}>
      <Input
        id={id}
        ref={field.ref}
        type="datetime-local"
        value={value ? toLocalInput(new Date(value)) : ''}
        onBlur={field.onBlur}
        onChange={(e) => field.onChange(e.target.value ? new Date(e.target.value) : null)}
        aria-invalid={fieldState.invalid || undefined}
      />
    </FieldShell>
  )
}

// Date → "2026-10-21T14:30" (local time, what datetime-local inputs take)
function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** boolean as a checkbox, label beside it */
export function CheckboxField<T extends FieldValues>({
  control,
  name,
  label,
  description,
  disabled,
}: BaseFieldProps<T> & { disabled?: boolean }) {
  const id = useId()
  const { field, fieldState } = useController({ control, name })
  return (
    <Field data-invalid={fieldState.error ? true : undefined}>
      <label htmlFor={id} className="flex items-center gap-2 text-[13px] font-medium">
        <input
          id={id}
          ref={field.ref}
          type="checkbox"
          name={field.name}
          checked={Boolean(field.value)}
          disabled={disabled}
          onBlur={field.onBlur}
          onChange={(e) => field.onChange(e.target.checked)}
          className="size-4 accent-brand"
        />
        {label}
      </label>
      {description && <FieldDescription>{description}</FieldDescription>}
      <FieldError errors={[fieldState.error]} />
    </Field>
  )
}

/** Form-level error (set by `setServerError` when it can't be tied to a field) */
export function FormError<T extends FieldValues>({ form }: { form: AnyForm<T> }) {
  const message = form.formState.errors.root?.message
  return message ? <FieldError>{message}</FieldError> : null
}

/**
 * Shows an API error on the form: on a field when `fieldFor` maps its code (e.g. CONFLICT → email),
 * otherwise as the form-level error.
 */
export function setServerError<T extends FieldValues>(
  form: AnyForm<T>,
  error: unknown,
  fieldFor?: Partial<Record<string, FieldPath<T>>>,
) {
  const message = error instanceof Error ? error.message : 'Something went wrong'
  const field = error instanceof ORPCError ? fieldFor?.[error.code] : undefined
  form.setError(field ?? 'root', { message })
}
