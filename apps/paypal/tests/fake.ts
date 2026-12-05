// A PayPal that answers like the real one for what the app calls, and a ShopNex that is a small ledger (idempotent
// resolve / reject, the opposite outcome on a closed session → 409). Nothing here talks to the network.
import { ShopnexError, type ShopContext } from '@shopnex/app'
import { createClient, forgetTokens, type Credentials } from '../src/client'

export const INSTANCE = 'https://shop.example.com'
export const SHOP_ID = 'shop_1'
export const CREDS: Credentials = { clientId: 'client_abc', secret: 'secret_xyz', mode: 'sandbox' }

type FakeOrder = {
  id: string
  status: string
  unit: { custom_id?: string; invoice_id?: string; amount: { currency_code: string; value: string } }
  captures: { id: string; status: string; amount: { currency_code: string; value: string }; custom_id?: string }[]
  body: Record<string, unknown>
}

export function fakePayPal() {
  forgetTokens()
  const state = {
    calls: [] as { method: string; path: string; body: unknown; headers: Record<string, string> }[],
    orders: new Map<string, FakeOrder>(),
    byRequestId: new Map<string, string>(),
    refunds: new Map<string, { id: string; status: string; body: Record<string, unknown> }>(),
    webhooks: [] as { id: string; url: string; event_types: { name: string }[] }[],
    /** What the next capture does: 'ok' | an error issue | a status for a captured-but-not-done payment */
    captureResult: 'ok' as string,
    /** Overrides the amount PayPal reports on capture */
    captureAmount: undefined as { currency_code: string; value: string } | undefined,
    refundStatus: 'COMPLETED',
    refundError: null as null | { status: number; name: string; issue: string; description: string },
    verifyResult: 'SUCCESS' as string,
    verifyDown: false,
    orderLookupDown: false,
    tokensIssued: 0,
    authRejected: false,
    seq: 0,
  }
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  const fetcher = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname
    const method = init.method ?? 'GET'
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>))
    const body =
      typeof init.body === 'string' && headers['content-type']?.includes('json') ? JSON.parse(init.body) : init.body
    state.calls.push({ method, path, body, headers })

    if (path === '/v1/oauth2/token') {
      if (state.authRejected)
        return json(401, { error: 'invalid_client', error_description: 'Client Authentication failed' })
      state.tokensIssued++
      return json(200, { access_token: `tok_${state.tokensIssued}`, expires_in: 32000 })
    }

    if (method === 'POST' && path === '/v2/checkout/orders') {
      const rid = headers['paypal-request-id']!
      const existing = state.byRequestId.get(rid)
      if (existing) return json(200, orderJson(state.orders.get(existing)!))
      const b = body as { purchase_units: FakeOrder['unit'][] }
      const order: FakeOrder = {
        id: `ORDER${++state.seq}`,
        status: 'PAYER_ACTION_REQUIRED',
        unit: b.purchase_units[0]!,
        captures: [],
        body: body as Record<string, unknown>,
      }
      state.orders.set(order.id, order)
      state.byRequestId.set(rid, order.id)
      return json(201, orderJson(order))
    }
    const orderPath = path.match(/^\/v2\/checkout\/orders\/([^/]+)(\/capture)?$/)
    if (orderPath) {
      const order = state.orders.get(orderPath[1]!)
      if (!order)
        return json(404, {
          name: 'RESOURCE_NOT_FOUND',
          message: 'not found',
          details: [{ issue: 'INVALID_RESOURCE_ID' }],
        })
      if (!orderPath[2])
        return state.orderLookupDown
          ? json(500, { name: 'INTERNAL_SERVER_ERROR', message: 'down' })
          : json(200, orderJson(order))
      if (order.status === 'COMPLETED')
        return json(422, {
          name: 'UNPROCESSABLE_ENTITY',
          details: [{ issue: 'ORDER_ALREADY_CAPTURED', description: 'captured' }],
        })
      if (state.captureResult !== 'ok' && !['PENDING', 'DECLINED'].includes(state.captureResult)) {
        return json(422, {
          name: 'UNPROCESSABLE_ENTITY',
          details: [{ issue: state.captureResult, description: `PayPal said ${state.captureResult}` }],
        })
      }
      const status = state.captureResult === 'ok' ? 'COMPLETED' : state.captureResult
      order.captures.push({
        id: `CAP${++state.seq}`,
        status,
        amount: state.captureAmount ?? order.unit.amount,
        custom_id: order.unit.custom_id,
      })
      order.status = 'COMPLETED'
      return json(201, orderJson(order))
    }

    const refundPath = path.match(/^\/v2\/payments\/captures\/([^/]+)\/refund$/)
    if (refundPath) {
      if (state.refundError) {
        const e = state.refundError
        return json(e.status, { name: e.name, details: [{ issue: e.issue, description: e.description }] })
      }
      const rid = headers['paypal-request-id']!
      const known = state.refunds.get(rid)
      const refund = known ?? {
        id: `REF${++state.seq}`,
        status: state.refundStatus,
        body: body as Record<string, unknown>,
      }
      state.refunds.set(rid, refund)
      return json(known ? 200 : 201, { id: refund.id, status: refund.status, ...refund.body })
    }

    if (path === '/v1/notifications/verify-webhook-signature') {
      if (state.verifyDown) return json(500, { name: 'INTERNAL_SERVER_ERROR', message: 'down' })
      return json(200, { verification_status: state.verifyResult })
    }
    if (path === '/v1/notifications/webhooks' && method === 'GET') return json(200, { webhooks: state.webhooks })
    if (path === '/v1/notifications/webhooks' && method === 'POST') {
      const b = body as { url: string; event_types: { name: string }[] }
      const hook = { id: `WH${++state.seq}`, url: b.url, event_types: b.event_types }
      state.webhooks.push(hook)
      return json(201, hook)
    }
    const hookPath = path.match(/^\/v1\/notifications\/webhooks\/([^/]+)$/)
    if (hookPath && method === 'PATCH') {
      const hook = state.webhooks.find((w) => w.id === hookPath[1])!
      hook.event_types = (body as { value: { name: string }[] }[])[0]!.value
      return json(200, hook)
    }
    return json(404, { name: 'NOT_FOUND', message: `${method} ${path}` })
  }) as typeof fetch

  const orderJson = (o: FakeOrder) => ({
    id: o.id,
    status: o.status,
    links: [{ rel: 'payer-action', href: `https://www.sandbox.paypal.com/checkoutnow?token=${o.id}` }],
    purchase_units: [{ ...o.unit, payments: o.captures.length ? { captures: o.captures } : undefined }],
  })

  /** The buyer approved the order at PayPal */
  const approve = (id: string) => void (state.orders.get(id)!.status = 'APPROVED')
  return { state, fetcher, client: createClient(CREDS, fetcher), approve }
}

