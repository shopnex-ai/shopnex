// "Connect an AI assistant": makes a token with the permissions for what the assistant may do, and shows the lines that
// Claude Code, Claude Desktop, Cursor and others need, with this shop's address and the token already in them. The
// token is shown once, as everywhere else; it is an ordinary API token and is revoked from Settings → API tokens.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CopyIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { orpc } from '@/lib/orpc'
import { claudeCodeCommand, clientConfig, mcpScopes, mcpTokenName, type McpAccess } from '@/lib/mcp-setup'

const ACCESS = [
  { value: 'read', label: 'Look only: products, orders, customers and discounts' },
  { value: 'write', label: 'Look and make changes: it drafts, you confirm what goes live' },
] as const

type Created = { token: string; access: McpAccess; url: string }

export function McpConnectCard() {
  const queryClient = useQueryClient()
  const [access, setAccess] = useState<McpAccess>('read')
  // Held only until it is closed: the token cannot be shown again
  const [created, setCreated] = useState<Created | null>(null)
  const create = useMutation(orpc.admin.apiTokens.create.mutationOptions())

  async function onCreate() {
    try {
      const token = await create.mutateAsync({ name: mcpTokenName(access), scopes: mcpScopes(access) })
      await queryClient.invalidateQueries({ queryKey: orpc.admin.apiTokens.key() })
      setCreated({ token: token.token, access, url: window.location.origin })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not create the token')
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Connect an AI assistant</CardTitle>
        <CardDescription>
          Let Claude, Cursor or another MCP client look after this shop: ask about sales and stock, or have it draft
          products and discounts. It gets its own token and can never do more than the permissions you choose here.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {created ? (
          <Setup created={created} onDone={() => setCreated(null)} />
        ) : (
          <>
            <Field>
              <FieldLabel>What may it do?</FieldLabel>
              <Select items={ACCESS} value={access} onValueChange={(value) => setAccess(value as McpAccess)}>
                <SelectTrigger aria-label="What the assistant may do">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ACCESS.map((a) => (
                    <SelectItem key={a.value} value={a.value}>
                      {a.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldDescription>
                Anything that goes live, ships, cancels or refunds asks you first. You can revoke the token at any time
                under API tokens.
              </FieldDescription>
            </Field>
            <Button onClick={() => void onCreate()} disabled={create.isPending}>
              {create.isPending ? 'Creating…' : 'Create token and show setup'}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  )
}

function Setup({ created, onDone }: { created: Created; onDone: () => void }) {
  const setup = { url: created.url, token: created.token, access: created.access }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        The token is inside the lines below and this is the only time they are shown. Paste one into your client; if it
        is lost, revoke the token and make a new one.
      </p>
      <Snippet label="Claude Code" text={claudeCodeCommand(setup)} />
      <Snippet
        label="Claude Desktop, Cursor, Cline, Windsurf"
        hint="Add to claude_desktop_config.json or .cursor/mcp.json, then restart the app."
        text={clientConfig(setup)}
      />
      <Button variant="outline" onClick={onDone}>
        Done
      </Button>
    </div>
  )
}

function Snippet({ label, hint, text }: { label: string; hint?: string; text: string }) {
  return (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      <div className="flex items-start gap-1">
        <pre className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all">
          {text}
        </pre>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Copy the ${label} setup`}
          onClick={async () => {
            await navigator.clipboard.writeText(text)
            toast.success('Copied')
          }}
        >
          <CopyIcon />
        </Button>
      </div>
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  )
}
