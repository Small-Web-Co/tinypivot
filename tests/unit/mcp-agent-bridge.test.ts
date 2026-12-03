// @vitest-environment node
import type { CompanionServerHandle } from '../../packages/mcp/src/companion'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { commandEnablesChannel } from '../../packages/mcp/src/claude-channel'
import { startCompanionServer } from '../../packages/mcp/src/companion'
import { DuckDbRunner } from '../../packages/mcp/src/duckdb'
import { HistoryStore } from '../../packages/mcp/src/history'
import { buildOpenCodePluginSource } from '../../packages/mcp/src/opencode-plugin'
import { buildPiExtensionSource } from '../../packages/mcp/src/pi-extension'
import { DatasetStore } from '../../packages/mcp/src/store'
import { Studio } from '../../packages/mcp/src/studio'
import { installTestLicenseKeypair } from '../helpers/license'

let dir: string
let studio: Studio

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-bridge-'))
  studio = new Studio(new DatasetStore(), { history: new HistoryStore({ dir: path.join(dir, 'history') }), duck: new DuckDbRunner() })
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('sending to the agent', () => {
  it('goes straight into the conversation when a live connector takes it, and is refused otherwise', () => {
    expect(() => studio.addNote('Use net revenue')).toThrow('cannot receive messages from the Studio')
    expect(studio.recentSteps()).toEqual([])

    const pushed: string[] = []
    const disconnect = studio.agent.connect({ name: 'pi', push: (_note, text) => pushed.push(text) > 0 })
    studio.addNote('Split by plan', { attachment: { label: 'Row #3', text: 'region=EMEA, mrr=1800' } })
    expect(pushed[0]).toBe('Message from the user in TinyPivot Studio: Split by plan\nAttached (Row #3):\nregion=EMEA, mrr=1800')
    expect(studio.recentSteps().map(step => [step.actor, step.tool, step.why])).toEqual([['user', 'note', 'Split by plan']])
    expect(studio.snapshot().agent.live).toEqual(['pi'])

    disconnect()
    expect(studio.snapshot().agent.live).toEqual([])
  })
})

describe('claude Code channels', () => {
  it('counts only a Claude Code command line that names this server in a channel flag', () => {
    expect(commandEnablesChannel('claude --dangerously-load-development-channels server:tinypivot', 'tinypivot')).toBe(true)
    expect(commandEnablesChannel('node /usr/bin/claude --channels plugin:tinypivot@tinypivot', 'tinypivot')).toBe(true)
    expect(commandEnablesChannel('claude --channels server:other', 'tinypivot')).toBe(false)
    expect(commandEnablesChannel('claude --resume', 'tinypivot')).toBe(false)
  })
})

