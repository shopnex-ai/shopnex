// Refunds: split one ShopNex refund across every Cashfree order the ShopNex order used.
//
// Cashfree refunds are order-scoped, and ShopNex sends one refund for an order that may have been paid twice
// (invariant 17 records that gap, and the module always sends a refund against the latest payment). The app knows
// every provider order it created for that ShopNex order, so it refunds each one up to what it collected instead
// of asking one order to give back money it never took.
//
// Two rules are absolute here:
//   - A refund session is resolved only on Cashfree's SUCCESS. PENDING is not success; one later cancelled must
//     still reach ShopNex.
//   - A refund that timed out is looked up before it is called a failure. Rejecting a refund Cashfree actually
//     took invites a second one, and the buyer is repaid twice.
import type { RefundSessionRequest, ShopContext } from '@shopnex/app'
import { decimalFor, formatMoney, toMinor } from './amount'
import { CashfreeError, friendlyError, type CashfreeClient, type PaymentEntity, type RefundEntity } from './client'
import { cashfreeOrderId, idempotencyKey, refundIdFor, refundIdForOrder } from './identity'
import { log } from './log'
import { rememberRefundSession } from './state'

export type RefundDeps = {
  clientFor(shop: ShopContext): Promise<CashfreeClient>
  /** Runs `run` later, or not at all in a test. Production passes setTimeout; nothing sleeps in the tests */
  schedule(delayMs: number, run: () => Promise<void>): void
  /** The Cashfree orders of a ShopNex order, oldest first, from the app's own bounded index */
  orders(shop: ShopContext, shopnexOrderId: string, paymentSessionId: string | null): Promise<string[]>
}

/** The re-check schedule: soon enough to be useful, bounded so a stuck refund does not spin forever */
const RECHECK_MS = [60_000, 5 * 60_000, 20 * 60_000]

const isSuccess = (status: string) => status === 'SUCCESS'
const isFailure = (status: string) => status === 'CANCELLED' || status === 'REJECTED' || status === 'FAILED'

/**
 * How much a provider order can still give back: what it took, minus what it has already promised to refund.
 *
 * Collected is `payment_amount`, never `order_amount`: an offer can make the buyer pay less than the order, and the
 * order amount is the one figure the cap must not trust. PENDING and ONHOLD count as refunded, because the money
 * is already promised and refunding it again would exceed what was taken.
 *
 * A payment or refund in a different currency from the refund is skipped and logged: converting it with the refund's
 * currency would scale it by the wrong exponent, and guessing is worse than not counting it.
 */
export function capacityOf(payments: PaymentEntity[], refunds: RefundEntity[], currency: string): number {
  const wanted = currency.toUpperCase()
  let collected = 0
  for (const payment of payments) {
    if (payment.payment_status !== 'SUCCESS') continue
    const paid = payment.payment_currency?.toUpperCase()
    if (paid && paid !== wanted) {
      log.warn({ paid, wanted }, 'a payment in another currency is not counted toward a refund')
      continue
    }
    collected += toMinor(payment.payment_amount, wanted)
  }
  let refunded = 0
  for (const refund of refunds) {
    if (isFailure(refund.refund_status)) continue
    const inCurrency = refund.refund_currency?.toUpperCase()
    if (inCurrency && inCurrency !== wanted) {
      log.warn({ inCurrency, wanted }, 'a refund in another currency is not counted toward the cap')
      continue
    }
    refunded += toMinor(refund.refund_amount, wanted)
  }
  return Math.max(0, collected - refunded)
}

/** Split `total` across capacities, oldest order first, never taking more than a provider order can give */
export function allocate(total: number, capacities: number[]): number[] {
  const slices: number[] = []
  let left = total
  for (const capacity of capacities) {
    const slice = Math.min(left, capacity)
    slices.push(slice)
    left -= slice
  }
  return slices
}

/**
 * Refund one ShopNex refund session through Cashfree, then report the outcome on the session.
 *
 * Called after the refund route has already answered 202, so every path ends in resolve, reject or a scheduled
 * re-check: throwing would only leave the session pending until ShopNex's 24-hour expiry.
 */
