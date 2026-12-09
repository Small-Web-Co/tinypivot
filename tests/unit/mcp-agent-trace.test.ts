// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DuckDbRunner } from '../../packages/mcp/src/duckdb'
import { buildStandaloneHtmlReport } from '../../packages/mcp/src/export-html'
import {
  createTinyPivotMcpServer,
  extractAgentTraceFromCalls,
  extractSqlFilterPredicates,
  harvestLocalAgentTrace,
  HistoryStore,
  parseClaudeTranscriptLines,
  parseOpenCodeMessages,
  parsePiTranscriptLines,
  redactTraceSecrets,
  startCompanionServer,
  STUDIO_HEADER,
  unwrapCopySql,
} from '../../packages/mcp/src/index'
import { DatasetStore } from '../../packages/mcp/src/store'
import { Studio } from '../../packages/mcp/src/studio'

describe('agent-trace SQL & data-source/filtering harvester', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-agent-trace-'))
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
    vi.stubEnv('PASEO_AGENT_ID', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('unwraps COPY / \\copy statements, extracts BETWEEN-safe WHERE filters, and redacts credentials', () => {
    const copyStmt = `\\copy (WITH active_orders AS (SELECT o.region, o.net_arr FROM analytics.public.orders o JOIN analytics.public.accounts a ON a.id = o.account_id WHERE o.order_date BETWEEN '2026-10-01' AND '2026-12-31' AND a.segment = 'Enterprise' AND o.status NOT IN ('cancelled', 'refunded', 'void_duplicate', 'draft_internal', 'chargeback_hold')) SELECT region, SUM(net_arr) AS net_arr FROM active_orders GROUP BY 1) TO '/tmp/q4_enterprise.csv' WITH CSV HEADER`
    const unwrapped = unwrapCopySql(copyStmt)
    expect(unwrapped.outputFile).toBe('/tmp/q4_enterprise.csv')
    expect(unwrapped.sql).toContain('WITH active_orders AS')
    expect(unwrapped.sql).not.toContain('\\copy')

    const filters = extractSqlFilterPredicates(unwrapped.sql)
    expect(filters).toEqual([
      `o.order_date BETWEEN '2026-10-01' AND '2026-12-31'`,
      `a.segment = 'Enterprise'`,
      `o.status NOT IN (5 values)`,
    ])

    const dirty = `psql "postgresql://analyst:SuperSecretPass123!@db.acme.internal:5432/prod" -H "Authorization: Bearer sk-live-9876543210abcdef"`
    const redacted = redactTraceSecrets(dirty)
    expect(redacted).not.toContain('SuperSecretPass123!')
    expect(redacted).not.toContain('sk-live-9876543210abcdef')
    expect(redacted).toContain('<redacted>')
  })

  it('harvests SQL CLIs, external MCP DB queries, Python/Pandas filters, and shell pipelines while dropping auth/env noise', () => {
    const csvOut = path.join(tmpDir, 'regional_arr.csv')
    const transcriptLines = [
      JSON.stringify({
        type: 'user',
        message: { role: 'user', content: 'Show Q4 enterprise net ARR by region excluding test accounts' },
      }),
      // Noise & failed calls that MUST be ignored
      JSON.stringify({
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', id: 'tu-env', name: 'Bash', input: { command: 'cat ~/.snowflake/connections.toml' } },
            { type: 'tool_use', id: 'tu-fail', name: 'mcp__warehouse__execute_sql', input: { sql: 'SELECT * FROM broken_table' } },
            {
              type: 'tool_use',
              id: 'tu-explore',
              name: 'mcp__warehouse__execute_sql',
              input: { sql: `SELECT DISTINCT segment FROM ANALYTICS.CORE.DIM_ACCOUNTS WHERE is_active = true` },
            },
            {
              type: 'tool_use',
              id: 'tu-export',
              name: 'Bash',
              input: {
                command: `psql "$DATABASE_URL" -c "\\copy (SELECT a.region, a.account_id, o.gross_arr, o.discount_arr, o.is_test FROM public.orders o JOIN public.accounts a ON a.account_id = o.account_id WHERE o.fiscal_quarter = '2026-Q4' AND a.segment = 'Enterprise') TO '${csvOut}.raw.csv' WITH CSV HEADER"`,
              },
            },
            {
              type: 'tool_use',
              id: 'tu-py',
              name: 'Bash',
              input: {
                command: `python3 -c "
import pandas as pd
df = pd.read_csv('${csvOut}.raw.csv')
df = df[df['gross_arr'] > 0]
df = df.query('is_test == False')
df['net_arr'] = df['gross_arr'] - df['discount_arr']
out = df.groupby('region', as_index=False)['net_arr'].sum()
out.to_csv('${csvOut}', index=False)
"`,
              },
            },
            {
              type: 'tool_use',
              id: 'tu-wc',
              name: 'Bash',
              input: { command: `wc -l '${csvOut}'` },
            },
            {
              type: 'tool_use',
              id: 'tu-tp',
              name: 'mcp__tinypivot__load_file',
              input: { path: csvOut },
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'tu-env', content: 'account = "acme"' },
            { type: 'tool_result', tool_use_id: 'tu-fail', is_error: true, content: 'Object broken_table does not exist' },
            { type: 'tool_result', tool_use_id: 'tu-explore', content: 'Enterprise\nMid-Market\nSMB\n(3 rows)' },
            { type: 'tool_result', tool_use_id: 'tu-export', content: 'COPY 412' },
            { type: 'tool_result', tool_use_id: 'tu-py', content: '' },
            { type: 'tool_result', tool_use_id: 'tu-wc', content: `5 ${csvOut}` },
          ],
        },
      }),
    ]

    const calls = parseClaudeTranscriptLines(transcriptLines)
    const trace = extractAgentTraceFromCalls(calls, {
      targetFile: csvOut,
      datasetColumns: ['region', 'net_arr'],
    })

    // Credential probe, failed query, and TinyPivot's own tool call are excluded
    expect(trace.items.some(i => i.title.includes('connections.toml'))).toBe(false)
    expect(trace.items.some(i => i.sql?.includes('broken_table'))).toBe(false)
    expect(trace.items.some(i => i.tool.includes('tinypivot'))).toBe(false)

    // Exploratory warehouse check + Postgres COPY export + Python Pandas filter/export + wc -l check are captured!
    expect(trace.items.map(i => i.badge)).toEqual([
      'WAREHOUSE SQL',
      'POSTGRES → CSV',
      'PYTHON → CSV',
      'FILE CHECK',
    ])

    const pgExport = trace.items[1]
    expect(pgExport.sources).toEqual(expect.arrayContaining(['public.orders', 'public.accounts']))
    expect(pgExport.filters).toEqual([
      `o.fiscal_quarter = '2026-Q4'`,
      `a.segment = 'Enterprise'`,
    ])
    expect(pgExport.outcome).toBe('412 rows')

    const pyStep = trace.items[2]
    expect(pyStep.outputFile).toBe(csvOut)
    expect(pyStep.filters).toEqual(expect.arrayContaining([
      `gross_arr > 0`,
      `is_test == False`,
    ]))
    expect(pyStep.code).toContain('pd.read_csv')

    // Upstream SQL is promoted automatically
    expect(trace.producingSql?.sql).toContain('FROM public.orders o')
    expect(trace.producingSql?.sql).toContain(`o.fiscal_quarter = '2026-Q4'`)
  })

  it('parses pi and OpenCode session formats and discovers sibling .sql workup scripts', () => {
    const csvPath = path.join(tmpDir, 'cohort_retention.csv')
    const sqlPath = path.join(tmpDir, 'cohort_retention.sql')
    fs.writeFileSync(csvPath, 'cohort_month,retained_users\n2026-01,120\n2026-02,145\n')
    fs.writeFileSync(
      sqlPath,
      `SELECT cohort_month, COUNT(DISTINCT user_id) AS retained_users FROM analytics.events WHERE event_name = 'active_session' AND country = 'US' GROUP BY 1`,
    )

    const siblingHarvest = harvestLocalAgentTrace({
      targetFile: csvPath,
      datasetColumns: ['cohort_month', 'retained_users'],
    })
    expect(siblingHarvest.producingSql?.sql).toContain('FROM analytics.events')
    expect(siblingHarvest.items[0]?.filters).toEqual([
      `event_name = 'active_session'`,
      `country = 'US'`,
    ])

    const piLines = [
      JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'Check BigQuery' }] } }),
      JSON.stringify({
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            {
              type: 'toolCall',
              id: 'pi-1',
              name: 'bash',
              arguments: { command: `bq query --use_legacy_sql=false --format=csv "SELECT plan, COUNT(*) AS n FROM \`prod-proj.billing.subscriptions\` WHERE status = 'active' GROUP BY 1" > '${csvPath}'` },
            },
          ],
        },
      }),
      JSON.stringify({
        type: 'message',
        message: { role: 'toolResult', toolCallId: 'pi-1', isError: false, content: [{ type: 'text', text: 'Wrote 12 rows' }] },
      }),
    ]
    const piCalls = parsePiTranscriptLines(piLines)
    const piTrace = extractAgentTraceFromCalls(piCalls, { targetFile: csvPath })
    expect(piTrace.producingSql?.dialect).toBe('BigQuery SQL')
    expect(piTrace.items[0]?.badge).toContain('BIGQUERY')
    expect(piTrace.items[0]?.filters).toEqual([`status = 'active'`])

    const ocCalls = parseOpenCodeMessages([
      { info: { role: 'user' }, parts: [{ type: 'text', text: 'Filter JSONL with jq' }] },
      {
        info: { role: 'assistant' },
        parts: [
          {
            type: 'tool',
            tool: 'bash',
            state: {
              status: 'completed',
              input: { command: `csvgrep -c region -m EMEA '${csvPath}' > '${csvPath}.emea.csv'` },
              output: '',
            },
          },
        ],
      },
    ])
    const ocTrace = extractAgentTraceFromCalls(ocCalls, { targetFile: `${csvPath}.emea.csv` })
    expect(ocTrace.items[0]?.category).toBe('filter')
    expect(ocTrace.items[0]?.sources).toContain(csvPath)
  })

  it('automatically attaches upstream workup SQL and agentTrace on MCP load_file when caller omits sql', async () => {
    const csvPath = path.join(tmpDir, 'enterprise_q4.csv')
    fs.writeFileSync(csvPath, 'region,segment,net_arr\nNA,Enterprise,420000\nEMEA,Enterprise,310000\nAPAC,SMB,50000\n')

    const transcriptPath = path.join(tmpDir, 'claude-session.jsonl')
    const upstreamSql = `WITH filtered_deals AS (SELECT region, segment, amount AS net_arr FROM PROD_DW.SALES.FACT_OPPORTUNITIES WHERE stage_name = 'Closed Won' AND close_date >= '2026-10-01' AND is_deleted = FALSE) SELECT region, segment, SUM(net_arr) AS net_arr FROM filtered_deals GROUP BY 1, 2`
    fs.writeFileSync(
      transcriptPath,
      [
        JSON.stringify({ type: 'user', message: { role: 'user', content: 'Pull Q4 closed-won ARR by region' } }),
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [
              {
                type: 'tool_use',
                id: 'c1',
                name: 'Bash',
                input: { command: `snow sql -q "SELECT DISTINCT stage_name FROM PROD_DW.SALES.FACT_OPPORTUNITIES"` },
              },
              {
                type: 'tool_use',
                id: 'c2',
                name: 'Bash',
                input: { command: `snow sql --format CSV -q "${upstreamSql}" > '${csvPath}'` },
              },
            ],
          },
        }),
        JSON.stringify({
          type: 'user',
          message: {
            role: 'user',
            content: [
              { type: 'tool_result', tool_use_id: 'c1', content: 'Closed Won\nClosed Lost\n(2 rows)' },
              { type: 'tool_result', tool_use_id: 'c2', content: '' },
            ],
          },
        }),
      ].join('\n'),
    )
    vi.stubEnv('TINYPIVOT_AGENT_TRACE_PATH', transcriptPath)

    const store = new DatasetStore()
    const studio = new Studio(store, {
      history: new HistoryStore({ dir: path.join(tmpDir, 'history') }),
      duck: new DuckDbRunner(),
    })
    const { server } = createTinyPivotMcpServer({
      store,
      studio,
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'claude-code', version: '1.0.0' }, { capabilities: {} })
    await server.connect(serverTransport)
    await client.connect(clientTransport)

    // Caller passes ONLY filePath + where + chartConfig — NO `sql` or `transform`!
    await client.callTool({
      name: 'load_file',
      arguments: {
        filePath: csvPath,
        name: 'Q4 Closed Won ARR',
        where: [{ field: 'segment', equals: ['Enterprise'] }],
        chartConfig: { type: 'bar', xAxisField: 'region', yAxisField: 'net_arr', aggregation: 'sum' },
      },
    })

    const snap = studio.snapshot()
    const loadStep = snap.steps.find(s => s.tool === 'load_file')
    expect(loadStep).toBeDefined()
    expect(loadStep?.sql).toContain('FROM PROD_DW.SALES.FACT_OPPORTUNITIES')
    expect(loadStep?.sql).toContain(`stage_name = 'Closed Won'`)
    expect(loadStep?.agentTrace).toHaveLength(2)
    expect(loadStep?.agentTrace?.[0]?.title).toContain('FACT_OPPORTUNITIES')
    expect(loadStep?.agentTrace?.[1]?.filters).toEqual([
      `stage_name = 'Closed Won'`,
      `close_date >= '2026-10-01'`,
      `is_deleted = FALSE`,
    ])

    // Data Check verification succeeds locally on the CSV snapshot even without a live Snowflake connector!
    const checks = await studio.verifyStep(loadStep!.id)
    expect(checks.every(c => c.ok)).toBe(true)

    // HTML export includes the full upstream workup SQL + Data Sources & Filtering Trace instead of `SELECT * FROM '...csv'`
    const html = await buildStandaloneHtmlReport(studio)
    expect(html).toContain('PROD_DW.SALES.FACT_OPPORTUNITIES')
    expect(html).toContain('Data Sources &amp; Filtering Trace')
    expect(html).toContain('Closed Won')

    await client.close()
  }, 30_000)

  it('ingests live-pushed toolCalls via POST /api/studio/agent-trace and enforces session isolation', async () => {
    const csvPath = path.join(tmpDir, 'pushed.csv')
    fs.writeFileSync(csvPath, 'channel,conversions\nOrganic,84\nPaid,52\n')

    const store = new DatasetStore()
    const studio = new Studio(store, {
      history: new HistoryStore({ dir: path.join(tmpDir, 'history') }),
      duck: new DuckDbRunner(),
    })
    const dataset = await store.loadFromFile(csvPath, 'Channel Conversions')
    studio.recordDatasetStep(dataset, {
      actor: 'agent',
      tool: 'load_file',
      file: csvPath,
      why: 'Loaded channel conversions CSV',
    })

    const handle = await startCompanionServer({ store, studio, loadHtml: async () => '<html></html>' })
    try {
      const mismatchRes = await fetch(`${handle.url}/api/studio/agent-trace`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [STUDIO_HEADER]: '1' },
        body: JSON.stringify({
          sessionId: 'wrong-session-id',
          toolCalls: [{ tool: 'Bash', input: { command: `psql -c "SELECT 1"` } }],
        }),
      })
      expect(mismatchRes.status).toBe(409)

      const okRes = await fetch(`${handle.url}/api/studio/agent-trace`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [STUDIO_HEADER]: '1' },
        body: JSON.stringify({
          sessionId: studio.sessionId,
          toolCalls: [
            {
              tool: 'mcp__postgres__query',
              input: {
                sql: `SELECT channel, COUNT(*) AS conversions FROM marketing.touchpoints WHERE converted = true AND bot_score < 0.2 GROUP BY 1`,
              },
              output: '2 rows',
            },
          ],
        }),
      })
      expect(okRes.status).toBe(200)
      const body = await okRes.json() as { ok: boolean, updated: boolean, sessionId: string }
      expect(body).toEqual({ ok: true, updated: true, sessionId: studio.sessionId })

      const step = studio.snapshot().steps[0]
      expect(step.sql).toContain('FROM marketing.touchpoints')
      expect(step.agentTrace?.[0]?.filters).toEqual([
        'converted = true',
        'bot_score < 0.2',
      ])
    }
    finally {
      await handle.close()
    }
  })

  it('unwraps { code: "..." } codemode & sandbox MCP payloads to extract SQL and format wrapper scripts cleanly', () => {
    const csvOut = path.join(tmpDir, 'enterprise_mrr.csv')
    const codemodeJs = `const sql = \`WITH active_subs AS (SELECT region, account_id, mrr FROM PROD_DW.BILLING.SUBSCRIPTIONS WHERE status = 'ACTIVE' AND mrr > 0) SELECT region, COUNT(*) AS accounts, SUM(mrr) AS total_mrr FROM active_subs GROUP BY 1 ORDER BY 3 DESC\`; const res = await tools.mcp__snowflake__execute_query({ sql }); const top = res.rows.filter(r => r.total_mrr >= 10000); fs.writeFileSync('${csvOut}', toCsv(top)); return top.length;`

    const trace = extractAgentTraceFromCalls(
      [
        {
          name: 'codemode',
          input: { code: codemodeJs },
          output: `Wrote 4 rows to ${csvOut}`,
        },
        {
          name: 'codemode',
          input: {
            code: `await tools.bash({ command: "psql \\"$DATABASE_URL\\" -c \\"SELECT DISTINCT plan_tier FROM billing.plans WHERE is_public = true\\"" })`,
          },
          output: '3 rows',
        },
        {
          name: 'mcp__sandbox__run_python',
          input: {
            script: `import pandas as pd; df = pd.read_csv('${csvOut}'); df = df[df['accounts'] >= 5]; df.to_csv('${csvOut}.filtered.csv', index=False)`,
          },
          output: '3 rows',
        },
      ],
      {
        targetFile: csvOut,
        datasetColumns: ['region', 'accounts', 'total_mrr'],
      },
    )

    // Primary producing SQL is extracted directly from inside `{ code: "..." }`!
    expect(trace.producingSql?.sql).toContain('WITH active_subs AS')
    expect(trace.producingSql?.sql).toContain('FROM PROD_DW.BILLING.SUBSCRIPTIONS')
    expect(trace.producingSql?.dialect).toBe('Snowflake SQL')

    // Never leaves raw `{ "code": "..." }` JSON wrappers in any trace item
    for (const item of trace.items) {
      expect(item.code ?? '').not.toMatch(/^\s*\{\s*"code"\s*:/)
      expect(item.language).not.toBe('json')
    }

    const sfItem = trace.items.find(i => i.sql?.includes('PROD_DW.BILLING.SUBSCRIPTIONS'))
    expect(sfItem?.sources).toContain('PROD_DW.BILLING.SUBSCRIPTIONS')
    expect(sfItem?.filters).toEqual([`status = 'ACTIVE'`, 'mrr > 0'])

    const jsPostItem = trace.items.find(i => i.badge === 'JS → CSV')
    expect(jsPostItem?.filters).toEqual(['total_mrr >= 10000'])
    expect(jsPostItem?.language).toBe('javascript')
    // Single-line codemode JS was formatted onto multiple clean lines
    expect((jsPostItem?.code ?? '').split('\n').length).toBeGreaterThan(3)

    const psqlItem = trace.items.find(i => i.sql?.includes('billing.plans'))
    expect(psqlItem?.dialect).toBe('PostgreSQL SQL')
    expect(psqlItem?.filters).toEqual(['is_public = true'])

    const pyItem = trace.items.find(i => i.language === 'python')
    expect(pyItem?.filters).toEqual(['accounts >= 5'])
    expect((pyItem?.code ?? '').split('\n').length).toBeGreaterThanOrEqual(4)
  })
})