describe('pi extension bridge', () => {
  let handle: CompanionServerHandle

  afterEach(async () => {
    await handle?.close()
  })

  it('puts Studio messages into the pi session and sends the agent\'s answer back', async () => {
    handle = await startCompanionServer({ store: studio.store, studio, loadHtml: async () => '' })
    const js = ts.transpileModule(buildPiExtensionSource(), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    const file = path.join(dir, 'tinypivot-pi.mjs')
    fs.writeFileSync(file, js)
    const extension = (await import(pathToFileURL(file).href)).default as (pi: unknown) => void

    const handlers = new Map<string, (event: unknown, ctx?: unknown) => unknown>()
    const sent: Array<{ content: string, options: unknown }> = []
    extension({
      on: (name: string, fn: (event: unknown, ctx?: unknown) => unknown) => handlers.set(name, fn),
      sendMessage: (message: { content: string }, options: unknown) => sent.push({ content: message.content, options }),
      registerCommand: () => {},
    })

    // pi learns the Studio address from a TinyPivot tool reply.
    handlers.get('tool_execution_end')!({ toolName: 'codemode', result: { content: [{ type: 'text', text: `Loaded. Studio: ${handle.url}` }] } }, { hasUI: false })
    await vi.waitFor(() => expect(studio.snapshot().agent.live).toEqual(['pi']), { timeout: 3000 })
    // pi reports when it is working, so the Studio can show progress.
    await vi.waitFor(() => expect(studio.snapshot().agent.busy).toBe(true), { timeout: 3000 })
    await handlers.get('agent_settled')!({})
    expect(studio.snapshot().agent.busy).toBe(false)

    // A turn asked in the terminal that used TinyPivot sends its answer too, so the Studio can check it.
    await handlers.get('agent_end')!({ messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Revenue is 41.0K in all.' }] }] })
    await vi.waitFor(() => expect(studio.recentSteps().at(-1)).toMatchObject({ actor: 'agent', tool: 'reply', why: 'Revenue is 41.0K in all.' }), { timeout: 3000 })

    studio.addNote('Which region is biggest?')
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 3000 })
    expect(sent[0].content).toBe('Message from the user in TinyPivot Studio: Which region is biggest?')
    expect(sent[0].options).toEqual({ triggerTurn: true, deliverAs: 'steer' })

    // The turn the message started ends; its answer lands in the trace.
    await handlers.get('agent_end')!({ messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: [{ type: 'text', text: 'North America, at 17.1M.' }] }] })
    await vi.waitFor(() => expect(studio.recentSteps().at(-1)).toMatchObject({ actor: 'agent', tool: 'reply', why: 'North America, at 17.1M.' }), { timeout: 3000 })

    // A follow-up Q&A turn without any TinyPivot tool call (e.g. "What's the R squared?") still relays to Studio with its question.
    await handlers.get('agent_end')!({
      messages: [
        { role: 'user', content: 'What is the R squared?' },
        { role: 'assistant', content: [{ type: 'text', text: 'The R² is 0.87.' }] },
      ],
    })
    await vi.waitFor(() => expect(studio.recentSteps().at(-1)).toMatchObject({
      actor: 'agent',
      tool: 'reply',
      ask: 'What is the R squared?',
      why: 'The R² is 0.87.',
    }), { timeout: 3000 })

    handlers.get('session_shutdown')!({})
    await vi.waitFor(() => expect(studio.snapshot().agent.live).toEqual([]), { timeout: 3000 })
  }, 20_000)

  it('prevents cross-session bleed: ignores non-TinyPivot tool links, detaches on session_switch, and stops on 409 session mismatch', async () => {
    handle = await startCompanionServer({ store: studio.store, studio, loadHtml: async () => '' })
    const js = ts.transpileModule(buildPiExtensionSource(), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
    const file = path.join(dir, 'tinypivot-pi-iso.mjs')
    fs.writeFileSync(file, js)
    const extension = (await import(pathToFileURL(file).href)).default as (pi: unknown) => void

    const handlers = new Map<string, (event: unknown, ctx?: unknown) => unknown>()
    extension({
      on: (name: string, fn: (event: unknown, ctx?: unknown) => unknown) => handlers.set(name, fn),
      sendMessage: () => {},
      registerCommand: () => {},
    })

    // 1. A bash/read tool printing a Studio link must NEVER hijack the pi bridge.
    await handlers.get('tool_execution_end')!({ toolName: 'bash', result: { content: [{ type: 'text', text: `Studio: ${handle.link}` }] } }, { hasUI: false })
    expect(studio.snapshot().agent.live).toEqual([])

    // 2. A stale TinyPivot link naming a DIFFERENT sessionId on this port gets 409 and never injects a reply.
    await handlers.get('tool_execution_end')!({ toolName: 'tinypivot_query', result: { content: [{ type: 'text', text: `Studio: ${handle.url}/s/other-session` }] } }, { hasUI: false })
    await handlers.get('agent_end')!({ messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Leaked reply from another chat' }] }] })
    expect(studio.recentSteps().filter(s => s.tool === 'reply')).toEqual([])
    expect(studio.snapshot().agent.live).toEqual([])

    // 3. Binding to the real session works, and session_switch detaches cleanly so subsequent turns do not bleed.
    await handlers.get('tool_execution_end')!({ toolName: 'tinypivot_query', result: { content: [{ type: 'text', text: `Studio: ${handle.link}` }] } }, { hasUI: false })
    await vi.waitFor(() => expect(studio.snapshot().agent.live).toEqual(['pi']), { timeout: 3000 })
    handlers.get('session_switch')!({})
    await vi.waitFor(() => expect(studio.snapshot().agent.live).toEqual([]), { timeout: 3000 })
    await handlers.get('agent_end')!({ messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Reply in brand new chat' }] }] })
    expect(studio.recentSteps().filter(s => s.tool === 'reply')).toEqual([])
  }, 20_000)
})

describe('session isolation across companion routes', () => {
  let handleA: CompanionServerHandle
  let handleB: CompanionServerHandle

  afterEach(async () => {
    await handleA?.close()
    await handleB?.close()
  })

  it('rejects mismatched sessionId on reply, agent-status, agent-stream, model, events, and state', async () => {
    handleA = await startCompanionServer({ store: studio.store, studio, loadHtml: async () => '' })
    const headers = { 'Content-Type': 'application/json', 'x-tinypivot': '1' }

    const badReply = await fetch(`${handleA.url}/api/studio/reply`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'Wrong chat reply', sessionId: 'other-session-id' }),
    })
    expect(badReply.status).toBe(409)
    expect(studio.recentSteps().filter(s => s.tool === 'reply')).toEqual([])

    const badStatus = await fetch(`${handleA.url}/api/studio/agent-status`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ busy: true, sessionId: 'other-session-id' }),
    })
    expect(badStatus.status).toBe(409)
    expect(studio.snapshot().agent.busy).toBe(false)

    const badStream = await fetch(`${handleA.url}/api/studio/agent-stream?agent=pi&sessionId=other-session-id`, {
      headers: { 'x-tinypivot': '1' },
    })
    expect(badStream.status).toBe(409)

    const badModel = await fetch(`${handleA.url}/api/model`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: 'gpt-4o', sessionId: 'other-session-id' }),
    })
    expect(badModel.status).toBe(409)

    const badEvents = await fetch(`${handleA.url}/api/events?sessionId=unknown-session`)
    expect(badEvents.status).toBe(410)

    const badState = await fetch(`${handleA.url}/api/state?sessionId=unknown-session`)
    expect(badState.status).toBe(410)
  })

  it('keeps two concurrent OpenCode sessions completely isolated in the plugin', async () => {
    const studioB = new Studio(new DatasetStore(), { history: new HistoryStore({ dir: path.join(dir, 'history-b') }), duck: new DuckDbRunner() })
    handleA = await startCompanionServer({ store: studio.store, studio, loadHtml: async () => '' })
    handleB = await startCompanionServer({ store: studioB.store, studio: studioB, loadHtml: async () => '' })

    const file = path.join(dir, 'tinypivot-opencode-iso.mjs')
    fs.writeFileSync(file, buildOpenCodePluginSource())
    const mod = await import(pathToFileURL(file).href)

    const messagesBySession: Record<string, Array<{ info: { role: string }, parts: Array<{ type: string, text: string }> }>> = {
      ses_A: [
        { info: { role: 'user' }, parts: [{ type: 'text', text: 'Question A' }] },
        { info: { role: 'assistant' }, parts: [{ type: 'text', text: 'Answer strictly for A' }] },
      ],
      ses_B: [
        { info: { role: 'user' }, parts: [{ type: 'text', text: 'Question B' }] },
        { info: { role: 'assistant' }, parts: [{ type: 'text', text: 'Answer strictly for B' }] },
      ],
    }
    const client = {
      session: {
        promptAsync: async () => ({}),
        messages: async ({ path: { id } }: { path: { id: string } }) => ({ data: messagesBySession[id] ?? [] }),
      },
    }
    const hooks = await mod.TinyPivotStudio({ client })

    await hooks['tool.execute.after']({ tool: 'tinypivot_query', sessionID: 'ses_A', callID: 'a1' }, { content: [{ type: 'text', text: `Studio: ${handleA.link}` }] })
    await hooks['tool.execute.after']({ tool: 'tinypivot_query', sessionID: 'ses_B', callID: 'b1' }, { content: [{ type: 'text', text: `Studio: ${handleB.link}` }] })
    await vi.waitFor(() => {
      expect(studio.snapshot().agent.live).toEqual(['opencode'])
      expect(studioB.snapshot().agent.live).toEqual(['opencode'])
    }, { timeout: 3000 })

    // Only ses_A finishes -> its reply lands ONLY in Studio A, NEVER in Studio B.
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_A' } } })
    await vi.waitFor(() => expect(studio.recentSteps().at(-1)).toMatchObject({ tool: 'reply', why: 'Answer strictly for A' }), { timeout: 3000 })
    expect(studioB.recentSteps().filter(s => s.tool === 'reply')).toEqual([])

    // Now ses_B finishes -> its reply lands ONLY in Studio B, NEVER in Studio A.
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_B' } } })
    await vi.waitFor(() => expect(studioB.recentSteps().at(-1)).toMatchObject({ tool: 'reply', why: 'Answer strictly for B' }), { timeout: 3000 })
    expect(studio.recentSteps().filter(s => s.tool === 'reply')).toHaveLength(1)
  }, 20_000)
})

