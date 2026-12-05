import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { PageHeader } from '@/components/admin/page-header'
import { AutomationsCard } from '@/screens/automations/automations-card'

export const Route = createFileRoute('/admin/automations/')({ component: AutomationsPage })
function AutomationsPage() {
  return (
    <Page>
      <PageHeader title="Automations" />
      <AutomationsCard />
    </Page>
  )
}
