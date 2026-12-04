// The Cashfree Payment Gateway client: six endpoints, plain fetch, and the one place a webhook is verified.
//
// Kept apart from server.tsx so it can be tested against a fake fetch without starting a server. Callers branch on
// `CashfreeError.status` and `.code`, never on `message` or `error_description`: those are display text and Cashfree
// changes them.
import { createHmac, timingSafeEqual } from 'node:crypto'

export type Credentials = {
  environment: 'sandbox' | 'production'
  clientId: string
  clientSecret: string
}

/** A Cashfree answer that is not a success. `code` is the machine-readable one from Cashfree's error envelope. */
export class CashfreeError extends Error {
  readonly status: number
  readonly code: string
  readonly type: string

  constructor(status: number, code: string, type: string, message: string) {
    super(message)
    this.name = 'CashfreeError'
    this.status = status
    this.code = code
    this.type = type
  }
}

export type OrderEntity = {
  cf_order_id?: string
  order_id: string
  order_amount: number
  order_currency: string
  order_status: string
  payment_session_id: string
  order_expiry_time?: string
  order_tags?: Record<string, string> | null
  order_meta?: { return_url?: string | null; notify_url?: string | null } | null
}

export type PaymentEntity = {
  cf_payment_id?: string | number
  payment_status: string
  payment_amount: number
  payment_currency: string
  bank_reference?: string | null
  payment_method?: Record<string, unknown> | null
  payment_group?: string | null
  error_details?: {
    error_code?: string | null
    error_reason?: string | null
    error_source?: string | null
    error_description?: string | null
  } | null
}

export type RefundEntity = {
  cf_refund_id?: string | number
  refund_id: string
  order_id: string
  refund_amount: number
  refund_currency: string
  refund_status: string
  status_description?: string | null
  processed_at?: string | null
}

/** What `GET /orders/{id}` answers for an order we asked about that Cashfree does not have */
const NOT_FOUND_CODES = new Set(['order_not_found', 'order_get_not_found'])

const BASE: Record<Credentials['environment'], string> = {
  sandbox: 'https://sandbox.cashfree.com/pg',
  production: 'https://api.cashfree.com/pg',
}

/** Cashfree pins its contract by date; sending it explicitly keeps a silent default from moving under us */
export const API_VERSION = '2026-01-01'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function cashfreeClient(credentials: Credentials) {
  const base = BASE[credentials.environment]

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    options: { timeoutMs?: number; idempotencyKey?: string } = {},
  ): Promise<T> {
    const { timeoutMs = 10_000, idempotencyKey } = options
    let response: Response
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers: {
          'x-client-id': credentials.clientId,
          'x-client-secret': credentials.clientSecret,
          'x-api-version': API_VERSION,
          'content-type': 'application/json',
          accept: 'application/json',
          // A retry of the same operation sends the same key, so Cashfree replays its own earlier answer instead of
          // acting twice. Absent on a read, which has nothing to replay.
          ...(idempotencyKey ? { 'x-idempotency-key': idempotencyKey } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      // A timeout or a network failure: the caller cannot tell whether Cashfree acted
      throw new CashfreeError(0, 'network_error', 'api_connection_error', messageOf(error))
    }

    const text = await response.text()
    const parsed = parse(text)
    if (!response.ok) {
      const error = isRecord(parsed) ? parsed : {}
      throw new CashfreeError(
        response.status,
        typeof error.code === 'string' ? error.code : 'request_failed',
        typeof error.type === 'string' ? error.type : 'api_error',
        typeof error.message === 'string' ? error.message : `Cashfree answered ${response.status}`,
      )
    }
    return parsed as T
  }

  return {
    /** Whether the two keys work. Three answers, because "Cashfree could not be asked" is not "the keys are wrong" */
    async checkCredentials(): Promise<{ ok: true } | { ok: false; reason: 'rejected' | 'unreachable' }> {
      try {
        // An order that cannot exist: the answer says whether the keys were accepted, not whether it exists
        await request('GET', '/orders/cashfree-key-check-000')
        return { ok: true }
      } catch (error) {
        if (!(error instanceof CashfreeError)) throw error
        if (error.status === 401 || error.status === 403) return { ok: false, reason: 'rejected' }
        if (NOT_FOUND_CODES.has(error.code)) return { ok: true }
        return { ok: false, reason: 'unreachable' }
      }
    },

    createOrder: (body: Record<string, unknown>, idempotencyKey?: string) =>
      request<OrderEntity>('POST', '/orders', body, { idempotencyKey }),

    fetchOrder: (orderId: string) => request<OrderEntity>('GET', `/orders/${encodeURIComponent(orderId)}`),

    terminateOrder: (orderId: string) =>
      // Cashfree's own error is `order_status : should be TERMINATED. Value received: TERMINATION_REQUESTED`:
      // TERMINATION_REQUESTED is the *response* state it reports while terminating, not a value to send.
      request<OrderEntity>('PATCH', `/orders/${encodeURIComponent(orderId)}`, { order_status: 'TERMINATED' }),

    listPayments: (orderId: string) =>
      request<PaymentEntity[]>('GET', `/orders/${encodeURIComponent(orderId)}/payments`),

    listRefunds: (orderId: string) => request<RefundEntity[]>('GET', `/orders/${encodeURIComponent(orderId)}/refunds`),

    createRefund: (orderId: string, body: Record<string, unknown>, idempotencyKey?: string) =>
      request<RefundEntity>('POST', `/orders/${encodeURIComponent(orderId)}/refunds`, body, { idempotencyKey }),
  }
}