describe('openCode plugin bridge', () => {
  let handle: CompanionServerHandle

  afterEach(async () => {
    await handle?.close()
  })

  it('prompts the OpenCode session that used TinyPivot and sends its answer back', async () => {
    handle = await startCompanionServer({ store: studio.store, studio, loadHtml: async () => '' })
    const file = path.join(dir, 'tinypivot-opencode.mjs')
    fs.writeFileSync(file, buildOpenCodePluginSource())
    const mod = await import(pathToFileURL(file).href)
    // OpenCode calls every exported function as a plugin, so the file exports only the plugin.
    expect(Object.keys(mod)).toEqual(['TinyPivotStudio'])

    const prompts: Array<{ path: { id: string }, body: { parts: Array<{ type: string, text: string }> } }> = []
    const client = {
      session: {
        promptAsync: async (request: typeof prompts[number]) => {
          prompts.push(request)
          return {}
        },
        messages: async () => ({
          data: [
            { info: { role: 'user' }, parts: [{ type: 'text', text: 'Which region is biggest?' }] },
            { info: { role: 'assistant' }, parts: [{ type: 'reasoning', text: 'thinking' }, { type: 'text', text: 'North America, at 17.1M.' }] },
          ],
        }),
      },
    }
    const hooks = await mod.TinyPivotStudio({ client })

    // A tool that is not TinyPivot's does not connect the session.
    await hooks['tool.execute.after']({ tool: 'bash', sessionID: 'other', callID: 'c0' }, { output: `Studio: ${handle.url}` })
    expect(studio.snapshot().agent.live).toEqual([])

    // OpenCode names MCP tools <server>_<tool> and hands over their MCP content; the reply carries the Studio address.
    await hooks['tool.execute.after']({ tool: 'tinypivot_load_file', sessionID: 'ses_1', callID: 'c1' }, { content: [{ type: 'text', text: `Loaded. Studio: ${handle.url}` }] })
    await vi.waitFor(() => expect(studio.snapshot().agent.live).toEqual(['opencode']), { timeout: 3000 })

    // OpenCode reports when the session works, so the Studio can show progress.
    await hooks.event({ event: { type: 'session.status', properties: { sessionID: 'ses_1', status: { type: 'busy' } } } })
    expect(studio.snapshot().agent.busy).toBe(true)
    await hooks.event({ event: { type: 'session.status', properties: { sessionID: 'other', status: { type: 'idle' } } } })
    expect(studio.snapshot().agent.busy).toBe(true)
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_1' } } })
    expect(studio.snapshot().agent.busy).toBe(false)
    // A turn that used TinyPivot sends its answer to the Studio, even when it was asked in the terminal.
    await vi.waitFor(() => expect(studio.recentSteps().filter(step => step.tool === 'reply')).toHaveLength(1), { timeout: 3000 })
    // A later turn that did not use TinyPivot sends nothing.
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_1' } } })
    expect(studio.recentSteps().filter(step => step.tool === 'reply')).toHaveLength(1)

    studio.addNote('Which region is biggest?')
    await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 3000 })
    expect(prompts[0]).toEqual({ path: { id: 'ses_1' }, body: { parts: [{ type: 'text', text: 'Message from the user in TinyPivot Studio: Which region is biggest?' }] } })

    // The turn the message started ends; its answer lands in the trace.
    await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_1' } } })
    await vi.waitFor(() => expect(studio.recentSteps().at(-1)).toMatchObject({ actor: 'agent', tool: 'reply', why: 'North America, at 17.1M.' }), { timeout: 3000 })
  }, 20_000)
})

