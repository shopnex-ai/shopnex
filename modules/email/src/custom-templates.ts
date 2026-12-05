// Custom emails (Settings → Notifications → Your own emails): Liquid a shop writes itself, for automations to send. They share
// the editor, the layout, the preview and the outbox with the built-in notifications: this is the one place emails are managed.
// `event` is what happened (the payload of the event that started the automation), next to `shop`.
import { and, asc, count, eq } from 'drizzle-orm'
import type { Conn } from '@shopnex/db'
import { isSuppressed, unsubscribeToken } from './abandoned-settings'
import { DEFAULTS } from './defaults'
import { send } from './email'
import { EmailError } from './email.errors'
import { SafeHtml, render, type LiquidProblem } from './liquid'
import {
  appUrl,
  assertValid,
  previewOrder,
  shopOf,
  shopScope,
  sourceOf,
  templateRows,
  type TemplateInput,
} from './notifications'
import { emailCustomTemplates, emailDeliveries, emailSettings } from './email.schema'

export const MAX_CUSTOM_TEMPLATES = 50

// What a new email starts from: enough to show the variables, with the opt-out link marketing mail needs
export const STARTER: TemplateInput = {
  subject: 'A message from {{ shop.name }}',
  body: `<h1 style="font-size:20px;margin:0 0 16px">Hi{% if event.customer.name %} {{ event.customer.name }}{% endif %},</h1>
<p>Write your message here. Use <code>{{ event.email }}</code>-style variables for what happened.</p>
<p style="color:#666;font-size:12px"><a href="{{ unsubscribe_url }}">Unsubscribe</a></p>`,
}

export type CustomTemplateInput = TemplateInput & { name: string }

export async function list(shopId: string, conn: Conn) {
  return conn
    .select({
      id: emailCustomTemplates.id,
      name: emailCustomTemplates.name,
      subject: emailCustomTemplates.subject,
      updatedAt: emailCustomTemplates.updatedAt,
    })
    .from(emailCustomTemplates)
    .where(eq(emailCustomTemplates.shopId, shopId))
    .orderBy(asc(emailCustomTemplates.name), asc(emailCustomTemplates.createdAt))
}

export async function get(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .select()
    .from(emailCustomTemplates)
    .where(and(eq(emailCustomTemplates.shopId, shopId), eq(emailCustomTemplates.id, id)))
  return row ?? null
}

/** Subject and body default to the starter email */
export async function create(shopId: string, input: { name: string } & Partial<TemplateInput>, conn: Conn) {
  const values = { name: input.name, subject: input.subject ?? STARTER.subject, body: input.body ?? STARTER.body }
  assertValid(values)
  const [{ total } = { total: 0 }] = await conn
    .select({ total: count() })
    .from(emailCustomTemplates)
    .where(eq(emailCustomTemplates.shopId, shopId))
  if (total >= MAX_CUSTOM_TEMPLATES) {
    throw new EmailError('TOO_MANY_TEMPLATES', `A shop can have ${MAX_CUSTOM_TEMPLATES} custom emails`)
  }
  const [row] = await conn
    .insert(emailCustomTemplates)
    .values({ shopId, ...values })
    .returning()
  return row!
}

export async function update(shopId: string, id: string, patch: Partial<CustomTemplateInput>, conn: Conn) {
  const current = await get(shopId, id, conn)
  if (!current) return null
  assertValid({ subject: patch.subject ?? current.subject, body: patch.body ?? current.body })
  const [row] = await conn
    .update(emailCustomTemplates)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(emailCustomTemplates.shopId, shopId), eq(emailCustomTemplates.id, id)))
    .returning()
  return row ?? null
}

export async function remove(shopId: string, id: string, conn: Conn) {
  const [row] = await conn
    .delete(emailCustomTemplates)
    .where(and(eq(emailCustomTemplates.shopId, shopId), eq(emailCustomTemplates.id, id)))
    .returning()
  return row ?? null
}

type CustomRendered = { subject: string; html: string; problem: LiquidProblem | null }

