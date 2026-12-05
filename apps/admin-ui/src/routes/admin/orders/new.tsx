import { createFileRoute } from '@tanstack/react-router'
import { NewOrder } from '@/screens/orders/new/new-order'

export const Route = createFileRoute('/admin/orders/new')({ component: NewOrderPage })
function NewOrderPage() {
  const { access } = Route.useRouteContext()
  return (
    <div className="mx-auto max-w-5xl">
      <NewOrder currency={access.tenant?.shop.currency ?? 'USD'} />
    </div>
  )
}
