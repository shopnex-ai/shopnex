import { createFileRoute, notFound } from '@tanstack/react-router'
import { customTemplateParam } from '@shopnex/email/contract'
import { CustomEmailEditor } from '@/screens/settings/notifications/custom-email-editor'

export const Route = createFileRoute('/admin/settings/notifications/custom/$id')({
  params: {
    parse: (params) => {
      const parsed = customTemplateParam.safeParse(params)
      if (!parsed.success) throw notFound()
      return parsed.data
    },
  },
  component: CustomEmailRoute,
})

function CustomEmailRoute() {
  const { id } = Route.useParams()
  return <CustomEmailEditor key={id} id={id} />
}
