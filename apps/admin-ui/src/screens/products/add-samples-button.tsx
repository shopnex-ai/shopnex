import { useMutation } from '@tanstack/react-query'
import { PackagePlusIcon } from 'lucide-react'
import { AddSampleButton } from '@/components/admin/add-sample-button'
import { orpc } from '@/lib/orpc'

// For an empty shop: a few demo products to try the admin and the storefront with
export function AddSamplesButton() {
  const add = useMutation(orpc.admin.products.addSamples.mutationOptions())
  return (
    <AddSampleButton
      icon={PackagePlusIcon}
      label="Add sample products"
      added="Sample products added"
      invalidate={orpc.admin.products.key()}
      onAdd={() => add.mutateAsync({})}
    />
  )
}
