import { createFileRoute, notFound } from '@tanstack/react-router'
import { z } from 'zod'
import { FlowEditor } from '@/screens/automations/flow-editor'

const param = z.object({ id: z.uuid() })

export const Route = createFileRoute('/admin/automations/$id')({
  params: {
    parse: (params) => {
      const parsed = param.safeParse(params)
      if (!parsed.success) throw notFound()
      return parsed.data
    },
  },
  component: AutomationRoute,
})

function AutomationRoute() {
  const { id } = Route.useParams()
  return <FlowEditor id={id} />
}
