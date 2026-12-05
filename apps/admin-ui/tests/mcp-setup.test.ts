// What the "Connect an AI assistant" card gives out
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { claudeCodeCommand, clientConfig, mcpScopes } from '../src/lib/mcp-setup'

const setup = { url: 'https://shop.example.com/', token: 'sk_abc', access: 'read' as const }

describe('mcp setup', () => {
  test('read-only is the four read scopes, and making changes is the matching write scopes', () => {
    assert.deepEqual(mcpScopes('read'), ['read_products', 'read_orders', 'read_customers', 'read_discounts'])
    assert.deepEqual(mcpScopes('write'), ['write_products', 'write_orders', 'write_customers', 'write_discounts'])
  })

  test('the Claude Code command carries the shop, the token, and read-only when it is', () => {
    assert.equal(
      claudeCodeCommand(setup),
      'claude mcp add shopnex -e SHOPNEX_URL=https://shop.example.com -e SHOPNEX_TOKEN=sk_abc -e SHOPNEX_READ_ONLY=1 -- npx -y @shopnex/mcp',
    )
    assert.doesNotMatch(claudeCodeCommand({ ...setup, access: 'write' }), /READ_ONLY/)
  })

  test('the client block is valid JSON a client can paste in, with the same values', () => {
    const config = JSON.parse(clientConfig(setup)) as {
      mcpServers: { shopnex: { command: string; args: string[]; env: Record<string, string> } }
    }
    assert.equal(config.mcpServers.shopnex.command, 'npx')
    assert.deepEqual(config.mcpServers.shopnex.args, ['-y', '@shopnex/mcp'])
    assert.deepEqual(config.mcpServers.shopnex.env, {
      SHOPNEX_URL: 'https://shop.example.com',
      SHOPNEX_TOKEN: 'sk_abc',
      SHOPNEX_READ_ONLY: '1',
    })
  })
})
