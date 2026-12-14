// Every provider a setting can use, side by side (instead of a dropdown): a card each, the chosen one outlined.
// Used by Settings → Storage and Email. `icon` is a brand logo from simple-icons or a lucide icon.
import { CheckIcon, type LucideIcon } from 'lucide-react'
import type { SimpleIcon } from 'simple-icons'
import { cn } from '@/lib/utils'

export type ProviderIcon = LucideIcon | SimpleIcon

export function ProviderPicker<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string; icon: ProviderIcon }[]
  value: T
  onChange: (value: T) => void
}) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {options.map((option) => {
        const active = value === option.value
        const Icon = option.icon
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              'relative flex items-center gap-2.5 rounded-md border px-3 py-2.5 text-left text-sm font-medium hover:bg-muted/50',
              active && 'border-primary ring-1 ring-primary',
            )}
          >
            {'path' in Icon ? (
              <svg
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground"
              >
                <path d={Icon.path} />
              </svg>
            ) : (
              <Icon className="size-4 shrink-0 text-muted-foreground" />
            )}
            {option.label}
            {active && (
              <CheckIcon className="absolute top-1.5 right-1.5 size-3.5 rounded-full bg-primary p-0.5 text-primary-foreground" />
            )}
          </button>
        )
      })}
    </div>
  )
}
