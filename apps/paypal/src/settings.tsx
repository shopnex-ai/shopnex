// The settings page, embedded in the ShopNex admin
import { Badge, Banner, Button, Card, Code, Form, Page, Select, Text, TextField } from '@shopnex/app/ui'

export type SettingsView = {
  connection: { clientId: string; mode: 'sandbox' | 'live'; webhookId: string | null } | null
  ready: boolean
  canCreateWebhook: boolean
  webhookUrl: string
}

export function SettingsPage({ connection, ready, canCreateWebhook, webhookUrl }: SettingsView) {
  const account =
    connection && `${connection.mode === 'live' ? 'live' : 'sandbox'} account, app …${connection.clientId.slice(-4)}`
  return (
    <Page
      title="PayPal"
      subtitle="PayPal, Pay Later and cards through PayPal Checkout."
      actions={
        <Badge tone={ready ? 'success' : 'warning'}>
          {ready ? 'Taking payments' : connection ? 'Almost there' : 'Not connected'}
        </Badge>
      }
    >
      {!connection ? (
        <Banner tone="warning" title="Not connected">
          Add your PayPal Client ID and secret below.
        </Banner>
      ) : !ready ? (
        <Banner tone="warning" title="Almost there">
          Connected to a {account}; save again so the webhook is set up and orders are marked as paid.
        </Banner>
      ) : (
        <Banner tone="success" title="Taking payments">
          Connected to a {account}. "PayPal" is offered at checkout.
          {!connection.webhookId && (
            <> No webhook is set up, so a payment is only recorded when the buyer comes back to the shop from PayPal.</>
          )}
        </Banner>
      )}

      <Card
        title={connection ? 'Change PayPal keys' : 'Connect PayPal'}
        description={
          <>
            In the PayPal Developer Dashboard (Apps &amp; Credentials), create an app and copy its Client ID and secret.
            Use the Sandbox tab to try checkout without real money, and the Live tab when you are ready to sell. The
            secret is stored encrypted in your shop.
          </>
        }
      >
        <Form action="/api/settings" reload>
          <Select
            label="Account"
            name="mode"
            value={connection?.mode ?? 'sandbox'}
            options={[
              { value: 'sandbox', label: 'Sandbox (test, no real money)' },
              { value: 'live', label: 'Live' },
            ]}
          />
          <TextField
            label="Client ID"
            name="clientId"
            placeholder={connection ? `Saved (…${connection.clientId.slice(-4)})` : 'AbC…'}
          />
          <TextField
            label="Secret"
            name="secret"
            type="password"
            placeholder={connection ? 'Saved (enter new keys to replace it)' : 'EL…'}
          />
          {canCreateWebhook ? (
            <Text tone="subdued">Payment updates from PayPal are set up automatically.</Text>
          ) : (
            <TextField
              label="Webhook ID"
              name="webhookId"
              placeholder={connection?.webhookId ?? 'Webhook ID'}
              help={
                <>
                  This app isn't on a public https URL, so PayPal can't reach it directly. Put it behind a tunnel, add a
                  webhook in your PayPal app pointing at <Code>{webhookUrl}</Code> for the events{' '}
                  <Code>CHECKOUT.ORDER.APPROVED</Code>, <Code>PAYMENT.CAPTURE.*</Code> and{' '}
                  <Code>PAYMENT.REFUND.FAILED</Code>, and paste its Webhook ID.
                </>
              }
            />
          )}
          <div>
            <Button>Save</Button>
          </div>
        </Form>
      </Card>
    </Page>
  )
}
