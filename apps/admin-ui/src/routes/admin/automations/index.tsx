import { createFileRoute } from '@tanstack/react-router'
import { Page } from '@/components/admin/page'
import { AutomationList } from '@/screens/automations/automation-list'

export const Route = createFileRoute('/admin/automations/')({ component: AutomationsPage })
function AutomationsPage() {
  return (
    <Page>
      <AutomationList />
    </Page>
  )
}
