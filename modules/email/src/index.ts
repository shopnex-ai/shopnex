import './email.hooks'
export * as emailService from './email'
export * as notificationService from './notifications'
export * as customTemplateService from './custom-templates'
export type { SendTemplateResult } from './custom-templates'
export type { EmailMessage, SmtpInput, TestStep } from './email'
export {
  LOGIN_CODE_MINUTES,
  notify,
  sendLoginCode,
  type OrderEvent,
  type OrderView,
  type TemplateInput,
} from './notifications'
export { startEmailWorker } from './worker'
export { queueDue as queueAbandonedCartEmails } from './abandoned-carts'
export { announceDue as announceAbandonedCheckouts } from './abandoned-checkouts'
export { APP_EMAILS_PER_HOUR, resetAppEmailLimits } from './app-email'
export * as abandonedCartService from './abandoned-settings'
export { EmailError, type EmailErrorCode } from './email.errors'
export { checkLiquid, type LiquidProblem } from './liquid'
export { NOTIFICATIONS, SMTP_PRESETS, type Notification, type SmtpConfig, type SmtpPreset } from './email.schema'