export async function refund(deps: RefundDeps, shop: ShopContext, request: RefundSessionRequest): Promise<void> {
  try {
    const client = await deps.clientFor(shop)
    const currency = request.amount.currency
    const candidates = await deps.orders(shop, request.orderId, request.payment.sessionId)
    if (candidates.length === 0) {
      await reject(shop, request, 'Cashfree has no payment on file for this order: refund it in the Cashfree dashboard')
      return
    }

    // What each provider order can still give back, read from Cashfree rather than from anything we stored.
    //
    // A read that fails is not a refund that failed: it says nothing about whether the money went back. Rejecting on
    // it tells staff the refund failed when it may be fine, and invites a second one, so the session is left pending
    // and the re-check tries the read again. Nothing is issued until the capacity is known.
    let readings: Reading[]
    try {
      readings = await Promise.all(
        candidates.map(async (orderId) => {
          const [payments, refunds] = await Promise.all([client.listPayments(orderId), client.listRefunds(orderId)])
          return { orderId, payments, refunds, capacity: capacityOf(payments, refunds, currency) }
        }),
      )
    } catch (error) {
      log.warn({ err: error, refundId: request.id }, 'could not read Cashfree to work out what a refund may take')
      await retryLater(deps, shop, request, client, [], 0)
      return
    }

    const available = readings.reduce((sum, reading) => sum + reading.capacity, 0)
    if (available < request.amount.cents) {
      const collected = readings.reduce(
        (sum, reading) =>
          sum +
          reading.payments
            .filter((p) => p.payment_status === 'SUCCESS')
            .reduce((n, p) => n + toMinor(p.payment_amount, currency), 0),
        0,
      )
      const paidBack = Math.max(0, collected - available)
      await reject(
        shop,
        request,
        `Cashfree collected ${formatMoney(collected, currency)} across ${readings.length} payment${readings.length === 1 ? '' : 's'} and ` +
          `${formatMoney(paidBack, currency)} has been refunded, so a refund cannot exceed ${formatMoney(available, currency)}.`,
      )
      return
    }

    const slices = allocate(
      request.amount.cents,
      readings.map((reading) => reading.capacity),
    )
    const issued: Issued[] = []
    // The plain, invertible session id goes to ONE stable provider order: the one ShopNex's own payment session names.
    // Not "whichever comes first in this allocation", because that changes when the candidate set changes (an evicted
    // index entry, an earlier refund turning terminal), and then a different order inherits the plain id while the
    // order that had it can be refunded a second time.
    const primary = primaryOrderFor(request, readings)
    for (const [index, reading] of readings.entries()) {
      const slice = slices[index]!
      if (slice <= 0) continue
      const refundId =
        reading.orderId === primary ? refundIdFor(request.id) : refundIdForOrder(request.id, reading.orderId)
      if (refundId !== refundIdFor(request.id)) await rememberRefundSession(shop, refundId, request.id)
      const result = await issue(client, reading.orderId, refundId, slice, currency, request)
      if (result) issued.push({ orderId: reading.orderId, refund: result })
    }

    if (issued.length === 0) {
      await reject(shop, request, 'Cashfree did not accept this refund')
      return
    }
    await report(deps, shop, request, client, issued, 0)
  } catch (error) {
    log.error({ err: error, refundId: request.id }, 'refund failed')
    await reject(shop, request, friendlyError(error)).catch((failure) =>
      log.error({ err: failure, refundId: request.id }, 'could not reject the refund session'),
    )
  }
}

type Issued = { orderId: string; refund: RefundEntity }

/** One provider order's payment and refund lists, and what they leave refundable */
type Reading = {
  orderId: string
  payments: PaymentEntity[]
  refunds: RefundEntity[]
  capacity: number
}

/**
 * One provider refund. A duplicate id means an earlier attempt already made it, so that refund is fetched rather
 * than re-created; a lost answer is looked up for the same reason before it is called a failure.
 */
async function issue(
  client: CashfreeClient,
  orderId: string,
  refundId: string,
  amountCents: number,
  currency: string,
  request: RefundSessionRequest,
): Promise<RefundEntity | null> {
  try {
    return await client.createRefund(
      orderId,
      {
        // The exact decimal as a string: no float ever touches an amount
        refund_id: refundId,
        refund_amount: decimalFor(amountCents, currency),
        refund_note: `ShopNex refund for order #${request.orderNumber}`.slice(0, 100),
      },
      idempotencyKey('refund', refundId),
    )
  } catch (error) {
    if (!(error instanceof CashfreeError)) throw error

    const duplicate = error.status === 409 || error.code === 'refund_id_already_exists'
    // A timeout, a gateway error or a rate limit says nothing about whether Cashfree acted
    const lost = error.status === 0 || error.status >= 500 || error.status === 429
    if (duplicate || lost) {
      const existing = await find(client, orderId, refundId)
      if (existing) {
        if (lost) log.info({ orderId, refundId }, 'the refund answer was lost but Cashfree has the refund')
        return existing
      }
    }
    throw error
  }
}

