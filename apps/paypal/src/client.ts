// PayPal's REST API (Orders v2, Payments v2, webhooks), through fetch. Kept small and separate so a test can hand it a
// fake fetch. Every call that moves money carries a PayPal-Request-Id, so a retry cannot do it twice.
export type Mode = 'sandbox' | 'live'
export type Credentials = { clientId: string; secret: string; mode: Mode }

export const API: Record<Mode, string> = {
  sandbox: 'https://api-m.sandbox.paypal.com',
  live: 'https://api-m.paypal.com',
}

export type Money = { currency_code: string; value: string }

export type Capture = {
  id: string
  status?: 'COMPLETED' | 'DECLINED' | 'PARTIALLY_REFUNDED' | 'PENDING' | 'REFUNDED' | 'FAILED'
  amount?: Money
  custom_id?: string
  invoice_id?: string
  status_details?: { reason?: string }
}

export type Order = {
  id: string
  status?: 'CREATED' | 'SAVED' | 'APPROVED' | 'VOIDED' | 'COMPLETED' | 'PAYER_ACTION_REQUIRED'
  links?: { href: string; rel: string }[]
  purchase_units?: { custom_id?: string; invoice_id?: string; payments?: { captures?: Capture[] } }[]
}

export type Refund = {
  id: string
  status?: 'CANCELLED' | 'FAILED' | 'PENDING' | 'COMPLETED'
  amount?: Money
  custom_id?: string
  status_details?: { reason?: string }
}

/** PayPal said no: `name` is its error name (UNPROCESSABLE_ENTITY…), `issue` the first detail (DUPLICATE_INVOICE_ID…) */
export class PayPalError extends Error {
  constructor(
    readonly status: number,
    readonly name: string,
    message: string,
    readonly issue?: string,
  ) {
    super(message)
  }
}

export type WebhookHeaders = {
  authAlgo?: string
  certUrl?: string
  transmissionId?: string
  transmissionSig?: string
  transmissionTime?: string
}

type Fetch = typeof fetch
const tokens = new Map<string, { token: string; expiresAt: number }>()
/** For tests */
export const forgetTokens = () => tokens.clear()

export function createClient(credentials: Credentials, fetcher: Fetch = fetch) {
  const base = API[credentials.mode]
  const cacheKey = `${credentials.mode}:${credentials.clientId}:${credentials.secret.slice(-6)}`

  async function accessToken(fresh = false) {
    const cached = tokens.get(cacheKey)
    if (!fresh && cached && cached.expiresAt > Date.now() + 60_000) return cached.token
    const res = await fetcher(`${base}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${credentials.clientId}:${credentials.secret}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    })
    const body = (await res.json().catch(() => ({}))) as {
      access_token?: string
      expires_in?: number
      error_description?: string
    }
    if (!res.ok || !body.access_token) {
      throw new PayPalError(
        res.status,
        'AUTHENTICATION_FAILURE',
        body.error_description ?? 'PayPal did not accept the Client ID and secret',
      )
    }
    tokens.set(cacheKey, { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 300) * 1000 })
    return body.access_token
  }

  async function call<T>(
    method: string,
    path: string,
    options: { body?: unknown; requestId?: string } = {},
    retried = false,
  ): Promise<T> {
    const res = await fetcher(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await accessToken(retried)}`,
        'content-type': 'application/json',
        // Without this PayPal answers a capture or an order with the minimum, not the full object
        prefer: 'return=representation',
        ...(options.requestId ? { 'paypal-request-id': options.requestId } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
    // A token revoked early: one fresh try
    if (res.status === 401 && !retried) return call<T>(method, path, options, true)
    const text = await res.text()
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
    if (!res.ok) {
      const details = (json.details as { issue?: string; description?: string }[] | undefined) ?? []
      throw new PayPalError(
        res.status,
        String(json.name ?? 'ERROR'),
        details[0]?.description ?? String(json.message ?? `PayPal answered ${res.status}`),
        details[0]?.issue,
      )
    }
    return json as T
  }

  return {
    /** Throws when PayPal does not accept the credentials */
    check: async () => void (await accessToken(true)),
    createOrder: (body: unknown, requestId: string) => call<Order>('POST', '/v2/checkout/orders', { body, requestId }),
    getOrder: (id: string) => call<Order>('GET', `/v2/checkout/orders/${encodeURIComponent(id)}`),
    captureOrder: (id: string, requestId: string) =>
      call<Order>('POST', `/v2/checkout/orders/${encodeURIComponent(id)}/capture`, { body: {}, requestId }),
    refundCapture: (captureId: string, body: unknown, requestId: string) =>
      call<Refund>('POST', `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, { body, requestId }),
    getRefund: (id: string) => call<Refund>('GET', `/v2/payments/refunds/${encodeURIComponent(id)}`),

    /** Asks PayPal whether this delivery is really PayPal's, for the webhook the merchant registered */
    async verifyWebhook(webhookId: string, headers: WebhookHeaders, event: unknown) {
      const result = await call<{ verification_status?: string }>(
        'POST',
        '/v1/notifications/verify-webhook-signature',
        {
          body: {
            auth_algo: headers.authAlgo,
            cert_url: headers.certUrl,
            transmission_id: headers.transmissionId,
            transmission_sig: headers.transmissionSig,
            transmission_time: headers.transmissionTime,
            webhook_id: webhookId,
            webhook_event: event,
          },
        },
      )
      return result.verification_status === 'SUCCESS'
    },
    listWebhooks: async () =>
      (
        await call<{ webhooks?: { id: string; url: string; event_types: { name: string }[] }[] }>(
          'GET',
          '/v1/notifications/webhooks',
        )
      ).webhooks ?? [],
    createWebhook: (url: string, events: readonly string[]) =>
      call<{ id: string }>('POST', '/v1/notifications/webhooks', {
        body: { url, event_types: events.map((name) => ({ name })) },
      }),
    updateWebhookEvents: (id: string, events: readonly string[]) =>
      call<unknown>('PATCH', `/v1/notifications/webhooks/${encodeURIComponent(id)}`, {
        body: [{ op: 'replace', path: '/event_types', value: events.map((name) => ({ name })) }],
      }),
  }
}

export type PayPalClient = ReturnType<typeof createClient>