describe('claude Code channel server', () => {
  it('declares the channel, pushes Studio messages as channel events, and takes answers through studio_reply', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
    const { createTinyPivotMcpServer } = await import('../../packages/mcp/src/server')
    const { server } = createTinyPivotMcpServer({ store: studio.store, studio, claudeChannel: true })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'claude-code', version: '2.2.0' }, { capabilities: {} })
    const events: Array<{ content: string, meta: Record<string, string> }> = []
    client.fallbackNotificationHandler = async (notification) => {
      if (notification.method === 'notifications/claude/channel')
        events.push(notification.params as { content: string, meta: Record<string, string> })
    }
    await server.connect(serverTransport)
    await client.connect(clientTransport)

    expect(client.getServerCapabilities()?.experimental).toEqual({ 'claude/channel': {} })
    expect(client.getInstructions()).toContain('studio_reply')
    expect(studio.snapshot().agent).toEqual({ name: 'Claude Code', live: ['Claude Code channel'], busy: false })

    studio.addNote('Which region is biggest?')
    await vi.waitFor(() => expect(events).toHaveLength(1))
    expect(events[0].content).toContain('Message from the user in TinyPivot Studio: Which region is biggest?')
    expect(events[0].meta.message_id).toMatch(/^note-/)

    await client.callTool({ name: 'studio_reply', arguments: { text: 'North America.' } })
    expect(studio.recentSteps().at(-1)).toMatchObject({ actor: 'agent', tool: 'reply', why: 'North America.' })
  })

  it('offers no reply tool without a channel', async () => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js')
    const { createTinyPivotMcpServer } = await import('../../packages/mcp/src/server')
    const { server } = createTinyPivotMcpServer({ store: studio.store, studio, claudeChannel: false })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'claude-code', version: '2.2.0' }, { capabilities: {} })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    const { tools } = await client.listTools()
    expect(tools.map(tool => tool.name)).not.toContain('studio_reply')
    expect(client.getServerCapabilities()?.experimental).toBeUndefined()
    // The Studio offers the command that restarts into the same conversation with the channel on.
    expect(studio.snapshot().agent.hint?.command).toBe('claude --continue --dangerously-load-development-channels server:tinypivot')
  })
})

