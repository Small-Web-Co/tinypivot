import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { extractSQLFromResponse } from '../../packages/core/src/ai/prompts'
import { createTinyPivotHandler } from '../../packages/server/src/unified-handler'

describe('extractSQLFromResponse', () => {
  it('keeps the WITH queries the prompt asks for', () => {
    const sql = 'WITH a AS (SELECT 1 AS n) SELECT * FROM a'
    expect(extractSQLFromResponse(`\`\`\`sql\n${sql}\n\`\`\`\nInsight.`)).toBe(sql)
    expect(extractSQLFromResponse('```sql\nselect 1\n```')).toBe('select 1')
  })

  it('still ignores anything that is not a read query', () => {
    expect(extractSQLFromResponse('```sql\nDELETE FROM a\n```')).toBeNull()
    expect(extractSQLFromResponse('```sql\nWITHDRAW\n```')).toBeNull()
  })
})

describe('chat requests', () => {
  beforeEach(() => {
    vi.stubEnv('AI_MODEL', '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  const messages = [
    { role: 'user', content: 'Instructions and schemas' },
    { role: 'assistant', content: 'Ready.' },
    { role: 'user', content: 'Top plans?' },
  ]
  const cached = [{ type: 'text', text: 'Instructions and schemas', cache_control: { type: 'ephemeral' } }]

  async function sentBody(apiKey: string, model?: string, body = messages) {
    const fetchMock = vi.fn(async (_url: string, _init: { body: string }) =>
      new Response(JSON.stringify({ content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'ok' }], choices: [{ message: { content: 'ok' } }] })))
    vi.stubGlobal('fetch', fetchMock)
    const handler = createTinyPivotHandler({ apiKey, model })
    const response = await handler(new Request('http://localhost/api', { method: 'POST', body: JSON.stringify({ action: 'chat', messages: body }) }))
    expect(response.status).toBe(200)
    expect((await response.json()).content).toBe('ok')
    return JSON.parse(fetchMock.mock.calls[0][1].body)
  }
  const sentMessages = async (...args: Parameters<typeof sentBody>) => (await sentBody(...args)).messages

  it('marks only the instructions for Claude, direct or through OpenRouter', async () => {
    for (const [key, model] of [['sk-ant-test', 'claude-haiku-4-5'], ['sk-or-test', 'anthropic/claude-haiku-4.5']])
      expect(await sentMessages(key, model)).toEqual([{ role: 'user', content: cached }, ...messages.slice(1)])
  })

  it('leaves other models, and a lone question, as they were', async () => {
    expect(await sentMessages('sk-test', 'gpt-4o-mini')).toEqual(messages)
    expect(await sentMessages('sk-or-test', 'openai/gpt-4o-mini')).toEqual(messages)
    expect(await sentMessages('sk-ant-test', 'claude-haiku-4-5', messages.slice(2))).toEqual(messages.slice(2))
  })

  it('defaults to Haiku 5.5 with thinking off, and leaves a chosen model\'s thinking alone', async () => {
    expect(await sentBody('sk-ant-test')).toMatchObject({ model: 'claude-haiku-5-5', thinking: { type: 'disabled' } })
    expect(await sentBody('sk-or-test')).toMatchObject({ model: 'anthropic/claude-haiku-5.5', reasoning: { effort: 'none' } })
    expect(await sentBody('sk-ant-test', 'claude-opus-5-6')).not.toHaveProperty('thinking')
    expect(await sentBody('sk-test')).not.toHaveProperty('reasoning')
  })
})
