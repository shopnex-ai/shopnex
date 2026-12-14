import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { createClient } from '../src/client'
import { createServer } from '../src/server'

// The Anthropic API and every MCP client read these schemas: each must be valid JSON Schema 2020-12, an object at the
// root (no oneOf/anyOf/allOf there), and say which arguments are required as a list of names. The SDK stamps each
// schema with `$schema: draft-07`; the keywords tools use (type, properties, required, enum, items, minimum) mean the
// same in 2020-12, so the schema is checked without that stamp.
async function listTools(readOnly: boolean) {
  const [a, b] = InMemoryTransport.createLinkedPair()
  await createServer(createClient({ url: 'http://shop.test/', token: 'sk_test' }), { readOnly }).connect(a)
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(b)
  return (await client.listTools()).tools
}

describe('tool schemas', () => {
  for (const readOnly of [false, true]) {
    it(`every input schema is valid JSON Schema 2020-12 (${readOnly ? 'read-only' : 'all tools'})`, async () => {
      const tools = await listTools(readOnly)
      assert.ok(tools.length > 0)
      const ajv = new Ajv2020({ strict: true })
      for (const tool of tools) {
        const { $schema: _dialect, ...schema } = tool.inputSchema as Record<string, unknown>
        assert.equal(schema.type, 'object', `${tool.name}: the root must be an object`)
        for (const key of ['oneOf', 'anyOf', 'allOf', 'not', 'enum']) {
          assert.ok(!(key in schema), `${tool.name}: ${key} at the root of the input schema`)
        }
        assert.ok(ajv.validateSchema(schema), `${tool.name}: ${JSON.stringify(ajv.errors)}`)
        const required = (schema.required ?? []) as unknown
        assert.ok(
          Array.isArray(required) && required.every((item) => typeof item === 'string'),
          `${tool.name}: required`,
        )
        assert.ok(tool.description, `${tool.name}: a tool needs a description`)
        assert.ok(/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name), `${tool.name}: not a valid tool name`)
      }
    })
  }
})
