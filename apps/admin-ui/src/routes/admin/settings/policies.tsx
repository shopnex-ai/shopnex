import { createFileRoute } from '@tanstack/react-router'
import { PageHeader } from '@/components/admin/page-header'
import { PoliciesCard } from '@/screens/settings/policies-card'

export const Route = createFileRoute('/admin/settings/policies')({ component: PoliciesSettingsPage })
function PoliciesSettingsPage() {
  return (
    <>
      <PageHeader title="Policies" />
      <PoliciesCard />
    </>
  )
}
