import { createFileRoute } from '@tanstack/react-router'
import { FlowEditor } from '@/screens/automations/flow-editor'

export const Route = createFileRoute('/admin/automations/new')({ component: () => <FlowEditor /> })