describe('agent answers', () => {
  it('leave out the terminal cards the agent echoed, which the Studio already shows', async () => {
    const { studioAnswer } = await import('../../packages/mcp/src/studio')
    const answer = 'Yes, March.\n\n```text\n╭─ Partner ─╮\n│ 163,459 │\n╰──────╯\n```\n\nEvery region drops.'
    expect(studioAnswer(answer)).toBe('Yes, March.\n\nEvery region drops.')
    expect(studioAnswer('```text\nplain block\n```')).toBe('```text\nplain block\n```')
  })

  it('leave out what the agent says about TinyPivot itself, keeping what it says about the data', async () => {
    const { studioAnswer } = await import('../../packages/mcp/src/studio')
    const answer = [
      '**Done — stacked bar of quarterly revenue by region is live in TinyPivot Studio:** http://127.0.0.1:47317/s/20261125-182841-wc3lbz5',
      '',
      'Note this is synthetic sample data I generated (16 rows), since no revenue file was provided. TinyPivot\'s built-in `sample_sales` dataset is also still loaded.',
      '- APAC grew fastest, +43.4%.',
      '- TinyPivot rendered the slope as a grouped bar in the text card.',
      'Studio: http://127.0.0.1:47391/s/20261125-x',
      '```sql',
      'SELECT 1 -- TinyPivot',
      '```',
    ].join('\n')
    expect(studioAnswer(answer)).toBe([
      'Note this is synthetic sample data I generated (16 rows), since no revenue file was provided.',
      '- APAC grew fastest, +43.4%.',
      '```sql',
      'SELECT 1 -- TinyPivot',
      '```',
    ].join('\n'))
    // An answer that is only about TinyPivot stays as it was rather than vanishing.
    expect(studioAnswer('The chart is in TinyPivot Studio.')).toBe('The chart is in TinyPivot Studio.')
  })
})

