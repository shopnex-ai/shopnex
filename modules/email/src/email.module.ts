import { defineModule } from '@shopnex/kit'
import './email.hooks'
import {
  abandonedCheckouts as abandonedCheckoutRoutes,
  email as emailRoutes,
  emailTemplates as emailTemplateRoutes,
  notifications as notificationRoutes,
} from './email.router'
import {
  abandonedCartSettings,
  emailCustomTemplates,
  emailDeliveries,
  emailSettings,
  emailSuppressions,
  emailTemplates,
} from './email.schema'

// It sits above orders and carts: it reads them, and email_deliveries points at them
export const emailModule = defineModule({
  name: 'email',
  dependsOn: ['cart', 'catalog', 'core', 'customers', 'db', 'orders', 'rpc', 'storefront-sdk', 'tenancy', 'webhooks'],
  tables: {
    abandonedCartSettings,
    emailCustomTemplates,
    emailDeliveries,
    emailSettings,
    emailSuppressions,
    emailTemplates,
  },
  router: {
    abandonedCheckouts: abandonedCheckoutRoutes,
    email: emailRoutes,
    notifications: notificationRoutes,
    templates: emailTemplateRoutes,
  },
})
