import { db } from '@shopnex/db'
import type { Conn } from '@shopnex/db'
import { z } from 'zod'
import { createProcedures, pagination } from '@shopnex/rpc'
import { ORPCError } from '@orpc/server'
import {
  abandonedCheckoutOutput,
  abandonedCartSettingsInput,
  abandonedCartSettingsOutput,
  appEmailInput,
  appEmailOutput,
  customTemplateCreateInput,
  customTemplateInput,
  customTemplateListItemOutput,
  customTemplateOutput,
  customTemplateParam,
  emailInput,
  emailSettingsOutput,
  notificationDeliveryOutput,
  notificationListItemOutput,
  notificationOutput,
  notificationParam,
  notificationPreviewOutput,
  notificationTestOutput,
  smtpInput,
  templateInput,
  templatePatchInput,
  testResultOutput,
} from './email.contract'
import * as abandonedCartService from './abandoned-settings'
import * as abandonedCheckoutService from './abandoned-checkouts'
import { sendForApp } from './app-email'
import * as customTemplateService from './custom-templates'
import * as emailService from './email'
import * as notificationService from './notifications'

const { shopManager, emailApp, scoped } = createProcedures()
const readOrders = scoped('read_orders')

// Settings → Email: how the shop sends email (off, or an SMTP server). Owners and admins only; the password
// is write-only.
export const email = {
  get: shopManager
    .route({ method: 'GET', path: '/admin/email' })
    .output(emailSettingsOutput)
    .handler(({ context }) => emailService.getSettings(context.shop.id, db)),
  // Turning SMTP on checks the login first and fails if the server refuses it
  update: shopManager
    .route({ method: 'PUT', path: '/admin/email' })
    .output(emailSettingsOutput)
    .input(emailInput)
    .handler(({ input, context }) =>
      input.provider === 'off'
        ? emailService.turnOff(context.shop.id, db)
        : emailService.useSmtp(context.shop.id, { ...input.smtp, password: input.smtp.password || undefined }, db),
    ),
  // Logs in and sends a test message to the signed-in staff member, without saving anything
  test: shopManager
    .route({ method: 'POST', path: '/admin/email/test' })
    .output(testResultOutput)
    .input(smtpInput)
    .handler(({ input, context }) =>
      emailService.test(context.shop.id, { ...input, password: input.password || undefined }, context.user.email, db),
    ),
  // Apps (scope write_email, an app's own token): email one customer of the shop through these settings
  send: emailApp
    .route({ method: 'POST', path: '/admin/email/send' })
    .output(appEmailOutput)
    .input(appEmailInput)
    .handler(({ input, context }) => sendForApp(context.shop.id, context.appId, input, db)),
}

// Settings → Notifications: the Liquid of the emails ShopNex sends (order confirmation, shipping…), with a
// preview, a test send and the recent emails. Owners and admins only.
export const notifications = {
  list: shopManager
    .route({ method: 'GET', path: '/admin/notifications' })
    .output(z.array(notificationListItemOutput))
    .handler(({ context }) => notificationService.list(context.shop.id, db)),
  // Declared before {notification} so the path isn't read as a notification name
  deliveries: shopManager
    .route({ method: 'GET', path: '/admin/notifications/deliveries' })
    .output(z.array(notificationDeliveryOutput))
    .handler(({ context }) => notificationService.deliveries(context.shop.id, db)),
  // Abandoned cart emails: the switch and how long to wait. Declared before {notification} like deliveries
  abandonedCartSettings: shopManager
    .route({ method: 'GET', path: '/admin/notifications/abandoned-cart/settings' })
    .output(abandonedCartSettingsOutput)
    .handler(async ({ context }) => ({
      ...(await abandonedCartService.getSettings(context.shop.id, db)),
      emailOn: (await emailService.getSettings(context.shop.id, db)).provider !== 'off',
    })),
  updateAbandonedCartSettings: shopManager
    .route({ method: 'PATCH', path: '/admin/notifications/abandoned-cart/settings' })
    .output(abandonedCartSettingsOutput)
    .input(abandonedCartSettingsInput)
    .handler(async ({ input, context }) => ({
      ...(await abandonedCartService.updateSettings(context.shop.id, input, db)),
      emailOn: (await emailService.getSettings(context.shop.id, db)).provider !== 'off',
    })),
  get: shopManager
    .route({ method: 'GET', path: '/admin/notifications/{notification}' })
    .output(notificationOutput)
    .input(notificationParam)
    .handler(({ input, context }) => notificationService.get(context.shop.id, input.notification, db)),
  // Liquid with a syntax error is refused (the message names the line)
  update: shopManager
    .route({ method: 'PATCH', path: '/admin/notifications/{notification}' })
    .output(notificationOutput)
    .input(notificationParam.extend(templatePatchInput.shape))
    .handler(({ input: { notification, ...patch }, context }) =>
      notificationService.update(context.shop.id, notification, patch, db),
    ),
  revert: shopManager
    .route({ method: 'POST', path: '/admin/notifications/{notification}/revert' })
    .output(notificationOutput)
    .input(notificationParam)
    .handler(({ input, context }) => notificationService.revert(context.shop.id, input.notification, db)),
  // Renders unsaved Liquid with the shop's latest order (or a sample); errors come back in `problem`
  preview: shopManager
    .route({ method: 'POST', path: '/admin/notifications/{notification}/preview' })
    .output(notificationPreviewOutput)
    .input(notificationParam.extend(templateInput.shape))
    .handler(({ input: { notification, ...source }, context }) =>
      notificationService.preview(context.shop.id, notification, source, db),
    ),
  // Sends the preview to the signed-in staff member
  test: shopManager
    .route({ method: 'POST', path: '/admin/notifications/{notification}/test' })
    .output(notificationTestOutput)
    .input(notificationParam.extend(templateInput.shape))
    .handler(({ input: { notification, ...source }, context }) =>
      notificationService.sendTest(context.shop.id, notification, source, context.user.email, db),
    ),
}

