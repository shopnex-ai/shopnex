// What "connect an AI assistant" hands out: the permissions for the token, and the lines a client needs to use it. The
// server itself is the @shopnex/mcp package, which a client starts and which talks to this shop's Admin API.

/** What the assistant tools read and change (see packages/mcp): products and stock, orders, customers, discounts */
const RESOURCES = ['products', 'orders', 'customers', 'discounts'] as const

export type McpAccess = 'read' | 'write'

/** Read-only, or the matching write scopes (write_x includes read_x) so it can draft changes */
export const mcpScopes = (access: McpAccess) => RESOURCES.map((r) => `${access}_${r}` as const)

export const mcpTokenName = (access: McpAccess) => (access === 'read' ? 'AI assistant (read only)' : 'AI assistant')

type Setup = { url: string; token: string; access: McpAccess }

// SHOPNEX_READ_ONLY removes every tool that changes something, whatever the token allows
const env = ({ url, token, access }: Setup) => ({
  SHOPNEX_URL: url.replace(/\/+$/, ''),
  SHOPNEX_TOKEN: token,
  ...(access === 'read' && { SHOPNEX_READ_ONLY: '1' }),
})

/** The one command for Claude Code */
export const claudeCodeCommand = (setup: Setup) =>
  `claude mcp add shopnex ${Object.entries(env(setup))
    .map(([k, v]) => `-e ${k}=${v}`)
    .join(' ')} -- npx -y @shopnex/mcp`

/** The block for Claude Desktop (`claude_desktop_config.json`), Cursor (`.cursor/mcp.json`), Cline and Windsurf */
export const clientConfig = (setup: Setup) =>
  JSON.stringify(
    { mcpServers: { shopnex: { command: 'npx', args: ['-y', '@shopnex/mcp'], env: env(setup) } } },
    null,
    2,
  )
