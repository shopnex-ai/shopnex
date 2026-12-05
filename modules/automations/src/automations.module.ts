import { defineModule } from '@shopnex/kit'
import './automations.hooks'
import { automations as automationRoutes } from './automations.router'
import { automationRuns, automations } from './automations.schema'

// It sits above webhooks: it listens to the events they carry. A step that writes to someone gets email from the server (see Deps),
// so the module never imports it
export const automationsModule = defineModule({
  name: 'automations',
  dependsOn: ['core', 'db', 'rpc', 'webhooks'],
  tables: { automations, automationRuns },
  router: automationRoutes,
})