describe('pi extension cards', () => {
  it('make the Studio address in a card a clickable terminal link', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-pi-card-'))
    const file = path.join(dir, 'tinypivot-pi.mjs')
    fs.writeFileSync(file, ts.transpileModule(buildPiExtensionSource(), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText)
    const extension = (await import(pathToFileURL(file).href)).default as (pi: unknown) => void
    const handlers = new Map<string, (event: unknown, ctx?: unknown) => unknown>()
    let renderer: ((entry: { data: unknown }) => { render: (width: number) => string[] } | undefined) | undefined
    const entries: unknown[] = []
    extension({
      on: (name: string, fn: (event: unknown, ctx?: unknown) => unknown) => handlers.set(name, fn),
      registerEntryRenderer: (_type: string, fn: typeof renderer) => { renderer = fn },
      appendEntry: (_type: string, data: unknown) => entries.push(data),
      registerCommand: () => {},
    })
    const card = ['```text', '╭─ MRR ─────────╮', '│ ↗ Live: http://127.0.0.1:47317 │', '╰───────────────╯', '```'].join('\n')
    await handlers.get('tool_execution_end')!({ toolName: 'tinypivot_load_file', result: { content: [{ type: 'text', text: card }] } }, { hasUI: true })
    handlers.get('session_shutdown')!({})
    const lines = renderer!({ data: entries[0] })!.render(80)
    expect(lines.join('\n')).toContain('\u001B]8;;http://127.0.0.1:47317\u001B\\http://127.0.0.1:47317\u001B]8;;\u001B\\')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('pi extension coloured cards', () => {
  let handle: CompanionServerHandle
  let signer: ReturnType<typeof installTestLicenseKeypair> | undefined

  afterEach(async () => {
    signer?.restore()
    signer = undefined
    await handle?.close()
  })

  it('draws cards from codemode in the Studio\'s full colour', async () => {
    signer = installTestLicenseKeypair()
    const { formatTerminalChart } = await import('../../packages/mcp/src/terminal-chart')
    const rows = ['A', 'B'].flatMap(s => ['2026-01', '2026-02', '2026-03'].map((month, i) => ({ month, s, v: i + (s === 'A' ? 1 : 3) })))
    const chartConfig = { type: 'line' as const, xAxis: { field: 'month', role: 'dimension' as const }, yAxis: { field: 'v', role: 'measure' as const, aggregation: 'sum' as const }, seriesField: { field: 's', role: 'dimension' as const } }
    const dataset = studio.store.register({ name: 'Trend', source: 'test', rows, viewMode: 'chart', chartConfig })
    studio.store.setVisualTheme('crt-amber')
    handle = await startCompanionServer({ store: studio.store, studio, loadHtml: async () => '', licenseKey: signer.signLicense('MCPP') })

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-pi-colour-'))
    const file = path.join(dir, 'tinypivot-pi.mjs')
    fs.writeFileSync(file, ts.transpileModule(buildPiExtensionSource(), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText)
    const extension = (await import(pathToFileURL(file).href)).default as (pi: unknown) => void
    const handlers = new Map<string, (event: unknown, ctx?: unknown) => unknown>()
    let renderer: ((entry: { data: unknown }) => { render: (width: number) => string[] } | undefined) | undefined
    const entries: unknown[] = []
    extension({
      on: (name: string, fn: (event: unknown, ctx?: unknown) => unknown) => handlers.set(name, fn),
      registerEntryRenderer: (_type: string, fn: typeof renderer) => { renderer = fn },
      appendEntry: (_type: string, data: unknown) => entries.push(data),
      sendMessage: () => {},
      registerCommand: () => {},
    })
    const plainCard = formatTerminalChart(dataset, chartConfig, { companionUrl: handle.url, showBranding: false })
    await handlers.get('tool_execution_end')!({ toolName: 'codemode', result: { content: [{ type: 'text', text: `Loaded.\n${plainCard}` }] } }, { hasUI: true })
    handlers.get('session_shutdown')!({})

    const lines = renderer!({ data: entries[0] })!.render(100).join('\n')
    // The second amber series colour only appears when the Studio coloured the card by series.
    expect(lines).toContain('\u001B[38;2;255;122;26m')

    // Narrow viewports (e.g. mobile SSH or split tmux pane) clip ANSI lines without soft-wrapping.
    // eslint-disable-next-line no-control-regex
    const ansiRe = /\x1B\[[0-9;]*m|\x1B\]8;;[^\x1B]*\x1B\\/g
    const narrowLines = renderer!({ data: entries[0] })!.render(42)
    for (const line of narrowLines) {
      expect(line.replace(ansiRe, '').length).toBeLessThanOrEqual(42)
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }, 20_000)
})