type Status = 'pending' | 'resolved' | 'rejected'
export function fakeShopnex() {
  const sessions = new Map<
    string,
    { status: Status; externalId?: string; reason?: string; lastAttemptError?: string }
  >()
  const calls: string[] = []
  const flags = { down: false }
  const gate = (id: string) => {
    if (flags.down) throw new ShopnexError(503, 'down')
    const s = sessions.get(id)
    if (!s) throw new ShopnexError(404, 'Payment session not found')
    return s
  }
  const shop = {
    instance: INSTANCE,
    shopId: SHOP_ID,
    payments: {
      async resolve(id: string, externalId?: string) {
        calls.push(`resolve:${id}`)
        const s = gate(id)
        if (s.status !== 'resolved') Object.assign(s, { status: 'resolved', externalId })
      },
      async attemptFailed(id: string, reason: string) {
        calls.push(`attemptFailed:${id}`)
        const s = gate(id)
        if (s.status === 'pending') s.lastAttemptError = reason
      },
      async reject(id: string, reason: string) {
        calls.push(`reject:${id}`)
        const s = gate(id)
        if (s.status === 'resolved') throw new ShopnexError(409, 'This session was already resolved')
        if (s.status === 'pending') Object.assign(s, { status: 'rejected', reason })
      },
    },
  } as unknown as ShopContext
  return { shop, sessions, calls, flags }
}
