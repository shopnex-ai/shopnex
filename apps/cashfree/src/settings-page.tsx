// The settings page, embedded in the ShopNex admin: the merchant enters nothing anywhere else.
import { Badge, Banner, Button, Card, Code, CopyableCode, Form, Page, Select, Text, TextField } from '@shopnex/app/ui'
import type { Environment } from './settings'
import type { SettingsWarning } from './warnings'

export type SettingsView = {
  connection: { environment: Environment; clientIdHint: string; verified: boolean } | null
  ready: boolean
  /** Whether the keys can be read back at all: false after the app's own key was rotated */
  connected: boolean
  /** Where Cashfree reports, for a merchant who wants to see it in their dashboard */
  webhookUrl: string
  /** Setup notes, so a checkout is not the first place a problem shows up */
  warnings: SettingsWarning[]
}

const environmentName = (environment: Environment) => (environment === 'production' ? 'Production' : 'Sandbox')

export function SettingsPage({ connection, ready, connected, webhookUrl, warnings }: SettingsView) {
  // A connection record with no readable secret means the app's key changed: the merchant has to enter the keys again
  const stale = Boolean(connection) && !connected
  return (
    <Page
      title="Cashfree"
      subtitle="Cards, UPI, netbanking and wallets through Cashfree Checkout."
      actions={
        <Badge tone={ready ? 'success' : 'warning'}>
          {ready ? 'Taking payments' : stale ? 'Reconnect needed' : connection ? 'Almost there' : 'Not connected'}
        </Badge>
      }
    >
      {stale ? (
        <Banner tone="warning" title="Reconnect needed">
          This shop's Cashfree keys can no longer be read, which happens when the app's own key changes. Enter them
          again below; nothing else is affected.
        </Banner>
      ) : !connection ? (
        <Banner tone="warning" title="Not connected">
          Add your Cashfree client ID and secret key below.
        </Banner>
      ) : !ready ? (
        <Banner tone="warning" title="Almost there">
          Cashfree has not accepted these keys yet. Check them below, or use Test connection.
        </Banner>
      ) : (
        <Banner tone="success" title="Taking payments">
          Connected to your {environmentName(connection.environment).toLowerCase()} account. "Cashfree" is offered at
          checkout.
        </Banner>
      )}

      {warnings.map((warning) => (
        <Banner tone="warning" title="Before you take a payment">
          {warning.message}
          {warning.detail ? (
            <>
              {' '}
              <Code>{warning.detail}</Code>
            </>
          ) : null}
        </Banner>
      ))}

      <Card
        title={connection ? 'Change your Cashfree keys' : 'Connect Cashfree'}
        description={
          <>
            In the Cashfree Dashboard open Developers → API Keys and copy the Client ID and Secret Key for the
            environment you want. A sandbox key pair (<Code>TEST…</Code>) takes payments with test cards and moves no
            real money. The secret is stored encrypted in your shop and is never shown again.
          </>
        }
      >
        <Form action="/api/settings" reload>
          <Select
            label="Environment"
            name="environment"
            value={connection?.environment ?? 'sandbox'}
            options={[
              { value: 'sandbox', label: 'Sandbox (test payments)' },
              { value: 'production', label: 'Production (real payments)' },
            ]}
          />
          <TextField
            label="Client ID"
            name="clientId"
            placeholder={connection ? `Saved (${connection.clientIdHint}); enter a new one to replace it` : 'TEST1055…'}
            autocomplete="off"
          />
          <TextField
            label="Secret key"
            name="clientSecret"
            type="password"
            placeholder={connection ? 'Saved (enter a new secret to replace it)' : 'cfsk_ma_…'}
          />
          <div>
            <Button>Save</Button>
          </div>
        </Form>
      </Card>

      <Card
        title="Webhook"
        description={
          <>
            No dashboard webhook is needed: every order this app creates tells Cashfree where to report, so payments and
            refunds arrive at the address below on their own. If you add a webhook in the Cashfree Dashboard as well, it
            gets harmless duplicates that are ignored.
          </>
        }
      >
        <CopyableCode value={webhookUrl} />
        <Text tone="subdued">
          Cashfree must be able to reach this address over https. On a local install, point a tunnel at the app and set
          <Code>CASHFREE_APP_URL</Code> to the tunnel's address.
        </Text>
      </Card>

      {connection ? (
        <Card
          title="Test connection"
          description="Ask Cashfree whether the saved keys work, without changing anything."
        >
          <Form action="/api/test" reload>
            <div>
              <Button>Test connection</Button>
            </div>
          </Form>
        </Card>
      ) : null}
    </Page>
  )
}
