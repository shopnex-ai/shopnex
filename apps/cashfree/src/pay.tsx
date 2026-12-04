// The page the buyer pays on. Cashfree's checkout is a script that opens its own window, so this app must serve a
// page; there is no hosted URL to redirect to.
//
// It decides nothing: it shows the order and the amount, opens Cashfree, and hands the buyer back to ShopNex. The
// confirmation page polls the payment status, and the webhook is what settles the order.
import type { PayPayload } from './tokens'
import { formatMoney } from './amount'

export type PayPageProps = {
  payload: PayPayload
  /** ShopNex's own confirmation page */
  returnUrl: string
}

/**
 * The browser side. Written as a string because it is a page, not a component: it must run before Cashfree's
 * script finishes loading and must still work when that script never arrives.
 */
const script = (props: PayPageProps) => `
const cashfreeUrl = 'https://sdk.cashfree.com/js/v3/cashfree.js'
const session = ${JSON.stringify(props.payload.paymentSessionId)}
const mode = ${JSON.stringify(props.payload.environment)}
const returnUrl = ${JSON.stringify(props.returnUrl)}

const status = document.getElementById('status')
const button = document.getElementById('pay')
const back = document.getElementById('back')

function say(text) {
  status.textContent = text
  status.hidden = false
}

function goBack(message) {
  say(message)
  back.hidden = false
  button.hidden = true
}

// Opening the checkout has three honest outcomes: it opened, it could not be loaded, or the buyer dismissed it.
// None of them is "the payment failed": only ShopNex's page and the webhook know that.
async function open() {
  if (typeof window.Cashfree !== 'function') {
    goBack('The payment window could not open. Check your connection, then try again or return to your order.')
    return
  }
  try {
    const cashfree = window.Cashfree({ mode })
    const result = await cashfree.checkout({ paymentSessionId: session, redirectTarget: '_self' })
    // redirect: the browser is leaving for ShopNex. paymentDetails: the buyer submitted an attempt, which is not
    // proof it succeeded. error: they closed the window, or the script could not reach Cashfree.
    if (result && result.redirect) return
    if (result && result.paymentDetails) {
      say('Confirming your payment…')
      window.location.assign(returnUrl)
      return
    }
    if (result && result.error) {
      goBack('The payment was not completed. You can try again, or return to your order.')
      return
    }
    goBack('The payment window closed. You can try again, or return to your order.')
  } catch (error) {
    goBack('The payment window could not open. Check your connection, then try again or return to your order.')
  }
}

button.addEventListener('click', open)

// Load Cashfree's script ourselves so a blocked or slow host is a message, not a spinner that never ends.
const scriptTag = document.createElement('script')
scriptTag.src = cashfreeUrl
scriptTag.async = true
scriptTag.onload = open
scriptTag.onerror = function () {
  goBack('The payment window could not load. Check your connection, then return to your order.')
}
document.head.appendChild(scriptTag)

// If the script has not arrived in fifteen seconds, say so rather than leave the buyer waiting.
setTimeout(function () {
  if (typeof window.Cashfree !== 'function' && !status.hidden) return
  if (typeof window.Cashfree !== 'function') {
    goBack('The payment window is taking too long to load. You can try again, or return to your order.')
  }
}, 15000)
`

export function PayPage({ payload, returnUrl }: PayPageProps) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>Pay for order #{payload.orderNumber}</title>
        <style>{`
          :root { color-scheme: light dark; }
          body { margin: 0; min-height: 100vh; display: grid; place-items: center;
                 font: 16px/1.5 system-ui, -apple-system, Segoe UI, sans-serif;
                 background: Canvas; color: CanvasText; }
          main { width: min(28rem, calc(100vw - 2rem)); padding: 2rem; border: 1px solid color-mix(in srgb, CanvasText 15%, transparent);
                 border-radius: 0.75rem; }
          h1 { font-size: 1.125rem; margin: 0 0 0.25rem; }
          p { margin: 0.5rem 0; }
          .amount { font-size: 2rem; font-weight: 600; margin: 1rem 0; }
          .muted { opacity: 0.7; font-size: 0.875rem; }
          button, a.button { display: inline-block; margin-top: 1rem; padding: 0.75rem 1.25rem; border-radius: 0.5rem;
                 border: 1px solid transparent; background: #00a97f; color: #fff; font: inherit; font-weight: 600;
                 text-decoration: none; cursor: pointer; }
          a.secondary { background: transparent; color: inherit; border-color: color-mix(in srgb, CanvasText 25%, transparent);
                 font-weight: 500; margin-left: 0.5rem; }
          #status { margin-top: 1rem; }
        `}</style>
      </head>
      <body>
        <main>
          <h1>Order #{payload.orderNumber}</h1>
          <p class="amount">{formatMoney(payload.amountCents, payload.currency)}</p>
          <p class="muted">
            You will be taken to Cashfree to pay. Your order is confirmed as soon as the payment goes through.
          </p>
          <p id="status" hidden>
            Opening the payment window…
          </p>
          <button id="pay" type="button">
            Pay now
          </button>
          <a id="back" class="button secondary" href={returnUrl} hidden>
            Return to your order
          </a>
        </main>
        <script dangerouslySetInnerHTML={{ __html: script({ payload, returnUrl }) }} />
      </body>
    </html>
  )
}
