# Cashfree

A bundled payments app for ShopNex. It offers **Cashfree** at checkout — cards, UPI, netbanking and wallets, as the
merchant's Cashfree account allows — and reports every outcome back through ShopNex's payment sessions.

It is a peer of the Stripe app: same contract, same invariants, same quality gates. Where Cashfree forces a different
mechanism, the difference is stated here and implemented in one place.

## What it is allowed to do

It never decides anything about money.

- The amount and currency arrive in ShopNex's signed `PaymentSessionRequest` and are sent to Cashfree unchanged.
- `resolve` / `reject` / `attemptFailed` take no amount: the core writes the sale from its own session.
- It cannot cancel an order, write a transaction or touch stock. It reports an outcome on a session and stops.
- `amount.ts` is the only file that converts between minor units and Cashfree's decimal amounts.

## Differences from the Stripe app, and why

| Concern             | Stripe                              | Cashfree                                                                                                    |
| ------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Checkout handoff    | `session.url`, a hosted page        | No hosted URL: the app serves `/pay/:token` and opens Cashfree's JS SDK                                     |
| Identity            | Stripe creates the object           | The app derives `snx<session hex>` so a retry cannot create a second order                                  |
| Idempotency         | `Idempotency-Key`                   | Deterministic order id **and** a UUID-shaped `x-idempotency-key`; a 409 is fetched and reused               |
| Events              | Five checkout/payment-intent events | Three payment events plus refunds; **no expiry webhook**                                                    |
| "Attempt is over"   | `checkout.session.expired`          | `order_status` EXPIRED/TERMINATED, or `payment_status` CANCELLED/VOID                                       |
| Replaced attempt    | Expire the older Checkout Sessions  | Terminate the older Cashfree orders (Cashfree cannot list orders by tag)                                    |
| Refunds             | One per PaymentIntent               | One per **order**, so a refund is fanned across every order the ShopNex order used                          |
| Refund cap          | Stripe refuses an over-refund       | The app reads what was collected (`payment_amount`, not `order_amount`) and refuses with the figures        |
| Refund confirmation | Synchronous status                  | Often `PENDING`; only `SUCCESS` resolves, and pending refunds are re-checked                                |
| Amount check        | `amount_total`                      | `order_amount` **and** the sum of successful `payment_amount`, so a partial payment is not booked as a sale |
| Webhook shop        | `?instance=&shop=`                  | One signed token in `?t=`, because Cashfree rejects `%3A%2F%2F` inside a URL                                |
| Webhook window      | 5 minutes                           | 60 minutes, because Cashfree retries at 2, 10 and 30 minutes                                                |
| Customer            | Email only                          | `customer_id` and a 10-digit `customer_phone` are required                                                  |

## Files

```
src/amount.ts      minor units <-> decimal strings; the only conversion
src/identity.ts    provider order id, invertible refund id, idempotency keys
src/client.ts      the fetch client, CashfreeError, raw-body amount reader, signature check
src/state.ts       the two bounded app-data keys, with eviction
src/orders.ts      create / fetch / terminate, and proving a reused order is ours
src/tokens.ts      the pay page token and the webhook shop token
src/pay.tsx        the buyer's page
src/payments.ts    POST /payments/session and /payments/refund
src/refund.ts      the refund fan-out and its bounded re-check
src/webhook.ts     POST /cashfree/webhook
src/settings.ts    the connection record and the sealed secrets
src/settings-page.tsx
src/server.tsx     wiring only
```

## Invariants it is tested against

| Invariant                                          | Where                                                            |
| -------------------------------------------------- | ---------------------------------------------------------------- |
| #12 a payment event is recorded once               | `webhook.test.ts`: duplicate deliveries settle once              |
| #13 a late payment on a closed session is recorded | `webhook.test.ts`: a late success after a reject resolves        |
| #15 what was collected matches what was asked      | `webhook.test.ts`: amount, currency, partial payment, offer      |
| #16 an event is authentic and belongs to the shop  | `webhook.test.ts`: signature, timestamp window, shop token, tags |
| #17 a refund never exceeds a payment, per payment  | `refund.test.ts`: capacity, fan-out across two orders            |
| #19 refunded only after the provider confirms      | `refund.test.ts`: PENDING is not success; CANCELLED rejects      |
| #36 a replaced attempt cannot still be paid        | `orders.test.ts`: terminate older only, expiry clamp             |
| #37 a retry sends the same idempotency key         | `identity.test.ts`, `orders.test.ts`                             |
| #39 a lost answer is not reported as a failure     | `refund.test.ts`: a timeout is looked up before rejecting        |
| #45 whole minor units everywhere                   | `amount.test.ts`: INR, JPY, BHD, and no float drift              |

## Running it

```sh
CASHFREE_APP_URL=http://localhost:5200 CASHFREE_APP_KEY=snxk_… pnpm --filter @shopnex/cashfree dev
```

Cashfree must reach the app over https for webhooks, so a local install needs a tunnel pointed at port 5200 with
`CASHFREE_APP_URL` set to the tunnel's address. The app's settings page shows the webhook address it uses; nothing is
configured in the Cashfree Dashboard.

The merchant enters their Cashfree client ID and secret in **Admin → Settings → Payments → Cashfree**. They are sealed
with `shop.data.setSecret`; nothing else is configured outside the admin.

## Limitations, stated rather than hidden

1. **The buyer needs JavaScript.** Cashfree's generally-available checkout is the JS SDK. The server-side `Order Pay`
   redirect exists but needs an account flag, so it cannot be the default. The page says so plainly when the script
   cannot load.
2. **`ONHOLD` and `REJECTED` refunds never raise a webhook.** A bounded re-check covers them; if the process restarts
   inside that window the refund is left to ShopNex's 24-hour expiry, which fails it visibly for staff.
3. **A Cashfree dashboard webhook cannot be routed to a shop**, because the shop travels in the URL. The app sets
   `notify_url` per order instead. A dashboard endpoint added as well produces harmless duplicates.
4. **A partly settled refund cannot be represented** by one ShopNex refund session. It is reported as failed, with an
   error log that names exactly which provider refunds settled.
5. **The refund fan-out map is bounded** (40 entries). A fan-out refund older than the window is left to expiry rather
   than resolved on a guess. The first refund of a session needs no map entry: its id inverts.
6. **App data is capped at 100 keys per shop** by the platform, so the app keeps two (`orders`, `refunds`) and evicts
   the oldest entries. Losing an entry costs one termination or one lookup, never money.

## Windows note

Some repo scripts fail on Windows for reasons that predate this app and are unrelated to it: `scripts/modules-check.mjs`
and `scripts/check-browser-bundles.mjs` hardcode `/`, and `modules/payments/tests/module.test.ts` cannot import a
`c:` path as an ESM URL. The app's own tests, `typecheck` and `lint` run cleanly.
