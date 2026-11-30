import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import type { LucideIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'

/** For an empty list: adds a few labelled samples to try the admin and checkout with, then refreshes the list */
export function AddSampleButton({
  label,
  added,
  onAdd,
  invalidate,
  icon: Icon,
}: {
  /** "Add sample products" */
  label: string
  /** Toast on success: "Sample products added" */
  added: string
  onAdd: () => Promise<unknown>
  /** The list's query key, refetched after adding */
  invalidate: QueryKey
  icon?: LucideIcon
}) {
  const queryClient = useQueryClient()
  const [pending, setPending] = useState(false)

  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={async () => {
        setPending(true)
        try {
          await onAdd()
          await queryClient.invalidateQueries({ queryKey: invalidate })
          toast.success(added)
        } catch {
          toast.error(`Could not add the samples`)
        } finally {
          setPending(false)
        }
      }}
    >
      {Icon && <Icon />}
      {pending ? 'Adding…' : label}
    </Button>
  )
}