export type CashfreeClient = ReturnType<typeof cashfreeClient>

function parse(text: string): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * The amount inside a raw JSON body, as the exact decimal text Cashfree sent.
 *
 * Reading it from the parsed body would put the value through a float (`12.34 * 100` is `1233.9999999999998`),
 * and the signature is computed over these bytes anyway. One field per call, anchored, so a value elsewhere in
 * the body cannot be mistaken for it.
 */
export function readAmountFromBody(raw: string, field: 'order_amount' | 'payment_amount' | 'refund_amount') {
  const pattern = new RegExp(`"${field}"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)`)
  const match = pattern.exec(raw)
  return match ? match[1]! : null
}

/**
 * Whether a delivery is Cashfree's: base64(HMAC-SHA256(clientSecret, timestamp + rawBody)).
 *
 * The window is an hour back, not five minutes: Cashfree retries at 2, 10 and 30 minutes, and it does not say
 * whether a retry is re-signed with a fresh timestamp or keeps the original. An hour covers the whole schedule
 * either way, while a captured old event still cannot be replayed indefinitely.
 */
export function verifyWebhook(input: {
  body: string
  signature: string | undefined | null
  timestamp: string | undefined | null
  secret: string
  now?: number
}): boolean {
  const { body, signature, timestamp, secret } = input
  if (!signature || !timestamp) return false
  const sentAt = Number(timestamp)
  if (!Number.isFinite(sentAt)) return false
  const now = input.now ?? Date.now()
  if (sentAt < now - 60 * 60_000) return false
  if (sentAt > now + 5 * 60_000) return false

  const expected = createHmac('sha256', secret)
    .update(timestamp + body)
    .digest()
  const given = Buffer.from(signature, 'base64')
  return expected.length === given.length && timingSafeEqual(expected, given)
}

/** The sentence a buyer or staff member reads for a failed provider call */
export function friendlyError(error: unknown): string {
  if (error instanceof CashfreeError) {
    if (error.status === 0) return 'Cashfree could not be reached. Try again in a moment.'
    if (error.status === 401 || error.status === 403) return 'Cashfree did not accept this account’s keys.'
    if (error.status === 429) return 'Cashfree is busy right now. Try again in a minute.'
    if (error.code === 'order_amount_invalid') return 'Cashfree did not accept this amount.'
    if (error.code === 'customer_phone_invalid') return 'Cashfree needs a valid phone number for this order.'
    return 'Cashfree could not complete this payment. Try again, or pay another way.'
  }
  return messageOf(error)
}