/**
 * Subject and full HTML (the body inside the shop's layout). A part that fails to render is empty and `problem` says what
 * failed; only the layout falls back to the built-in one, so a typo in it never stops an email.
 */
async function renderCustom(source: TemplateInput, layout: string, scope: object): Promise<CustomRendered> {
  let problem: LiquidProblem | null = null
  const part = async (template: string, extra: object, html: boolean) => {
    const result = await render(template, { ...scope, ...extra }, { html })
    if (result.ok) return result.output
    problem ??= result.problem
    return null
  }
  const subject = ((await part(source.subject, {}, false)) ?? '').replace(/\s+/g, ' ').trim()
  const body = (await part(source.body, {}, true)) ?? ''
  const extra = { subject, content_for_layout: new SafeHtml(body) }
  const html = (await part(layout, extra, true)) ?? (await part(DEFAULTS.layout.body, extra, true)) ?? ''
  return { subject, html, problem }
}

const layoutOf = async (shopId: string, conn: Conn) =>
  sourceOf('layout', (await templateRows(conn, shopId, ['layout'])).get('layout')).body

/** Renders unsaved Liquid with the shop's latest order as the event (or a sample one). Errors come back in `problem`. */
export async function preview(shopId: string, input: TemplateInput, conn: Conn) {
  const shop = await shopOf(shopId, conn)
  const { order, sample } = await previewOrder(shop, conn)
  // As an order event carries it: the order as the API returns it, through JSON
  const event = JSON.parse(JSON.stringify(order)) as unknown
  const scope = {
    shop: shopScope(shop),
    event,
    unsubscribe_url: `${appUrl()}/unsubscribe/preview`,
  }
  return { ...(await renderCustom(input, await layoutOf(shopId, conn), scope)), sample }
}

/** Sends the preview to `to` (the staff member asking) through the shop's email settings */
export async function sendTest(shopId: string, input: TemplateInput, to: string, conn: Conn) {
  const email = await preview(shopId, input, conn)
  if (email.problem) throw new EmailError('INVALID_TEMPLATE', email.problem.message)
  const { sent } = await send(shopId, { to, subject: `[Test] ${email.subject}`, html: email.html }, conn)
  if (!sent) throw new EmailError('EMAIL_OFF', 'Email is off. Set up sending in Settings → Email first.')
  return { to }
}

export type SendTemplateResult =
  | { status: 'queued' }
  /** The person opted out: nothing is sent, and that is not a failure */
  | { status: 'suppressed' }
  /** The shop does not send email (Settings → Email) */
  | { status: 'off' }
  /** The template was deleted */
  | { status: 'missing' }
  /** The Liquid does not render; trying again will not change that */
  | { status: 'invalid'; message: string }

/**
 * Renders a custom email for one recipient and queues it in the outbox, where the worker sends it with retries and the
 * shop's recent emails list shows it. Skips people on the shop's opt-out list. Pass the connection it should write with.
 */
export async function sendTemplate(
  shopId: string,
  input: { templateId: string; to: string; event: unknown },
  conn: Conn,
): Promise<SendTemplateResult> {
  const [settings] = await conn
    .select({ active: emailSettings.active })
    .from(emailSettings)
    .where(eq(emailSettings.shopId, shopId))
  if (!settings?.active) return { status: 'off' }
  const template = await get(shopId, input.templateId, conn)
  if (!template) return { status: 'missing' }
  if (await isSuppressed(conn, shopId, input.to)) return { status: 'suppressed' }
  const shop = await shopOf(shopId, conn)
  const scope = {
    shop: shopScope(shop),
    event: input.event,
    unsubscribe_url: `${appUrl()}/unsubscribe/${unsubscribeToken(shopId, input.to)}`,
  }
  const email = await renderCustom(template, await layoutOf(shopId, conn), scope)
  if (email.problem) return { status: 'invalid', message: email.problem.message }
  if (email.subject === '') return { status: 'invalid', message: 'The subject is empty once rendered' }
  await conn
    .insert(emailDeliveries)
    .values({ shopId, notification: 'custom', to: input.to, subject: email.subject, html: email.html })
  return { status: 'queued' }
}
