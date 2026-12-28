// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildStandaloneHtmlReport } from '../../packages/mcp/src/export-html'
import { HistoryStore } from '../../packages/mcp/src/history'
import {
  buildDuckDbFileReadSql,
  buildStepLineage,
  collectDataAndFilterTrace,
  composeFullWorkupSql,
  extractSqlLineage,
  summarizeTraceOverview,
} from '../../packages/mcp/src/lineage'
import { DatasetStore } from '../../packages/mcp/src/store'
import { Studio } from '../../packages/mcp/src/studio'

describe('proof-of-work lineage & aggregation tracing', () => {
  it('extracts source tables, joins, WHERE filters, GROUP BY keys, and SQL aggregations while ignoring CTE names', () => {
    const sql = `
      WITH filtered AS (
        SELECT region, revenue, units
        FROM sales_q4
        JOIN regions_dim ON sales_q4.region = regions_dim.region
        WHERE revenue > 100 AND quarter = 'Q4'
      )
      SELECT region,
             ROUND(SUM(revenue), 2) AS total_rev,
             AVG(units) AS avg_units,
             COUNT(*) AS tx_count
      FROM filtered
      GROUP BY region
      ORDER BY total_rev DESC
    `
    const info = extractSqlLineage(sql)
    expect(info.sources).toEqual(['sales_q4', 'regions_dim'])
    expect(info.joins).toEqual(['regions_dim'])
    expect(info.whereClause).toContain('revenue > 100')
    expect(info.groupBy).toEqual(['region'])
    expect(info.aggregations).toEqual([
      'ROUND(SUM(revenue), 2) AS total_rev',
      'AVG(units) AS avg_units',
      'COUNT(*) AS tx_count',
    ])

    const singleArgRound = extractSqlLineage('SELECT region, ROUND(SUM(revenue)) AS revenue, SUM(units) AS units FROM sales_q4 GROUP BY region')
    expect(singleArgRound.aggregations).toEqual(['ROUND(SUM(revenue)) AS revenue', 'SUM(units) AS units'])
  })

  it('links aggregated steps back to upstream underlying rows and includes full lineage in offline HTML export', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-lineage-'))
    try {
      const history = new HistoryStore({ dir: tmpDir, enabled: true })
      const store = new DatasetStore()
      const rawRows = [
        { order_id: 1, region: 'West', revenue: 100 },
        { order_id: 2, region: 'West', revenue: 150 },
        { order_id: 3, region: 'East', revenue: 80 },
      ]
      const aggRows = [
        { region: 'West', total_rev: 250, orders: 2 },
        { region: 'East', total_rev: 80, orders: 1 },
      ]

      const rawDs = store.register({ id: 'raw_orders', name: 'Raw Orders', source: 'orders.csv', rows: rawRows, viewMode: 'grid' })
      const aggDs = store.register({
        id: 'region_totals',
        name: 'Revenue by Region',
        source: 'duckdb://query',
        rows: aggRows,
        viewMode: 'chart',
        chartConfig: {
          type: 'bar',
          xAxis: { field: 'region', role: 'dimension' },
          yAxis: { field: 'total_rev', role: 'measure', aggregation: 'sum' },
          options: { title: 'Revenue by Region', sortOrder: 'value-desc' },
        },
      })

      const studio = new Studio(store, { history, sessionId: 'lineage-proof' })
      studio.remember(rawDs, { kind: 'data', source: 'orders.csv' })
      const stepRaw = studio.recordDatasetStep(rawDs, { actor: 'agent', tool: 'load_file', ask: 'Revenue by region', file: '/tmp/orders.csv' })
      studio.remember(aggDs, { kind: 'query', source: 'SELECT region, SUM(revenue) AS total_rev, COUNT(*) AS orders FROM raw_orders GROUP BY region' })
      const stepAgg = studio.recordDatasetStep(aggDs, {
        actor: 'agent',
        tool: 'query',
        ask: 'Revenue by region',
        sql: 'SELECT region, SUM(revenue) AS total_rev, COUNT(*) AS orders FROM raw_orders GROUP BY region',
      })

      const lineage = buildStepLineage(stepAgg, studio.recentSteps())
      expect(lineage.upstreamSteps.map(s => s.id)).toEqual([stepRaw.id])
      expect(lineage.nodes.find(n => n.stage === 'source')?.summary).toContain('Raw Orders (3 rows)')
      expect(lineage.nodes.find(n => n.stage === 'sql')?.summary).toContain('GROUP BY region')
      expect(lineage.nodes.find(n => n.stage === 'dataframe')?.summary).toBe('3 → 2 rows')
      expect(lineage.nodes.find(n => n.stage === 'visual')?.summary).toBe('bar: sum(total_rev) by region')
      expect(lineage.nodes.find(n => n.stage === 'proof')?.summary).toMatch(/^#[0-9a-f]{8}$/)

      const html = await buildStandaloneHtmlReport(studio, { theme: 'paper' })
      expect(html).toContain('Raw Orders (3 rows)')
      expect(html).toContain('GROUP BY region')
      expect(html).toContain('3 → 2 rows')
      expect(html).toContain('Underlying Source Rows — Raw Orders')
      expect(html).toContain('order_id')
    }
    finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('builds a visual table -> CTE -> CTE -> Data Frame -> Chart DAG with columns for chained CTE queries', () => {
    const sql = `
      WITH f AS (
        SELECT to_char(period_start, 'YYYY-MM') m, gm_brand, trx
        FROM DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX.GTN_BRAND_MARKET_SHARE
        WHERE market_name = 'LAI' AND indication = 'ALL'
          AND gm_brand IN ('LANTUS', 'BASAGLAR', 'SEMGLEE', 'REZVOGLAR')
      ),
      agg AS (
        SELECT m,
          SUM(IFF(gm_brand IN ('SEMGLEE', 'REZVOGLAR'), trx, 0)) / NULLIF(SUM(trx), 0) AS biosim_only_share,
          SUM(IFF(gm_brand = 'BASAGLAR', trx, 0)) / NULLIF(SUM(trx), 0) AS basaglar_share
        FROM f
        GROUP BY 1
      )
      SELECT m, biosim_only_share, basaglar_share
      FROM agg
      ORDER BY 1;
    `
    const lineage = buildStepLineage(
      {
        id: 'step-biosim',
        at: '2026-11-30T14:00:00Z',
        actor: 'agent',
        tool: 'query_snowflake',
        datasetId: 'insulin_glargine_share',
        datasetName: 'Insulin Glargine Biosimilar Share',
        rows: 40,
        columns: ['m', 'biosim_only_share', 'basaglar_share'],
        sql,
        viewMode: 'chart',
        chartConfig: {
          type: 'line',
          xAxis: { field: 'm', role: 'dimension' },
          yAxis: { field: 'biosim_only_share', role: 'measure', aggregation: 'sum' },
          options: { title: 'Biosimilar Share Over Time' },
        },
      },
      [],
    )

    const { graph } = lineage
    expect(lineage.sqlInfo.sources).toEqual(['DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX.GTN_BRAND_MARKET_SHARE'])
    const srcNodes = graph.nodes.filter(n => n.kind === 'source')
    const cteNodes = graph.nodes.filter(n => n.kind === 'cte')
    const dfNode = graph.nodes.find(n => n.kind === 'dataframe')
    const visNode = graph.nodes.find(n => n.kind === 'visual')

    expect(srcNodes).toHaveLength(1)
    expect(srcNodes[0]).toMatchObject({
      layer: 0,
      badge: 'TABLE',
      title: 'GTN_BRAND_MARKET_SHARE',
      subtitle: 'DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX',
    })
    expect(srcNodes[0].columns.map(c => c.name)).toEqual(expect.arrayContaining(['period_start', 'gm_brand', 'trx', 'market_name', 'indication']))

    expect(cteNodes.map(c => ({ title: c.title, layer: c.layer }))).toEqual([
      { title: 'f', layer: 1 },
      { title: 'agg', layer: 2 },
    ])
    expect(cteNodes[0].columns.map(c => c.name)).toEqual(expect.arrayContaining(['m', 'gm_brand', 'trx']))
    expect(cteNodes[1].columns.map(c => c.name)).toEqual(expect.arrayContaining(['m', 'biosim_only_share', 'basaglar_share']))

    expect(dfNode).toMatchObject({ layer: 3, title: 'Insulin Glargine Biosimilar Share' })
    expect(visNode).toMatchObject({ layer: 4, badge: 'LINE CHART' })
    expect(visNode?.columns).toEqual([
      { name: 'm', role: 'X' },
      { name: 'biosim_only_share', role: 'SUM' },
    ])

    expect(graph.edges).toEqual([
      { from: srcNodes[0].id, to: cteNodes[0].id },
      { from: cteNodes[0].id, to: cteNodes[1].id },
      { from: cteNodes[1].id, to: dfNode!.id },
      { from: dfNode!.id, to: visNode!.id },
    ])
  })

  it('inherits workup SQL on configure_chart steps and recursively expands upstream warehouse tables with SQL attached to each lineage step', () => {
    const sfSql = `
      WITH filtered AS (
        SELECT period_start, gm_brand, trx
        FROM DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX.GTN_BRAND_MARKET_SHARE
        WHERE market_name = 'LAI'
      )
      SELECT period_start, gm_brand, SUM(trx) AS trx
      FROM filtered
      GROUP BY 1, 2
    `
    const duckSql = `
      SELECT period_start, SUM(trx) AS total_trx
      FROM lai_raw
      GROUP BY 1
      ORDER BY 1
    `
    const stepSf = {
      id: 'step-sf',
      at: '2026-11-30T14:00:00Z',
      actor: 'agent' as const,
      tool: 'query_snowflake',
      datasetId: 'lai_raw',
      datasetName: 'LAI Raw Pull',
      rows: 120,
      columns: ['period_start', 'gm_brand', 'trx'],
      sql: sfSql,
    }
    const stepDuck = {
      id: 'step-duck',
      at: '2026-11-30T14:01:00Z',
      actor: 'agent' as const,
      tool: 'query',
      datasetId: 'lai_monthly',
      datasetName: 'LAI Monthly Total',
      rows: 36,
      columns: ['period_start', 'total_trx'],
      sql: duckSql,
    }
    const stepChart = {
      id: 'step-chart',
      at: '2026-11-30T14:02:00Z',
      actor: 'agent' as const,
      tool: 'configure_chart',
      datasetId: 'lai_monthly',
      datasetName: 'LAI Monthly Total',
      rows: 36,
      columns: ['period_start', 'total_trx'],
      viewMode: 'chart' as const,
      chartConfig: {
        type: 'line' as const,
        xAxis: { field: 'period_start', role: 'dimension' as const },
        yAxis: { field: 'total_trx', role: 'measure' as const, aggregation: 'sum' as const },
      },
    }

    const lineage = buildStepLineage(stepChart, [stepSf, stepDuck, stepChart])
    const { graph } = lineage

    const rawTable = graph.nodes.find(n => n.fullName === 'DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX.GTN_BRAND_MARKET_SHARE')
    const upstreamSf = graph.nodes.find(n => n.stepId === 'step-sf')
    const dfNode = graph.nodes.find(n => n.kind === 'dataframe')
    const visNode = graph.nodes.find(n => n.kind === 'visual')

    expect(rawTable).toMatchObject({
      layer: 0,
      badge: 'TABLE',
      title: 'GTN_BRAND_MARKET_SHARE',
      subtitle: 'DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX',
    })
    expect(upstreamSf).toMatchObject({
      layer: 1,
      badge: 'SNOWFLAKE',
      dialect: 'Snowflake SQL',
      stepId: 'step-sf',
    })
    expect(upstreamSf?.sql).toContain('DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX.GTN_BRAND_MARKET_SHARE')
    expect(dfNode).toMatchObject({
      layer: 2,
      dialect: 'DuckDB SQL',
    })
    expect(dfNode?.sql).toContain('FROM lai_raw')
    expect(visNode).toMatchObject({ layer: 3, badge: 'LINE CHART' })

    const workup = composeFullWorkupSql(stepChart, [stepSf, stepDuck, stepChart])
    expect(workup.isComposed).toBe(true)
    expect(workup.isLocalFileOnly).toBe(false)
    expect(workup.isInlineDataOnly).toBe(false)
    expect(workup.dialectId).toBe('snowflake')
    expect(workup.dialectLabel).toBe('Snowflake SQL')
    expect(workup.fullSql).toContain('-- Snowflake SQL · LAI Raw Pull · source: DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX.GTN_BRAND_MARKET_SHARE')
    expect(workup.fullSql).toContain('WITH filtered AS (')
    expect(workup.fullSql).toContain('DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX.GTN_BRAND_MARKET_SHARE')
    expect(workup.fullSql).toContain('lai_raw AS (')
    expect(workup.fullSql).toContain('FROM lai_raw')
  })

  it('flags plain load_file and load_data steps without provenance SQL and detects Snowflake dialect when provenance SQL is attached', () => {
    const plainLoad = {
      id: 'step-file-only',
      at: '2026-11-30T14:00:00Z',
      actor: 'agent' as const,
      tool: 'load_file',
      datasetId: 'insulin_csv',
      datasetName: 'Insulin CSV',
      rows: 40,
      file: '/tmp/insulin_glargine_non_originator_share_monthly.csv',
      editableSql: `SELECT *\nFROM '/tmp/insulin_glargine_non_originator_share_monthly.csv'`,
    }
    const plainWorkup = composeFullWorkupSql(plainLoad, [plainLoad])
    expect(plainWorkup.isLocalFileOnly).toBe(true)
    expect(plainWorkup.isInlineDataOnly).toBe(false)
    expect(plainWorkup.localFileName).toBe('insulin_glargine_non_originator_share_monthly.csv')

    const inlineLoad = {
      id: 'step-inline-only',
      at: '2026-11-30T14:05:00Z',
      actor: 'agent' as const,
      tool: 'load_data',
      datasetId: 'nemluvio_top_3_payers_temp',
      datasetName: 'Nemluvio Top 3 Payers',
      rows: 27,
      editableSql: 'SELECT *\nFROM nemluvio_top_3_payers_temp',
    }
    const inlineWorkup = composeFullWorkupSql(inlineLoad, [inlineLoad])
    expect(inlineWorkup.isLocalFileOnly).toBe(false)
    expect(inlineWorkup.isInlineDataOnly).toBe(true)

    const withProvenance = {
      ...plainLoad,
      sql: `WITH f AS (SELECT to_char(period_start, 'YYYY-MM') m, gm_brand, trx FROM DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX.GTN_BRAND_MARKET_SHARE) SELECT m, sum(iff(gm_brand='SEMGLEE', trx, 0)) AS biosim FROM f GROUP BY 1`,
    }
    const provWorkup = composeFullWorkupSql(withProvenance, [withProvenance])
    expect(provWorkup.isLocalFileOnly).toBe(false)
    expect(provWorkup.isInlineDataOnly).toBe(false)
    expect(provWorkup.dialectId).toBe('snowflake')
    expect(provWorkup.dialectLabel).toBe('Snowflake SQL')
    expect(provWorkup.fullSql).toContain('DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX.GTN_BRAND_MARKET_SHARE')
  })

  it('shows DuckDB file-reader source and visual rollup progression instead of bare SELECT * for local files', () => {
    expect(buildDuckDbFileReadSql('/data/revenue.csv')).toBe(`SELECT *\nFROM read_csv_auto('/data/revenue.csv')`)
    expect(buildDuckDbFileReadSql('/data/events.parquet')).toBe(`SELECT *\nFROM read_parquet('/data/events.parquet')`)
    expect(buildDuckDbFileReadSql('/data/logs.jsonl')).toBe(`SELECT *\nFROM read_json_auto('/data/logs.jsonl')`)

    const fileStep = {
      id: 'step-csv',
      at: '2026-12-02T12:00:00Z',
      actor: 'agent' as const,
      tool: 'load_file',
      datasetId: 'sales_csv',
      datasetName: 'Sales CSV',
      rows: 250,
      columns: ['region', 'revenue'],
      file: '/Users/alice/reports/quarterly_sales_performance_export_2026.csv',
      editableSql: 'SELECT * FROM sales_csv',
    }

    const chartWorkup = composeFullWorkupSql(fileStep, [fileStep], {
      viewMode: 'chart',
      chartConfig: {
        type: 'bar',
        xAxis: { field: 'region' },
        yAxis: { field: 'revenue', aggregation: 'sum' },
      },
    })
    expect(chartWorkup.isComposed).toBe(true)
    expect(chartWorkup.isLocalFileOnly).toBe(true)
    expect(chartWorkup.fullSql).toContain(`read_csv_auto('/Users/alice/reports/quarterly_sales_performance_export_2026.csv')`)
    expect(chartWorkup.fullSql).toContain('SUM(revenue) AS revenue')
    expect(chartWorkup.fullSql).toContain('GROUP BY region')
    expect(chartWorkup.stages.map(s => s.badge)).toEqual(['FILE → DUCKDB', 'BAR CHART'])

    // Chaining a DuckDB SQL step on top of a file step preserves the upstream DuckDB read_csv_auto CTE
    const duckStep = {
      id: 'step-duck',
      at: '2026-12-02T12:01:00Z',
      actor: 'agent' as const,
      tool: 'query',
      datasetId: 'top_regions',
      datasetName: 'Top Regions',
      rows: 4,
      columns: ['region', 'total_rev'],
      sql: 'SELECT region, SUM(revenue) AS total_rev FROM sales_csv GROUP BY region ORDER BY total_rev DESC',
    }
    const chainedWorkup = composeFullWorkupSql(duckStep, [fileStep, duckStep], {
      viewMode: 'pivot',
      pivotConfig: {
        rowFields: ['region'],
        columnFields: [],
        valueFields: [{ field: 'total_rev', aggregation: 'sum' }],
      },
    })
    expect(chainedWorkup.isComposed).toBe(true)
    expect(chainedWorkup.fullSql).toContain(`WITH sales_csv AS (`)
    expect(chainedWorkup.fullSql).toContain(`read_csv_auto('/Users/alice/reports/quarterly_sales_performance_export_2026.csv')`)
    expect(chainedWorkup.fullSql).toContain('FROM sales_csv')
    expect(chainedWorkup.stages.map(s => s.badge)).toEqual(['FILE → DUCKDB', 'DUCKDB', 'PIVOT'])

    // Lineage graph attaches inspectable SQL to both FILE source and visual rollup nodes
    const lineage = buildStepLineage(fileStep, [fileStep], {
      viewMode: 'chart',
      chartConfig: {
        type: 'bar',
        xAxis: { field: 'region' },
        yAxis: { field: 'revenue', aggregation: 'sum' },
      },
    })
    const srcNode = lineage.graph.nodes.find(n => n.kind === 'source')
    const visNode = lineage.graph.nodes.find(n => n.kind === 'visual')
    expect(srcNode?.sql).toContain('read_csv_auto')
    expect(visNode?.sql).toContain('SUM(revenue)')
  })

  it('composes full CSV workups (upstream SQL + load_file where pre-filters + visual rollup) and preserves local DuckDB stepSql', () => {
    expect(buildDuckDbFileReadSql('/tmp/deals.csv', [{ field: 'segment', equals: ['Enterprise', 'Mid-Market'] }])).toBe(
      `SELECT *\nFROM read_csv_auto('/tmp/deals.csv')\nWHERE CAST(segment AS VARCHAR) IN ('Enterprise', 'Mid-Market')`,
    )

    const profileStep = {
      id: 'step-prof',
      at: '2026-12-09T09:00:00Z',
      actor: 'agent' as const,
      tool: 'profile',
      file: '/tmp/deals.csv',
      rows: 850,
      why: 'Profiled raw deals export',
    }
    const loadCsvStep = {
      id: 'step-load-csv',
      at: '2026-12-09T09:00:05Z',
      actor: 'agent' as const,
      tool: 'load_file',
      datasetId: 'deals_q4',
      datasetName: 'Q4 Deals',
      rows: 320,
      columns: ['region', 'segment', 'net_arr'],
      file: '/tmp/deals.csv',
      where: [{ field: 'segment', equals: ['Enterprise'] }],
      sql: `SELECT region, segment, amount AS net_arr FROM analytics.orders WHERE status = 'completed' AND order_date >= '2026-10-01'`,
      agentTrace: [
        {
          id: 'tr-1',
          category: 'inspect' as const,
          badge: 'POSTGRES',
          tool: 'Bash',
          title: 'Checked distinct order statuses',
          sources: ['analytics.orders'],
          sql: 'SELECT DISTINCT status FROM analytics.orders',
          dialect: 'PostgreSQL SQL',
          outcome: '4 rows',
        },
        {
          id: 'tr-2',
          category: 'export' as const,
          badge: 'POSTGRES',
          tool: 'Bash',
          title: 'Exported Q4 completed orders to deals.csv',
          sources: ['analytics.orders'],
          filters: [`status = 'completed'`, `order_date >= '2026-10-01'`],
          outputFile: '/tmp/deals.csv',
          sql: `SELECT region, segment, amount AS net_arr FROM analytics.orders WHERE status = 'completed' AND order_date >= '2026-10-01'`,
          dialect: 'PostgreSQL SQL',
          outcome: '850 rows',
        },
      ],
    }

    const workup = composeFullWorkupSql(loadCsvStep, [profileStep, loadCsvStep], {
      viewMode: 'chart',
      chartConfig: {
        type: 'bar',
        xAxis: { field: 'region' },
        yAxis: { field: 'net_arr', aggregation: 'sum' },
      },
    })

    expect(workup.isComposed).toBe(true)
    expect(workup.isLocalFileOnly).toBe(false)
    expect(workup.localFileName).toBe('deals.csv')
    // Full SQL shows exploratory trace header + upstream export CTE + local WHERE pre-filter + chart rollup
    expect(workup.fullSql).toContain('Checked distinct order statuses')
    expect(workup.fullSql).toContain('FROM analytics.orders')
    expect(workup.fullSql).toContain(`CAST(segment AS VARCHAR) IN ('Enterprise')`)
    expect(workup.fullSql).toContain('SUM(net_arr) AS net_arr')
    // Local stepSql remains runnable directly against the CSV in DuckDB
    expect(workup.stepSql).toBe(
      `SELECT *\nFROM read_csv_auto('/tmp/deals.csv')\nWHERE CAST(segment AS VARCHAR) IN ('Enterprise')`,
    )

    const traceItems = collectDataAndFilterTrace(loadCsvStep, [profileStep, loadCsvStep], {
      viewMode: 'chart',
      chartConfig: {
        type: 'bar',
        xAxis: { field: 'region' },
        yAxis: { field: 'net_arr', aggregation: 'sum' },
      },
      filterFields: ['region'],
    })
    expect(traceItems.map(i => i.badge)).toEqual([
      'PROFILE',
      'POSTGRES',
      'POSTGRES',
      'FILE → DUCKDB',
      'BAR CHART',
    ])
    const overview = summarizeTraceOverview(traceItems)
    expect(overview.sources.map(s => s.label)).toEqual(expect.arrayContaining(['deals.csv', 'analytics.orders']))
    expect(overview.filters).toEqual(expect.arrayContaining([
      `status = 'completed'`,
      `order_date >= '2026-10-01'`,
      `segment = 'Enterprise'`,
      'Interactive filter: region',
    ]))
  })

  it('expands non-SQL Python/shell CSV development steps in the LineageGraph DAG with inspectable code', () => {
    const pyCsvStep = {
      id: 'step-py-csv',
      at: '2026-12-09T09:10:00Z',
      actor: 'agent' as const,
      tool: 'load_file',
      datasetId: 'clean_cohorts',
      datasetName: 'Clean Cohorts',
      rows: 48,
      columns: ['cohort', 'retention'],
      file: '/tmp/clean_cohorts.csv',
      agentTrace: [
        {
          id: 'py-1',
          category: 'export' as const,
          badge: 'PYTHON → CSV',
          tool: 'Bash',
          title: 'Filtered test cohorts & exported clean_cohorts.csv',
          sources: ['/data/raw_events.parquet'],
          filters: [`df['users'] >= 20`, `~df['is_internal']`],
          outputFile: '/tmp/clean_cohorts.csv',
          code: `df = pd.read_parquet('/data/raw_events.parquet')\ndf = df[(df['users'] >= 20) & (~df['is_internal'])]\ndf.to_csv('/tmp/clean_cohorts.csv', index=False)`,
          language: 'python',
        },
      ],
    }

    const lineage = buildStepLineage(pyCsvStep, [pyCsvStep], {
      viewMode: 'chart',
      chartConfig: {
        type: 'line',
        xAxis: { field: 'cohort' },
        yAxis: { field: 'retention', aggregation: 'avg' },
      },
    })
    const badges = lineage.graph.nodes.map(n => n.badge)
    expect(badges).toEqual(['RAW SOURCE', 'PYTHON → CSV', 'FILE', 'DATA FRAME', 'LINE CHART'])
    const pyNode = lineage.graph.nodes.find(n => n.badge === 'PYTHON → CSV')
    expect(pyNode?.code).toContain('pd.read_parquet')
    expect(pyNode?.language).toBe('python')
  })

  it('retroactively unwraps legacy { "code": "..." } trace steps and promotes recovered SQL into the SQL Pane workup', () => {
    const legacyWrappedCode = JSON.stringify({
      code: `const res = await tools.mcp__snowflake__run_query({ sql: "WITH clean_orders AS (SELECT region, SUM(net_arr) AS net_arr FROM PROD.SALES.ORDERS WHERE fiscal_year = 2026 AND is_test = FALSE GROUP BY 1) SELECT region, net_arr FROM clean_orders ORDER BY net_arr DESC" }); fs.writeFileSync('/tmp/sales_2026.csv', res.csv);`,
    }, null, 2)

    const legacySavedStep = {
      id: 'step-legacy-csv',
      at: '2026-12-09T10:00:00Z',
      actor: 'agent' as const,
      tool: 'load_file',
      datasetId: 'sales_2026',
      datasetName: '2026 Sales',
      rows: 12,
      columns: ['region', 'net_arr'],
      file: '/tmp/sales_2026.csv',
      editableSql: `SELECT * FROM read_csv_auto('/tmp/sales_2026.csv')`,
      formattedSql: `SELECT *\nFROM read_csv_auto('/tmp/sales_2026.csv')`,
      agentTrace: [
        {
          id: 'trace-mcp-0',
          category: 'export' as const,
          badge: 'MCP → CSV',
          tool: 'codemode',
          title: 'Exported dataset via codemode → sales_2026.csv',
          outputFile: '/tmp/sales_2026.csv',
          code: legacyWrappedCode,
          language: 'json',
        },
      ],
    }

    const workup = composeFullWorkupSql(legacySavedStep, [legacySavedStep], {
      viewMode: 'chart',
      chartConfig: {
        type: 'bar',
        xAxis: { field: 'region' },
        yAxis: { field: 'net_arr', aggregation: 'sum' },
      },
    })

    // SQL Pane now shows the real upstream CTE workup instead of bare read_csv_auto!
    expect(workup.isLocalFileOnly).toBe(false)
    expect(workup.fullSql).toContain('WITH clean_orders AS')
    expect(workup.fullSql).toContain('FROM PROD.SALES.ORDERS')
    expect(workup.stepSql).toContain(`read_csv_auto('/tmp/sales_2026.csv')`)
    expect(workup.stages.some(s => s.badge === 'CTE' && s.label === 'clean_orders')).toBe(true)

    const traceItems = collectDataAndFilterTrace(legacySavedStep, [legacySavedStep])
    const sqlItem = traceItems.find(i => i.sql?.includes('PROD.SALES.ORDERS'))
    expect(sqlItem).toBeDefined()
    expect(sqlItem?.sources).toContain('PROD.SALES.ORDERS')
    expect(sqlItem?.filters).toEqual(['fiscal_year = 2026', 'is_test = FALSE'])
    // Attached wrapper code is formatted JS, never `{ "code": "..." }`
    expect(sqlItem?.code).not.toMatch(/^\s*\{\s*"code"\s*:/)
    expect(sqlItem?.language).toBe('javascript')
    expect((sqlItem?.code ?? '').split('\n').length).toBeGreaterThan(2)

    // Repeated normalization (e.g. server snapshot -> browser render) is strictly idempotent
    const secondPass = composeFullWorkupSql(
      { ...legacySavedStep, agentTrace: traceItems, sql: workup.fullSql },
      [{ ...legacySavedStep, agentTrace: traceItems, sql: workup.fullSql }],
    )
    expect(secondPass.stages.filter(s => s.badge.includes('SNOWFLAKE')).length).toBe(1)
  })
})

describe('dialect of a query over a local file', () => {
  const badges = (sql: string) => collectDataAndFilterTrace({ id: 's1', tool: 'query', sql } as never, []).map(item => item.badge)

  it('does not take a cast for Postgres when DuckDB is reading the file', () => {
    expect(badges(`SELECT order_date::DATE AS day, sum(revenue) FROM '/data/orders.csv' GROUP BY 1`).join()).not.toContain('POSTGRES')
    expect(badges(`SELECT order_date::DATE AS day, sum(revenue) FROM analytics.orders GROUP BY 1`).join()).toContain('POSTGRES')
  })
})
