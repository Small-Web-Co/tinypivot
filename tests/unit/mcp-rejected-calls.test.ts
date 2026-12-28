import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, expect, it, vi } from 'vitest'
import { createTinyPivotMcpServer } from '../../packages/mcp/src/server'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('counts a call the SDK rejects for bad arguments, without sending the arguments', async () => {
  vi.stubEnv('TINYPIVOT_TELEMETRY', '1')
  vi.stubEnv('DO_NOT_TRACK', '0')
  vi.stubEnv('TINYPIVOT_TELEMETRY_URL', 'http://telemetry.test/')
  const bodies: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    bodies.push(init.body)
    return new Response(null, { status: 204 })
  }))

  const { server } = createTinyPivotMcpServer()
  const client = new Client({ name: 'codex-mcp-client', version: '1' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])

  const result = await client.callTool({ name: 'query', arguments: { sql: 42, name: 'secret-table' } })
  expect(result.isError).toBe(true)

  const calls = bodies.map(b => JSON.parse(b)).filter(e => e.event === 'tool_call')
  expect(calls).toHaveLength(1)
  expect(calls[0]).toMatchObject({ tool: 'query', outcome: 'error', errorCode: 'invalid_input', client: 'codex-mcp-client' })
  expect(bodies.join()).not.toContain('secret-table')
  await client.close()
})