const found = <T>(row: T | null) => {
  if (!row) throw new ORPCError('NOT_FOUND')
  return row
}

// Settings → Notifications → Your own emails: custom emails for automations, edited like the built-in ones (preview, test send).
// Owners and admins only.
export const emailTemplates = {
  list: shopManager
    .route({ method: 'GET', path: '/admin/email-templates' })
    .output(z.array(customTemplateListItemOutput))
    .handler(({ context }) => customTemplateService.list(context.shop.id, db)),
  // Declared before {id} so the path isn't read as an id
  preview: shopManager
    .route({ method: 'POST', path: '/admin/email-templates/preview' })
    .output(notificationPreviewOutput)
    .input(templateInput)
    .handler(({ input, context }) => customTemplateService.preview(context.shop.id, input, db)),
  test: shopManager
    .route({ method: 'POST', path: '/admin/email-templates/test' })
    .output(notificationTestOutput)
    .input(templateInput)
    .handler(({ input, context }) => customTemplateService.sendTest(context.shop.id, input, context.user.email, db)),
  get: shopManager
    .route({ method: 'GET', path: '/admin/email-templates/{id}' })
    .output(customTemplateOutput)
    .input(customTemplateParam)
    .handler(async ({ input, context }) => found(await customTemplateService.get(context.shop.id, input.id, db))),
  // Liquid with a syntax error is refused (the message names the line)
  create: shopManager
    .route({ method: 'POST', path: '/admin/email-templates' })
    .output(customTemplateOutput)
    .input(customTemplateCreateInput)
    .handler(({ input, context }) => customTemplateService.create(context.shop.id, input, db)),
  update: shopManager
    .route({ method: 'PATCH', path: '/admin/email-templates/{id}' })
    .output(customTemplateOutput)
    .input(customTemplateParam.extend(customTemplateInput.partial().shape))
    .handler(async ({ input: { id, ...patch }, context }) =>
      found(await customTemplateService.update(context.shop.id, id, patch, db)),
    ),
  delete: shopManager
    .route({ method: 'DELETE', path: '/admin/email-templates/{id}' })
    .output(customTemplateOutput)
    .input(customTemplateParam)
    .handler(async ({ input, context }) => found(await customTemplateService.remove(context.shop.id, input.id, db))),
}

// Checkouts the buyer left with an email on them (apps: read_orders). The same data as the `checkout.abandoned` webhook
export const abandonedCheckouts = {
  list: readOrders
    .route({ method: 'GET', path: '/admin/abandoned-checkouts' })
    .output(z.object({ items: z.array(abandonedCheckoutOutput), total: z.number().int() }))
    .input(pagination.extend({ recovered: z.stringbool().or(z.boolean()).optional() }))
    .handler(({ input, context }) => abandonedCheckoutService.list(context.shop.id, input, db)),
  get: readOrders
    .route({ method: 'GET', path: '/admin/abandoned-checkouts/{id}' })
    .output(abandonedCheckoutOutput)
    .input(z.object({ id: z.uuid() }))
    .handler(async ({ input, context }) => found(await abandonedCheckoutService.get(context.shop.id, input.id, db))),
}
