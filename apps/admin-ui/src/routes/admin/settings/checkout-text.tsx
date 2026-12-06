import { createFileRoute } from '@tanstack/react-router'
import { PageHeader } from '@/components/admin/page-header'
import { CheckoutTextCard } from '@/screens/settings/checkout-text-card'

export const Route = createFileRoute('/admin/settings/checkout-text')({ component: CheckoutTextPage })
function CheckoutTextPage() {
  return (
    <>
      <PageHeader title="Checkout text" />
      <CheckoutTextCard />
    </>
  )
}
