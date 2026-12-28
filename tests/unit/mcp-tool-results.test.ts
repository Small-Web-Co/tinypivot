import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTinyPivotMcpServer } from '../../packages/mcp/src/index'
import { INTERACTIVE_ROW_LIMIT, ROW_PAGE_SIZE } from '../../packages/mcp/src/limits'
import { installTestLicenseKeypair } from '../helpers/license'

const WIDGET_ONLY_TOOLS = ['fetch_dataset_rows', 'set_session_model', 'record_local_action', 'get_datasets_state']
const ROWS = Array.from({ length: 300 }, (_, i) => ({
  month: ['Jan', 'Feb', 'Mar'][i % 3],
  region: i % 2 ? 'EMEA' : 'APAC',
  mrr: 1000 + i,
}))
const LOAD_ARGS = {
  name: 'acme-orders',
  rows: ROWS,
  chartConfig: { type: 'bar', xAxisField: 'month', yAxisField: 'mrr', aggregation: 'sum' },
}

async function connectClient(capabilities: Record<string, unknown>, name = 'test-host') {
  const { server } = createTinyPivotMcpServer()
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name, version: '1.0.0' }, { capabilities })
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  return client
}

describe('what a data tool hands back depends on whether the host renders the widget', () => {
  beforeEach(() => {
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.stubEnv('PASEO_AGENT_ID', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('terminal host with no MCP Apps support', () => {
    it('returns the text alone, so the widget payload never reaches the model', async () => {
      const client = await connectClient({})
      const result = await client.callTool({ name: 'load_data', arguments: LOAD_ARGS })

      expect(result.structuredContent).toBeUndefined()
      const content = result.content as Array<{ type: string, text: string }>
      expect(content).toHaveLength(1)
      expect(content[0].text).toContain('| month | sum(mrr) |')
      // 300 rows went in; the reply is a summary, not the rows.
      expect(JSON.stringify(result).length).toBeLessThan(6000)
      expect(JSON.stringify(result)).not.toContain('previewRows')
    })

    it('does not list the widget-only tools', async () => {
      const client = await connectClient({})
      const names = (await client.listTools()).tools.map(tool => tool.name)

      expect(names).toEqual(expect.arrayContaining(['load_data', 'load_file', 'configure_chart', 'configure_pivot']))
      for (const tool of WIDGET_ONLY_TOOLS)
        expect(names).not.toContain(tool)
    })
  })

  describe('host that renders MCP Apps', () => {
    const uiCapabilities = { extensions: { 'io.modelcontextprotocol/ui': {} } }

    it('includes the widget payload next to the text', async () => {
      const client = await connectClient(uiCapabilities)
      const result = await client.callTool({ name: 'load_data', arguments: LOAD_ARGS })
      const payload = result.structuredContent as { previewRows: unknown[], totalRows: number }

      expect(payload.totalRows).toBe(ROWS.length)
      expect(payload.previewRows.length).toBeGreaterThan(0)
      expect((result.content as Array<{ text: string }>)[0].text).toContain('acme-orders')
    })

    it('tells the model the user already sees the view, so it does not repeat the card', async () => {
      const client = await connectClient(uiCapabilities)
      const result = await client.callTool({ name: 'load_data', arguments: LOAD_ARGS })
      const text = (result.content as Array<{ text: string }>)[0].text

      expect(text).toContain('do not repeat the card')
      expect(text).not.toContain('Show the card above to the user verbatim.')
    })

    it('tells pi not to repeat the card its TinyPivot extension already draws', async () => {
      const client = await connectClient({}, 'pi')
      const result = await client.callTool({ name: 'load_data', arguments: LOAD_ARGS })
      const text = (result.content as Array<{ text: string }>)[0].text

      expect(text).toContain('pi extension already shows the user this card')
      expect(text).not.toContain('Show the card above to the user verbatim.')
    })

    it('uses mobile-safe Markdown pivots, and with text charts on, open-right charts across every chat/terminal harness (and headless pi under Paseo)', async () => {
      const harnesses = [
        { name: 'claude-code', paseo: false },
        { name: 'cursor', paseo: false },
        { name: 'opencode', paseo: false },
        { name: 'antigravity', paseo: false },
        { name: 'antigravity-cli', paseo: false },
        { name: 'codex', paseo: false },
        { name: 'pi', paseo: true },
      ]

      vi.stubEnv('TINYPIVOT_TERMINAL_CHARTS', '1')
      for (const harness of harnesses) {
        vi.stubEnv('PASEO_AGENT_ID', harness.paseo ? 'agent_test_paseo' : '')
        const { server } = createTinyPivotMcpServer({ companionUrl: 'http://127.0.0.1:47317/s/harness' })
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
        const client = new Client({ name: harness.name, version: '1.0.0' }, { capabilities: {} })
        await server.connect(serverTransport)
        await client.connect(clientTransport)

        const pivotRes = await client.callTool({
          name: 'load_data',
          arguments: {
            name: 'acme-orders',
            rows: ROWS,
            pivotConfig: { rowFields: ['region'], columnFields: ['month'], valueFields: [{ field: 'mrr', aggregation: 'sum' }] },
          },
        })
        const pivotText = (pivotRes.content as Array<{ text: string }>)[0].text
        expect(pivotText, `${harness.name} pivot`).not.toContain('```text')
        expect(pivotText, `${harness.name} pivot`).toContain('| region |')
        expect(pivotText, `${harness.name} pivot`).toContain('Studio: http://127.0.0.1:47317/s/harness')
        expect(pivotText, `${harness.name} pivot`).toContain('not inside a code fence')

        const chartRes = await client.callTool({ name: 'load_data', arguments: LOAD_ARGS })
        const chartText = (chartRes.content as Array<{ text: string }>)[0].text
        expect(chartText, `${harness.name} chart`).toContain('```text\n╭─')
        expect(chartText, `${harness.name} chart`).not.toContain('─╮')
        expect(chartText, `${harness.name} chart`).not.toContain('─╯')
        expect(chartText, `${harness.name} chart`).toContain('\nStudio: http://127.0.0.1:47317/s/harness')
        expect(chartText, `${harness.name} chart`).toContain('Show the card above to the user verbatim.')
      }
    })

    it('keeps the widget-only tools available', async () => {
      const client = await connectClient(uiCapabilities)
      const names = (await client.listTools()).tools.map(tool => tool.name)

      expect(names).toEqual(expect.arrayContaining(WIDGET_ONLY_TOOLS))
    })
  })
})

describe('the card a load answers with', () => {
  const textOf = (result: unknown) => ((result as { content: Array<{ text: string }> }).content[0].text)

  beforeEach(() => {
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.stubEnv('PASEO_AGENT_ID', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is the pivot table when the load asks for a pivot and no chart', async () => {
    const client = await connectClient({})
    const result = await client.callTool({
      name: 'load_data',
      arguments: {
        name: 'acme-orders',
        rows: ROWS,
        pivotConfig: { rowFields: ['region'], columnFields: ['month'], valueFields: [{ field: 'mrr', aggregation: 'sum' }] },
      },
    })

    expect(textOf(result)).toContain('| region |')
    expect(textOf(result)).toContain('Trend')
    expect(textOf(result)).toContain('Columns:')
  })

  it('is the chart when a chart is asked for, even alongside a pivot', async () => {
    const client = await connectClient({})
    const result = await client.callTool({
      name: 'load_data',
      arguments: {
        ...LOAD_ARGS,
        pivotConfig: { rowFields: ['region'], columnFields: ['month'], valueFields: [{ field: 'mrr', aggregation: 'sum' }] },
      },
    })

    expect(textOf(result)).toContain('| month | sum(mrr) |')
    expect(textOf(result)).not.toContain('Trend')
  })
})

describe('a chart result', () => {
  beforeEach(() => {
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.stubEnv('PASEO_AGENT_ID', '')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })
  const load = async (client: Client, args: Record<string, unknown> = LOAD_ARGS) =>
    ((await client.callTool({ name: 'load_data', arguments: args })).content as Array<{ text: string }>)[0].text

  it('gives the numbers instead of a drawing, and does not ask for a reprint', async () => {
    const text = await load(await connectClient({}, 'claude-code'))
    expect(text).not.toMatch(/```text|[╭\u2800-\u28FF]/)
    expect(text).toContain('Total 344,850.')
    expect(text).not.toContain('verbatim')
  })

  it('gives every plotted value in full when there are few, one column per series', async () => {
    const text = await load(await connectClient({}), {
      name: 'rates',
      rows: [
        { month: 'Jan', region: 'A|B', rate: 0.123456, sales: 1234567.89 },
        { month: 'Feb', region: 'A|B', rate: 0.2, sales: 5 },
        { month: 'Feb', region: 'C', rate: 0.3, sales: 7 },
      ],
      chartConfig: { type: 'line', xAxisField: 'month', yAxisField: 'sales', seriesField: 'region' },
    })
    expect(text).toContain('| month | A\\|B | C |')
    expect(text).toContain('| Jan | 1,234,567.89 |')
  })

  it('summarises a long series and says where the rest is', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ day: `d${String(i).padStart(3, '0')}`, n: i + 1 }))
    const text = await load(await connectClient({}), { name: 'days', rows, chartConfig: { type: 'line', xAxisField: 'day', yAxisField: 'n' } })
    expect(text).toContain('- sum(n): total 20,100, high 200 (d199), low 1 (d000)')
    expect(text).toContain('Every value is in the Studio chart')
  })

  it('still draws the card for the pi extension and the Paseo plugin, unless turned off', async () => {
    expect(await load(await connectClient({}, 'pi'))).toContain('```text')
    vi.stubEnv('PASEO_AGENT_ID', 'agent_test')
    expect(await load(await connectClient({}, 'claude-code'))).toContain('```text')
    vi.stubEnv('TINYPIVOT_TERMINAL_CHARTS', '0')
    expect(await load(await connectClient({}, 'pi'))).not.toContain('```text')
  })
})

describe('paging a large dataset into the widget', () => {
  beforeEach(() => {
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.stubEnv('PASEO_AGENT_ID', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('serves rows page by page so the widget can load past its first request', async () => {
    const signer = installTestLicenseKeypair()
    const total = ROW_PAGE_SIZE + 40
    const { server } = createTinyPivotMcpServer({ licenseKey: signer.signLicense('MCPP') })
    try {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: 'test-host', version: '1.0.0' }, { capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } } })
      await server.connect(serverTransport)
      await client.connect(clientTransport)

      await client.callTool({
        name: 'load_data',
        arguments: { name: 'big', rows: Array.from({ length: total }, (_, i) => ({ id: i, mrr: i % 9 })) },
      })
      const page = async (offset: number) => (await client.callTool({
        name: 'fetch_dataset_rows',
        arguments: { offset, limit: ROW_PAGE_SIZE },
      })).structuredContent as { rows: Array<{ id: number }>, totalRows: number }

      const first = await page(0)
      const second = await page(ROW_PAGE_SIZE)
      expect(first.totalRows).toBe(total)
      expect(first.rows).toHaveLength(ROW_PAGE_SIZE)
      expect(second.rows.map(row => row.id)).toEqual(Array.from({ length: 40 }, (_, i) => ROW_PAGE_SIZE + i))
      expect(INTERACTIVE_ROW_LIMIT).toBeGreaterThanOrEqual(ROW_PAGE_SIZE)
    }
    finally {
      signer.restore()
    }
  })
})

describe('what TinyPivot costs on every request', () => {
  /** Characters over 4: close enough to compare sizes, which is all these tests do. */
  const roughTokens = (value: unknown) => Math.round(JSON.stringify(value).length / 4)

  beforeEach(() => {
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.stubEnv('DATABASE_URL', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('keeps tool definitions and instructions small', async () => {
    const client = await connectClient({})
    const { tools } = await client.listTools()
    const definitions = tools.map(tool => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema }))

    expect(roughTokens(definitions) + roughTokens(client.getInstructions())).toBeLessThan(2_650)
  })

  it('lists the Postgres tool only when a database is configured', async () => {
    const names = async () => (await (await connectClient({})).listTools()).tools.map(tool => tool.name)
    expect(await names()).not.toContain('query_postgres')

    vi.stubEnv('DATABASE_URL', 'postgres://reader@localhost:5432/analytics')
    expect(await names()).toContain('query_postgres')
  })

  it('does not ask the model for its own name on every call', async () => {
    const { tools } = await (await connectClient({})).listTools()
    for (const tool of tools)
      expect(Object.keys(tool.inputSchema.properties ?? {}), tool.name).not.toContain('model')
  })

  it('tells the model not to reprint cards when that setting is off', async () => {
    vi.stubEnv('TINYPIVOT_REPRINT_CARDS', '0')
    const client = await connectClient({})
    expect(client.getInstructions()).toContain('Do not reprint')
    expect(client.getInstructions()).not.toContain('show the returned')
  })
})

describe('small tables in replies', () => {
  it('still link to the Studio, so a pi session can find it', async () => {
    const { formatDatasetSummary } = await import('../../packages/mcp/src/summary')
    const { DatasetStore } = await import('../../packages/mcp/src/store')
    const ds = new DatasetStore().register({ name: 'Top', source: 'test', rows: [{ country: 'US', mrr: 10 }, { country: 'CA', mrr: 8 }], viewMode: 'grid' })
    const text = formatDatasetSummary(ds, 'http://127.0.0.1:47317')
    expect(text).toContain('| country | mrr |')
    expect(text).toContain('Studio: http://127.0.0.1:47317')
  })
})

describe('the theme slash command', () => {
  beforeEach(() => {
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.stubEnv('TINYPIVOT_LICENSE_KEY', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is listed as a prompt and completes theme names', async () => {
    const client = await connectClient({})
    expect((await client.listPrompts()).prompts.map(prompt => prompt.name)).toContain('theme')

    const completion = await client.complete({ ref: { type: 'ref/prompt', name: 'theme' }, argument: { name: 'name', value: 'crt' } })
    expect(completion.completion.values).toEqual(['crt-amber', 'crt-green'])
  })

  it('lists the themes when none is named, and needs Pro for the extra ones', async () => {
    const client = await connectClient({})
    const textOf = async (args: Record<string, string>) => {
      const { messages } = await client.getPrompt({ name: 'theme', arguments: args })
      return (messages[0].content as { text: string }).text
    }

    expect(await textOf({})).toContain('paper, greenbar, onebit')
    expect(await textOf({ name: 'Paper' })).toContain('require TinyPivot Pro')
  })
})

describe('the Studio link in each reply', () => {
  beforeEach(() => {
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.stubEnv('PASEO_AGENT_ID', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('is asked for on every reply, so a Studio that stopped starts again under its new address', async () => {
    const links = ['http://127.0.0.1:47317/s/one', 'http://127.0.0.1:51000/s/one']
    const ensureCompanion = vi.fn(async () => links.shift())
    const { server } = createTinyPivotMcpServer({ ensureCompanion })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'pi', version: '1.0.0' }, { capabilities: {} })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    const textOf = async () => ((await client.callTool({ name: 'load_data', arguments: LOAD_ARGS })).content as Array<{ text: string }>)[0].text

    expect(await textOf()).toContain('http://127.0.0.1:47317/s/one')
    expect(await textOf()).toContain('http://127.0.0.1:51000/s/one')
    expect(ensureCompanion).toHaveBeenCalledTimes(2)
    // A terminal has no view of its own: the CLI opens the Studio itself.
    expect(ensureCompanion).toHaveBeenCalledWith({ open: true })
  })

  it('reaches desktop apps too, where TinyPivot\'s view asks the app to open the Studio', async () => {
    const ensureCompanion = vi.fn(async () => 'http://127.0.0.1:47317/s/one')
    const { server } = createTinyPivotMcpServer({ ensureCompanion })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'claude-ai', version: '1.0.0' }, { capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } } })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    const result = await client.callTool({ name: 'load_data', arguments: LOAD_ARGS })

    expect((result.content as Array<{ text: string }>)[0].text).toContain('http://127.0.0.1:47317/s/one')
    expect((result.structuredContent as { studioUrl: string }).studioUrl).toBe('http://127.0.0.1:47317/s/one')
    // The view opens it through the app, so the CLI does not also open the system browser.
    expect(ensureCompanion).toHaveBeenCalledWith({ open: false })
  })
})

describe('token & imputed cost savings', () => {
  beforeEach(() => {
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.stubEnv('PASEO_AGENT_ID', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('counts a dataset once per session, and nothing for rows the model typed or the sample', async () => {
    const { DatasetStore } = await import('../../packages/mcp/src/store')
    const store = new DatasetStore({ savingsPath: null })
    const sample = store.get()!
    expect(store.claimDatasetSavings(sample, 100)).toBe(0)
    const load = (name: string) => store.register({ name, source: '/data/orders.csv', rows: ROWS })
    const first = load('orders')
    expect(store.claimDatasetSavings(first, 100)).toBe(first.estimatedDatasetTokens - 100)
    expect(store.claimDatasetSavings(first, 100)).toBe(0)
    expect(store.claimDatasetSavings(load('orders again'), 100)).toBe(0)
    expect(store.claimDatasetSavings(store.register({ name: 'typed', source: 'inline JSON', ingestionMode: 'inline', rows: ROWS }), 0)).toBe(0)
  })

  it('persists lifetime savings across sessions and exposes them to the agent via history(savings=true)', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { DatasetStore, formatSavingsReport } = await import('../../packages/mcp/src/store')

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-savings-'))
    const savingsPath = path.join(tmpDir, 'savings.json')
    try {
      const store1 = new DatasetStore({ savingsPath })
      store1.setActiveModel('claude-opus-5.5')
      store1.recordTurnSavings(120_000, undefined, 25_000)
      store1.recordLocalAction()

      const store2 = new DatasetStore({ savingsPath })
      const snap = store2.getSessionSavings()
      expect(snap.lifetime.tokensSaved).toBeGreaterThanOrEqual(122_500)
      expect(snap.lifetime.turns).toBe(1)
      expect(snap.lifetime.localActions).toBe(1)
      expect(snap.lifetime.rowsAnalyzed).toBe(25_000)
      expect(snap.lifetime.usdSaved).toBeGreaterThan(0.4)
      expect(formatSavingsReport(snap)).toContain('All-time')

      const { server } = createTinyPivotMcpServer({ store: store2 })
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: 'pi', version: '1.0.0' }, { capabilities: {} })
      await server.connect(serverTransport)
      await client.connect(clientTransport)
      const res = await client.callTool({ name: 'history', arguments: { savings: true } })
      const text = (res.content as Array<{ text: string }>)[0].text
      expect(text).toContain('TinyPivot Token & Cost Savings')
      expect(text).toContain('25,000 rows analyzed')
      expect(text).toContain('across 1 turns')
      expect(res.structuredContent).toBeUndefined()
    }
    finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('infers the active model automatically from harness configs, client names, and live session hooks', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { inferModelFromClient, resolveModelPricing } = await import('../../packages/mcp/src/pricing')
    const { DatasetStore } = await import('../../packages/mcp/src/store')
    const { buildPiExtensionSource } = await import('../../packages/mcp/src/pi-extension')
    const { buildOpenCodePluginSource } = await import('../../packages/mcp/src/opencode-plugin')

    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-home-'))
    try {
      fs.mkdirSync(path.join(fakeHome, '.pi', 'agent'), { recursive: true })
      fs.writeFileSync(path.join(fakeHome, '.pi', 'agent', 'settings.json'), JSON.stringify({ defaultModel: 'dgx-spark/DeepSeek-V4.1-Flash-1017-EXL3' }))
      fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true })
      fs.writeFileSync(path.join(fakeHome, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }))
      fs.mkdirSync(path.join(fakeHome, '.config', 'opencode'), { recursive: true })
      fs.writeFileSync(path.join(fakeHome, '.config', 'opencode', 'opencode.json'), JSON.stringify({ model: 'anthropic/claude-haiku-4-5' }))

      const piInferred = inferModelFromClient('pi', { homeDir: fakeHome, env: {} })
      expect(piInferred).toEqual({ model: 'dgx-spark/DeepSeek-V4.1-Flash-1017-EXL3', source: 'config' })
      expect(resolveModelPricing(piInferred!.model)).toMatchObject({ name: 'DeepSeek-V4.1-Flash-1017-EXL3', provider: 'DeepSeek', ratePerMillion: 0.28 })

      expect(inferModelFromClient('claude-code', { homeDir: fakeHome, env: {} })).toEqual({ model: 'opus', source: 'config' })
      expect(inferModelFromClient('opencode', { homeDir: fakeHome, env: {} })).toEqual({ model: 'anthropic/claude-haiku-4-5', source: 'config' })
      expect(inferModelFromClient('antigravity', { homeDir: fakeHome, env: {} })).toEqual({ model: 'gemini-4-pro', source: 'client-default' })
      expect(inferModelFromClient('cursor', { homeDir: fakeHome, env: {} })).toBeNull()

      const store = new DatasetStore({ savingsPath: null })
      expect(store.getModelSource()).toBe('default')
      expect(store.setDetectedModel('dgx-spark/DeepSeek-V4.1-Flash-1017-EXL3', 'session')).toBe(true)
      expect(store.getModelSource()).toBe('session')
      expect(store.getActiveModel().name).toBe('DeepSeek-V4.1-Flash-1017-EXL3')

      expect(buildPiExtensionSource()).toContain('model_select')
      expect(buildPiExtensionSource()).toContain('/api/model')
      expect(buildOpenCodePluginSource()).toContain('lastAssistantModel')
      expect(buildOpenCodePluginSource()).toContain('/api/model')
    }
    finally {
      fs.rmSync(fakeHome, { recursive: true, force: true })
    }
  })
})