/** Our refund by its id, if Cashfree has it */
async function find(client: CashfreeClient, orderId: string, refundId: string): Promise<RefundEntity | null> {
  try {
    const refunds = await client.listRefunds(orderId)
    return refunds.find((refund) => refund.refund_id === refundId) ?? null
  } catch (error) {
    log.warn({ err: error, orderId, refundId }, 'could not list refunds to check for ours')
    return null
  }
}

/**
 * Turn what Cashfree says about the issued refunds into a session outcome: all SUCCESS resolves, a terminal
 * failure rejects, anything still moving waits and is re-checked.
 */
async function report(
  deps: RefundDeps,
  shop: ShopContext,
  request: RefundSessionRequest,
  client: CashfreeClient,
  issued: Issued[],
  attempt: number,
): Promise<void> {
  const statuses = issued.map((entry) => entry.refund.refund_status)
  if (statuses.every(isSuccess)) {
    const externalId = issued
      .map((entry) => (entry.refund.cf_refund_id === undefined ? undefined : String(entry.refund.cf_refund_id)))
      .filter((id): id is string => Boolean(id))
      .join(',')
    await shop.payments.resolve(request.id, externalId || undefined)
    return
  }

  if (statuses.some(isFailure)) {
    const settled = issued.filter((entry) => isSuccess(entry.refund.refund_status))
    // Some money may already have gone back and ShopNex can record only one outcome for the whole refund, so say
    // exactly what settled: staff finish the rest at Cashfree rather than refund the buyer twice.
    const reason = settled.length
      ? `Part of this refund settled (${settled
          .map((entry) =>
            formatMoney(toMinor(entry.refund.refund_amount, request.amount.currency), request.amount.currency),
          )
          .join(', ')}) and the rest did not: check this refund in the Cashfree dashboard.`
      : `Cashfree did not complete this refund (${statuses.filter(isFailure).join(', ')}).`
    if (settled.length) {
      log.error(
        {
          refundId: request.id,
          settled: settled.map((entry) => ({ orderId: entry.orderId, id: entry.refund.cf_refund_id })),
        },
        'a refund partly settled: the buyer has been repaid in part',
      )
    }
    await reject(shop, request, reason)
    return
  }

  // Still PENDING, PENDING_APPROVAL or ONHOLD: the webhook will usually beat this, and the re-check covers the
  // statuses Cashfree never sends a webhook for (ONHOLD, REJECTED).
  await retryLater(deps, shop, request, client, issued, attempt)
}

/**
 * Try again later, with nothing decided. Used both for a refund still moving and for a read that failed before
 * anything was issued: neither is an outcome, and the schedule is the same.
 */
async function retryLater(
  deps: RefundDeps,
  shop: ShopContext,
  request: RefundSessionRequest,
  client: CashfreeClient,
  issued: Issued[],
  attempt: number,
): Promise<void> {
  const delay = RECHECK_MS[attempt]
  if (delay === undefined) {
    log.warn({ refundId: request.id, issued: issued.length }, 'a refund is still unresolved after the last re-check')
    return
  }
  deps.schedule(delay, async () => {
    try {
      // Nothing was issued: the whole refund is retried, which starts by reading Cashfree again.
      if (issued.length === 0) {
        await refund(deps, shop, request)
        return
      }
      const refreshed: Issued[] = []
      for (const entry of issued) {
        const refund = await find(client, entry.orderId, entry.refund.refund_id)
        if (refund) refreshed.push({ orderId: entry.orderId, refund })
      }
      if (refreshed.length === 0) return
      await report(deps, shop, request, client, refreshed, attempt + 1)
    } catch (error) {
      log.error({ err: error, refundId: request.id }, 'the refund re-check failed')
    }
  })
}

/**
 * Which provider order gets the plain, invertible refund id.
 *
 * ShopNex names the payment session being refunded, and that session's provider order is derived from it — a value
 * that does not change between attempts on the same refund. When that order is not among the candidates (an older
 * attempt, an evicted index entry), none of them gets the plain id and every one is hashed, which is stable too.
 */
function primaryOrderFor(request: RefundSessionRequest, readings: { orderId: string }[]): string | null {
  const named = request.payment.sessionId ? cashfreeOrderId(request.payment.sessionId) : null
  if (!named) return null
  return readings.some((reading) => reading.orderId === named) ? named : null
}

async function reject(shop: ShopContext, request: RefundSessionRequest, reason: string) {
  try {
    await shop.payments.reject(request.id, reason)
  } catch (error) {
    // A session already resolved is ShopNex's own answer, not a failure to report
    if (typeof error === 'object' && error !== null && (error as { status?: number }).status === 409) {
      log.warn({ refundId: request.id }, 'a refund outcome arrived after the session was resolved')
      return
    }
    throw error
  }
}
