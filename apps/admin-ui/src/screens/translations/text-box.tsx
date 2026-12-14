// A line of text next to its translation: the same box on both sides, growing with the text and as tall as its partner, so a long
// original and its (still empty) translation line up. The original is read-only.
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'

const box = 'h-full min-h-9 resize-none py-1.5 text-sm'

export function OriginalBox({ value, empty }: { value: string; empty?: string }) {
  return (
    <Textarea
      readOnly
      tabIndex={-1}
      rows={1}
      value={value}
      placeholder={empty}
      aria-label="Original"
      className={cn(box, 'bg-muted text-muted-foreground shadow-none')}
    />
  )
}

export function TranslationBox({
  id,
  value,
  onChange,
  placeholder,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
}) {
  return (
    <Textarea
      id={id}
      rows={1}
      value={value}
      maxLength={1000}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value.replace(/\n/g, ' '))}
      className={box}
    />
  )
}
