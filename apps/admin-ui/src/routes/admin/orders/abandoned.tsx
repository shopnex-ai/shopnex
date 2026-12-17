import { createFileRoute } from '@tanstack/react-router'
import { AbandonedCheckoutList } from '@/screens/orders/abandoned-checkouts'
import { Page } from '@/components/admin/page'

export const Route = createFileRoute('/admin/orders/abandoned')({ component: AbandonedCheckoutsRoute })

function AbandonedCheckoutsRoute() {
  return (
    <Page>
      <AbandonedCheckoutList />
    </Page>
  )
}
