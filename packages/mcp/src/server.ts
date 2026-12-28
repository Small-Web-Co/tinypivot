import type {
  AggregationFunction,
  ChartAggregation,
  ChartConfig,
  ChartMark,
  ChartThemePreset,
  CustomD3Spec,
  InfographicBlock,
  InfographicCheck,
  PivotConfig,
} from '@smallwebco/tinypivot-core'
import type { AnalyzeMethod } from './analyze.js'
import type { TerminalFormatOptions } from './card.js'
import type { AgentExtension } from './init.js'
import type { StoredDataset } from './store.js'
import type { AgentHint, AgentTraceItem, TransformStep } from './studio-protocol.js'
import type { TelemetryErrorCode } from './telemetry.js'
import type { WarehouseConnector } from './warehouse.js'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { completable } from '@modelcontextprotocol/sdk/server/completable.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CHART_THEME_IDS, CHART_TYPES, checkInfographic, INFOGRAPHIC_GUIDE, isInfographicConfig, patchBlocks, resolveChartType, withoutFacts } from '@smallwebco/tinypivot-core'
import { z } from 'zod'
import { extractSqlFilterPredicates, harvestLocalAgentTrace } from './agent-trace.js'
import { runAnalysis } from './analyze.js'
import { auditQueryResult, formatAuditWarnings, formatProGuardPreviewFooter, formatProGuardTeaser, formatSqlRepairHint, peekDeepAuditSummary } from './audit.js'
import { bigQueryConfigFromEnv, bigQueryConnector } from './bigquery.js'
import { checkClaims } from './claims.js'
import { CHANNEL_NOTIFICATION, claudeChannelEnabled } from './claude-channel.js'
import { clickHouseConfigFromEnv, clickHouseConnector } from './clickhouse.js'
import { readSavedConnections, writeSavedConnection } from './config-files.js'
import { databricksConfigFromEnv, databricksConnector } from './databricks.js'
import { QueryRejected, withinBudget } from './duckdb.js'
import { parseScannedBytes } from './gain.js'
import { formatHistoryList, formatSessionList } from './history.js'
import { refreshAgentExtension } from './init.js'
import { effectiveLicenseKey } from './license-refresh.js'
import { classifyMcpLicenseKey, isMcpLicenseKey, isValidDemoToken } from './license.js'
import { ROW_PAGE_SIZE } from './limits.js'
import { extractSqlLineage } from './lineage.js'
import { mysqlConfigFromEnv, mysqlConnector } from './mysql.js'
import { postgresConfigFromEnv, postgresConnector } from './postgres.js'
import { inferModelFromClient, MODEL_CATALOG, tokensToUsd } from './pricing.js'
import { formatProfile, formatProLoadTraps, profileDirectory } from './profile.js'
import { formatReportList, formatReportRun, FREE_REPORT_LIMIT, ReportLimitError } from './reports.js'
import { snowflakeConfigFromEnv, snowflakeConnector } from './snowflake.js'
import { sqlfluffDialectForSql } from './sql-format.js'
import { chartConfigFromPivot, consumeFreeDeepAuditPreview, DatasetStore, datasetView, DEFAULT_SESSION_KEY, formatSavingsReport, FREE_TIER_ROW_LIMIT } from './store.js'
import { agentLabel, Studio } from './studio.js'
import { chartFactsNote, describeChartForText, formatDatasetSummary, formatPivotSummary } from './summary.js'
import { bucketRowCount, classifyErrorCode, recordTelemetry } from './telemetry.js'
import { detectNonAdditiveSumWarning, formatChartFacts, formatTerminalChart } from './terminal-chart.js'
import { hasFeature } from './tiers.js'
import { runWarehouseAnalysis } from './warehouse-analyze.js'
import { auditWarehouseQuery } from './warehouse-audit.js'
import { detectWarehouses } from './warehouse-detect.js'
import { formatWarehouseSqlRepairHint } from './warehouse-hints.js'
import { createWarehouseSessionCache, listCachedSchemas, loadWarehouseSchemas, profileWarehouse } from './warehouse-profile.js'
import { mapWarehouseWork, truncationNote } from './warehouse.js'

export const APP_RESOURCE_URI = 'ui://tinypivot/app.html'
export const APP_MIME_TYPE = 'text/html;profile=mcp-app'

/** Rows the model may pass to load_data. Each one is billed as output, at about 5x input. */
const LOAD_DATA_ROW_GUIDE = 50

/**
 * What the model is told once per session. Hosts send it with every request, so every word
 * here costs every user on every turn: keep it to what changes the model's behaviour.
 */
export function buildInstructions({
  reprintCards = true,
  claudeChannel = false,
  isPro = false,
  warehouses = [],
}: {
  reprintCards?: boolean
  claudeChannel?: boolean
  isPro?: boolean
  warehouses?: Pick<WarehouseConnector, 'id' | 'label' | 'toolName'>[]
} = {}): string {
  const cards = reprintCards
    ? 'Charts: takeaway, key numbers + Studio link. Show pivot tables and any ```text card verbatim (not in pi inline views).'
    : 'Do not reprint the ```text card: the user sees it in TinyPivot. Reply with takeaways and the Studio link.'
  const warehouseLine = warehouses.length > 0 && hasFeature(isPro, 'direct_warehouses')
    ? `ACTIVE LIVE WAREHOUSE(S): ${warehouses.map(w => `${w.label} (\`${w.toolName}\`)`).join(', ')}. ALWAYS default to 1 self-contained read-only CTE (\`WITH ... SELECT ...\`) directly against the live warehouse with full \`database.schema.table\` names (no LIMIT) — never export to local CSV/load_file or DuckDB when querying warehouse data. Call \`profile(warehouse="${warehouses[0].id}", tables=[...] or query="...")\` ONCE first, then answer in 1 call via \`${warehouses[0].toolName}\` (or \`queries[]\` up to 6) or \`analyze(method, warehouse="${warehouses[0].id}", table="...")\`. Fix any [AUDIT] warnings.`
    : ''
  return [
    'Use TinyPivot for any ranking, breakdown, comparison, trend, map, chart, or pivot instead of Markdown tables/SVG/matplotlib; pass chartConfig/pivotConfig in 1 call.',
    `1 CTE via query/query_* with db.schema.table (no LIMIT); load_file/load_data(<=${LOAD_DATA_ROW_GUIDE} rows) take sql+transform.`,
    'D3: choropleth, geoSpike, geoBubble, bullet, waterfall, candlestick, lollipop, marimekko, sankey, streamgraph, boxplot, bump, calendar, network, radialBar, radialArea, treemap, sunburst, slope; facetField facets.',
    'Why / did-it-work: configure_chart marks [{label, at | at+to | y}], highlight.',
    'Infographic: customSpec {story:"why"} (x period, series), {story:"leak"} (x step) or {help:true}.',
    'Totals exact. Pre-compute numerator / denominator shares (1 row/pt); never sum % or use percentOfTotal within-period.',
    'keepExisting: true to compare; clear_datasets resets. Pass why + ask.',
    ...(warehouseLine ? [warehouseLine] : []),
    ...(hasFeature(isPro, 'audit_deep') && warehouses.length === 0
      ? ['Skip Read/load_file when analyzing files: pass multiple read-only SELECTs in query.queries[] (exact tables returned) over file paths directly, or call analyze(method, filePath) in 1 call for A/B tests, confounding/regression, cohorts, seasonality/anomalies, or mix-vs-rate. Fix any [AUDIT] or [PRO DATA GUARD] warnings before answering.']
      : []),
    ...(claudeChannel ? ['Messages from TinyPivot Studio arrive as <channel source="tinypivot"> events: ALWAYS call studio_reply with your answer, even for pure Q&A without chart/data changes.'] : []),
    cards,
  ].join(' ')
}

export const TINYPIVOT_MCP_INSTRUCTIONS = buildInstructions()

// Keep inline structuredContent well under the 1 MiB trajectory cap;
// larger datasets are fetched directly by the iframe via the app-only tool.
const INLINE_PREVIEW_ROW_LIMIT = 200

const AGGREGATION_VALUES = [
  'sum',
  'count',
  'avg',
  'min',
  'max',
  'countDistinct',
  'median',
  'stdDev',
  'percentOfTotal',
] as const

/** Any chart type id or alias (see `resolveChartType`), bar when left out; unknown names fail with the list of types. */
const chartTypeSchema = z.string().optional().superRefine((value, ctx) => {
  if (value !== undefined && !resolveChartType(value))
    ctx.addIssue({ code: 'custom', message: `Unknown chart type "${value}". Use one of: ${CHART_TYPES.map(t => t.type).join(', ')}.` })
})

const GEOGRAPHY_VALUES = ['auto', 'world', 'us-states'] as const

const CHART_AGG_VALUES = ['sum', 'avg', 'count', 'min', 'max'] as const

const VIEW_MODE_VALUES = ['grid', 'pivot', 'chart'] as const
type ViewMode = typeof VIEW_MODE_VALUES[number]
const VALID_THEME_SET = new Set<string>(CHART_THEME_IDS)
/** Validated via superRefine so adding extended themes costs zero extra tokens in MCP tool schemas. */
const visualThemeSchema = z.string().superRefine((value, ctx) => {
  if (!VALID_THEME_SET.has(value))
    ctx.addIssue({ code: 'custom', message: `Unknown visual theme "${value}". Use one of: ${CHART_THEME_IDS.join(', ')}.` })
})
const optionalVisualThemeSchema = visualThemeSchema.optional()

/**
 * An optional prompt argument with suggestions. The MCP SDK enables completions when the schema
 * inside `.optional()` is completable, but answers them from the outer schema, so both carry it.
 */
function optionalCompletable(complete: (value: string | undefined) => string[]) {
  return completable(completable(z.string(), complete).optional(), complete)
}

/** A list that is empty when left out. A `.default([])` would print itself in every tool schema that holds one. */
function optionalList<T extends z.ZodType>(item: T) {
  return z.array(item).optional().transform(value => value ?? [])
}
const fieldListSchema = optionalList(z.string())

const pivotValueSchema = z.object({
  field: z.string(),
  aggregation: z.enum(AGGREGATION_VALUES).default('sum'),
})

const rowFilterSchema = z.object({
  field: z.string(),
  equals: z.array(z.union([z.string(), z.number(), z.boolean()])).min(1),
})

const pivotConfigSchema = z.object({
  rowFields: fieldListSchema,
  columnFields: fieldListSchema,
  valueFields: optionalList(pivotValueSchema),
  showRowTotals: z.boolean().default(true),
  showColumnTotals: z.boolean().default(true),
})

/**
 * Chart fields on the load tools' `chartConfig`. Kept terse: every word goes out on every request,
 * so how the types use them is explained once, in the instructions.
 */
const chartFieldShape = {
  type: chartTypeSchema,
  xAxisField: z.string(),
  yAxisField: z.string(),
  aggregation: z.enum(CHART_AGG_VALUES).default('sum'),
  seriesField: z.string().optional(),
  targetField: z.string().optional(),
  title: z.string().optional(),
}

const markSchema = z.object({
  label: z.string(),
  at: z.coerce.string().optional(),
  to: z.coerce.string().optional(),
  y: z.number().optional(),
}).strict()

/** Checked by superRefine, like the themes, so the shape is spelled out once (in the instructions) rather than in the tool schema. */
const marksSchema = z.array(z.any()).optional().superRefine((value, ctx) => {
  const bad = value?.findIndex(mark => !markSchema.safeParse(mark).success) ?? -1
  if (bad >= 0) {
    ctx.addIssue({
      code: 'custom',
      message: `marks[${bad}] is not a mark. Use { label, at } for an event, { label, at, to } for a range, or { label, y } with a number for a target.`,
    })
  }
})

/**
 * Finishing touches only `configure_chart` takes: map geography, bubble size, zero-baseline toggle,
 * declarative layered D3 `customSpec`, callouts, marks (events, ranges, targets), deck layout, and
 * dashboard filters.
 */
const chartStyleShape = {
  sizeField: z.string().optional(),
  facetField: z.string().optional(),
  movingAverages: z.array(z.number()).optional(),
  valueTransform: z.enum(['indexed100', 'pctChange', 'drawdown']).optional(),
  geography: z.enum(GEOGRAPHY_VALUES).optional(),
  startAtZero: z.boolean().optional(),
  stackMode: z.enum(['normalize', 'zero', 'wiggle']).optional(),
  customSpec: z.looseObject({}).optional(),
  annotations: z.boolean().optional(),
  variant: z.enum(['editorial', 'deck']).optional(),
  footnote: z.string().optional(),
  highlight: z.array(z.string()).optional(),
  marks: marksSchema,
  filters: z.array(z.string()).optional(),
}

const loadChartSchema = z.object(chartFieldShape)

/** Every chart field, for converting either tool's input. */
type ChartInput = z.infer<typeof loadChartSchema> & {
  sizeField?: string
  facetField?: string
  movingAverages?: number[]
  valueTransform?: 'none' | 'indexed100' | 'pctChange' | 'drawdown'
  geography?: typeof GEOGRAPHY_VALUES[number]
  startAtZero?: boolean
  stackMode?: 'normalize' | 'zero' | 'wiggle'
  customSpec?: Record<string, unknown>
  annotations?: boolean
  variant?: 'editorial' | 'deck'
  footnote?: string
  highlight?: string[]
  marks?: ChartMark[]
}

export interface CreateTinyPivotMcpServerOptions {
  store?: DatasetStore
  appHtmlPath?: string
  /** Databases and warehouses to query directly. Defaults to those configured in the environment. */
  warehouses?: WarehouseConnector[]
  licenseKey?: string
  demoToken?: string
  companionUrl?: string
  /**
   * Start the localhost Studio if it is not running and return its URL. `open: false` leaves
   * opening it to the caller: where the host draws TinyPivot's view, the view asks the host.
   */
  ensureCompanion?: (options?: { open?: boolean }) => Promise<string | undefined>
  onStateChanged?: () => void
  /**
   * Whether the model should reprint each chart card in a terminal. On by default, because
   * otherwise most terminals hide the card. Off saves ~400 output tokens per question.
   * Defaults to TINYPIVOT_REPRINT_CARDS, which turns it off with "0".
   */
  reprintCards?: boolean
  /**
   * Whether chart results carry a chart drawn in text. Off by default: the reply has the numbers and
   * a Studio link instead, for a fraction of the tokens. pi's extension and the Paseo plugin draw
   * their own view from the card, so it stays on there. Defaults to TINYPIVOT_TERMINAL_CHARTS,
   * "1" for on everywhere and "0" for off everywhere.
   */
  terminalCharts?: boolean
  /** The shared trace, history and SQL engine; the CLI passes the same one to the Studio page. */
  studio?: Studio
  /** Offer Claude Code channels; defaults to whether Claude Code was started with this server's channel flag. */
  claudeChannel?: boolean
}

export interface McpToolRequestExtra {
  sessionId?: string
  _meta?: Record<string, unknown>
}

export function extractSessionKey(extra?: McpToolRequestExtra | null): string | undefined {
  if (!extra || typeof extra !== 'object')
    return undefined
  const candidates = [
    extra.sessionId,
    extra._meta?.conversationId,
    extra._meta?.chatId,
    extra._meta?.threadId,
    extra._meta?.sessionId,
  ]
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim().length > 0)
      return value.trim()
  }
  return undefined
}

export function clientSupportsMcpAppsUi(
  capabilities?: {
    extensions?: Record<string, unknown>
    experimental?: Record<string, unknown>
    ui?: unknown
  } | null,
): boolean {
  if (!capabilities)
    return false
  return Boolean(
    capabilities.extensions?.['io.modelcontextprotocol/ui']
    || capabilities.extensions?.['com.google.antigravity/ui']
    || capabilities.experimental?.['io.modelcontextprotocol/ui']
    || capabilities.experimental?.['com.google.antigravity/ui']
    || (capabilities.ui && typeof capabilities.ui === 'object'),
  )
}

/** A load that asks for a pivot and no chart opens in pivot view; everything else opens on its chart. */
function initialViewMode(requested: ViewMode | undefined, hasPivot: boolean, hasChart: boolean): ViewMode {
  return requested ?? (hasPivot && !hasChart ? 'pivot' : 'chart')
}

/** Matches an agent-supplied column name against actual dataset columns (case-insensitive for Snowflake/SQL UPPERCASE). */
function resolveColumnName(field: string, columns?: string[]): string {
  if (!columns || columns.length === 0)
    return field
  if (columns.includes(field))
    return field
  const lower = field.toLowerCase()
  return columns.find(c => c.toLowerCase() === lower) ?? field
}

/** Pivot settings from a tool call, with aggregation names typed for the core library. */
function normalizePivot(pivotConfig: z.infer<typeof pivotConfigSchema>, columns?: string[]): Partial<PivotConfig> {
  return {
    ...pivotConfig,
    rowFields: pivotConfig.rowFields.map(f => resolveColumnName(f, columns)),
    columnFields: pivotConfig.columnFields.map(f => resolveColumnName(f, columns)),
    valueFields: pivotConfig.valueFields.map(v => ({
      field: resolveColumnName(v.field, columns),
      aggregation: v.aggregation as AggregationFunction,
    })),
  }
}

/** What the Studio tells a pi or OpenCode user, by the state of TinyPivot's extension for it. */
function extensionHint(agent: AgentExtension, status: Awaited<ReturnType<typeof refreshAgentExtension>>): AgentHint | undefined {
  const name = agentLabel(agent)
  if (status === 'updated')
    return { text: `TinyPivot's ${name} extension was just updated. Restart ${name} to send messages live.` }
  if (status === 'absent')
    return { text: `Install TinyPivot's ${name} extension, then restart ${name}, to send messages live:`, command: `npx @smallwebco/tinypivot-mcp@latest init --targets=${agent}` }
  return undefined
}

/**
 * Claude Code only takes live messages through a channel, which it loads at start. `--continue`
 * brings the user back into the same conversation, so the restart costs nothing.
 */
const CLAUDE_CHANNEL_HINT: AgentHint = {
  text: 'To send messages live, restart Claude Code into this same conversation with TinyPivot\'s channel:',
  command: 'claude --continue --dangerously-load-development-channels server:tinypivot',
}

/** Converts an agent-supplied post-SQL transform string (Python/TS code or notes) into a structured step. */
function parseTransformStep(raw?: string): TransformStep[] | undefined {
  const text = raw?.trim()
  if (!text)
    return undefined
  const isPython = /(?:^|\n)\s*(?:import |from \w+ import |def |pd\.|np\.|prophet|timesfm|sklearn|statsmodels)/i.test(text)
  const isTs = /(?:^|\n)\s*(?:const |let |function |export |import .* from |=>)/.test(text)
  const language = isPython ? 'python' : isTs ? 'typescript' : 'transform'
  const firstLine = text.split('\n')[0].replace(/^(?:#|\/\/|\/\*)\s*/, '').trim()
  const looksLikeCode = isPython || isTs || text.includes('\n')
  const label = language === 'python'
    ? 'Python transform'
    : language === 'typescript'
      ? 'TypeScript transform'
      : 'Post-SQL transform'
  return [{
    label: firstLine && firstLine.length <= 64 && !/[;=(){}]/.test(firstLine) ? firstLine : label,
    language,
    summary: looksLikeCode ? (firstLine.slice(0, 96) || undefined) : text.slice(0, 120),
    ...(looksLikeCode ? { code: text.slice(0, 12_000) } : {}),
  }]
}

/** Explained once in the server instructions, so the schema stays bare. */
const whyParam = z.string().max(240).optional()
/** The user's request in their words, so the Studio can show each answer from the question down (the Studio keeps 500 characters). */
const askParam = z.string().optional()

function batchQueryToTraceItem(stmt: string, idx: number, rowCount: number, tool: string, badge: string, dialect: string): AgentTraceItem {
  const lineage = extractSqlLineage(stmt)
  const filters = extractSqlFilterPredicates(stmt)
  const srcText = lineage.sources.slice(0, 2).map(s => s.replace(/^.*[/\\]/, '')).join(' × ')
  return {
    id: `batch-sql-${idx + 1}`,
    category: filters.length > 0 && !lineage.groupBy.length ? 'filter' : 'query',
    badge,
    tool,
    title: srcText ? `Exploratory query #${idx + 1} on ${srcText}` : `Exploratory query #${idx + 1}`,
    ...(lineage.sources.length > 0 ? { sources: lineage.sources } : {}),
    ...(filters.length > 0 ? { filters } : {}),
    sql: stmt,
    dialect,
    outcome: `${rowCount.toLocaleString('en-US')} row${rowCount === 1 ? '' : 's'}`,
  }
}

/** How long a query waits for DuckDB on first use before asking the model to try again. */
const DUCKDB_WAIT_MS = 45_000

/** `source` names the dataset in the footnote under D3 charts, so a pasted chart says where it came from. */
/** What configure_chart says about the dashboard filters it was asked for. */
function filterNote(asked: string[] | undefined, shown: string[] | undefined): string[] {
  if (!asked)
    return []
  const missing = asked.filter(field => !shown?.includes(field))
  return [
    shown?.length ? `Filters above every view: ${shown.join(', ')}.` : 'Filters removed.',
    ...(missing.length ? [`Not columns, so left out: ${missing.join(', ')}.`] : []),
  ]
}

function toCoreChartConfig(input: ChartInput, source?: string, columns?: string[]): Partial<ChartConfig> {
  // The schema already rejected unknown names, so this always resolves.
  const spec = input.customSpec as CustomD3Spec | undefined
  const hasCustomSpec = Boolean(spec && (Array.isArray(spec.layers) || Array.isArray(spec.blocks) || spec.story || spec.code || spec.html))
  // A page or layers only make sense on the custom type, so nobody has to say so.
  const type = hasCustomSpec ? 'custom' : resolveChartType(input.type ?? 'bar') ?? 'bar'
  const aggregation = input.aggregation as ChartAggregation
  const col = (name: string) => resolveColumnName(name, columns)
  return {
    type,
    xAxis: { field: col(input.xAxisField), role: type === 'scatter' || type === 'bubble' ? 'measure' : 'dimension' },
    yAxis: { field: col(input.yAxisField), role: 'measure', aggregation },
    seriesField: input.seriesField ? { field: col(input.seriesField), role: 'dimension' } : undefined,
    sizeField: input.sizeField ? { field: col(input.sizeField), role: 'measure', aggregation } : undefined,
    targetField: input.targetField ? { field: col(input.targetField), role: 'measure', aggregation } : undefined,
    facetField: input.facetField ? { field: col(input.facetField), role: 'dimension' } : undefined,
    options: {
      title: input.title ?? '',
      showLegend: true,
      showDataLabels: false,
      showGrid: true,
      stacked: type === 'stackedBar',
      ...(input.movingAverages ? { movingAverages: input.movingAverages } : {}),
      ...(input.valueTransform ? { valueTransform: input.valueTransform } : {}),
      ...(input.geography ? { geography: input.geography } : {}),
      ...(input.startAtZero === undefined ? {} : { startAtZero: input.startAtZero }),
      ...(input.stackMode ? { stackMode: input.stackMode } : {}),
      ...(hasCustomSpec ? { customSpec: spec } : {}),
      ...(input.annotations === undefined ? {} : { annotations: input.annotations }),
      ...(source ? { source } : {}),
      ...(input.variant ? { variant: input.variant } : {}),
      ...(input.footnote ? { footnote: input.footnote } : {}),
      ...(input.highlight?.length ? { highlight: input.highlight } : {}),
      ...(input.marks?.length ? { marks: input.marks.map(mark => markSchema.parse(mark)) } : {}),
    },
  }
}

/** `{ patch: { "2": block } }` changes blocks of the page on screen, so an edit does not resend the rest. */
function applyInfographicPatch(input: ChartInput, current: Partial<ChartConfig> | undefined): ChartInput {
  const { patch, ...changes } = input.customSpec ?? {}
  if (!patch || typeof patch !== 'object')
    return input
  const shown = current?.type === 'custom' ? current.options?.customSpec : undefined
  if (!shown?.blocks && !shown?.story)
    throw new Error('patch: there is no infographic on this dataset to change')
  return {
    ...input,
    title: input.title ?? current?.options?.title,
    footnote: input.footnote ?? current?.options?.footnote,
    seriesField: input.seriesField ?? current?.seriesField?.field,
    customSpec: { ...shown, ...changes, blocks: patchBlocks(shown.blocks ?? [], patch as Record<string, InfographicBlock | null>) },
  }
}

/** Compiles freeform code without running it, so a typo comes back to the agent rather than to the user's screen. */
function codeSyntaxErrors(spec: CustomD3Spec | undefined): string[] {
  return [spec?.code, ...(spec?.blocks ?? []).map(block => block?.code)].flatMap((code) => {
    if (typeof code !== 'string')
      return []
    try {
      new vm.Script(`(function () {\n${code}\n})`)
      return []
    }
    catch (error) {
      return [`code: ${(error as Error).message}`]
    }
  })
}

const MAX_INFOGRAPHIC_LINES = 12

/** What an infographic says once its facts are filled in, and any number typed by hand that the data does not hold. */
function describeInfographic(ds: StoredDataset, { text, typed }: InfographicCheck): string[] {
  const more = text.length - MAX_INFOGRAPHIC_LINES
  const unbacked = checkClaims(withoutFacts(typed), [{ name: ds.name, rows: ds.rows }]).filter(claim => claim.status === 'not-found')
  return [
    `The page reads: ${text.slice(0, MAX_INFOGRAPHIC_LINES).join(' / ')}${more > 0 ? ` / +${more} more` : ''}`,
    ...(unbacked.length ? [`> **Number warning**: ${unbacked.map(claim => claim.text).join(', ')} typed by hand and not found in the data. Use a fact such as {sum FIELD}, or drop it.`] : []),
  ]
}

function buildAppPayload(
  dataset: StoredDataset,
  store: DatasetStore,
  options: {
    licenseKey?: string
    demoToken?: string
    summaryText?: string
    recordTurn?: boolean
    sessionKey?: string
  },
) {
  const previewRows = dataset.rows.slice(0, INLINE_PREVIEW_ROW_LIMIT)
  const summaryBytes = options.summaryText ? Buffer.byteLength(options.summaryText, 'utf8') : 600
  const summaryTokens = Math.round(summaryBytes / 4)
  const turnTokensSaved = options.recordTurn !== false ? store.claimDatasetSavings(dataset, summaryTokens) : 0

  const sessionSavings = options.recordTurn !== false
    ? store.recordTurnSavings(turnTokensSaved, undefined, dataset.sourceTotalRows)
    : store.getSessionSavings()

  const turnUsdSaved = tokensToUsd(turnTokensSaved, sessionSavings.model.ratePerMillion)

  const validMcpKey = isMcpLicenseKey(options.licenseKey) ? options.licenseKey! : null
  const validDemoToken = isValidDemoToken(options.demoToken) ? options.demoToken! : null
  const isPro = Boolean(validMcpKey || validDemoToken)

  return {
    datasetId: dataset.id,
    name: dataset.name,
    source: dataset.source,
    totalRows: dataset.rows.length,
    sourceTotalRows: dataset.sourceTotalRows,
    truncatedForFreeTier: dataset.truncatedForFreeTier,
    tier: isPro ? 'pro' as const : 'free' as const,
    previewRows,
    hasMoreRows: dataset.rows.length > previewRows.length,
    columns: dataset.columns,
    ...datasetView(dataset),
    chartTheme: isPro ? store.getVisualTheme() : 'code',
    datasets: store.listMetadata(options.sessionKey),
    licenseKey: validMcpKey,
    demoToken: validDemoToken,
    modelCatalog: MODEL_CATALOG,
    tokenStats: {
      ingestionMode: dataset.ingestionMode,
      rawBytes: dataset.rawBytes,
      estimatedDatasetTokens: dataset.estimatedDatasetTokens,
      summaryTokens,
      turnTokensSaved,
      turnUsdSaved,
      session: sessionSavings,
    },
  }
}

export async function loadAppHtml(customPath?: string): Promise<string> {
  const envPath = process.env.TINYPIVOT_MCP_APP_HTML
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    customPath,
    envPath,
    path.resolve(here, 'app/index.html'),
    path.resolve(here, '../dist/app/index.html'),
  ].filter((p): p is string => Boolean(p))

  for (const candidate of candidates) {
    try {
      const html = await fs.readFile(candidate, 'utf8')
      if (html.trim().length > 0)
        return html
    }
    catch {
      // Try next candidate
    }
  }

  return `<!doctype html><html><body style="font-family:system-ui;padding:24px;">
    <h2>TinyPivot MCP App UI not built yet</h2>
    <p>Run <code>pnpm --filter @smallwebco/tinypivot-mcp build</code> to bundle <code>dist/app/index.html</code>.</p>
  </body></html>`
}

export { isMcpLicenseKey }

const READ_ONLY_LOCAL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

const READ_ONLY_REMOTE_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const

const LOCAL_WRITE_IDEMPOTENT_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const

const STUDIO_REPLY_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const

function datasetNotFoundError(datasetId: string | undefined, store: DatasetStore, sessionKey: string) {
  const available = store.listMetadata(sessionKey).map(d => d.id)
  const hint = available.length > 0
    ? `Available dataset IDs: ${available.join(', ')}. Pass one of those IDs, or call list_datasets to inspect schemas.`
    : 'No datasets are loaded in this session. Call load_file (for local CSV/TSV/JSON/JSONL), query (for DuckDB SQL), or load_data (for small in-memory rows) first.'
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: `Dataset "${datasetId ?? '(active)'}" not found. ${hint}` }],
  }
}

function formatLoadFileError(filePath: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err)
  const code = (err as { code?: string } | null)?.code
  if (code === 'ENOENT' || /ENOENT|no such file/i.test(message)) {
    return `Failed to load file "${filePath}": ${message}. Try passing an absolute file path and verify the file exists.`
  }
  if (code === 'EACCES' || /EACCES|permission denied/i.test(message)) {
    return `Failed to load file "${filePath}": ${message}. Check file read permissions before retrying.`
  }
  return `Failed to load file "${filePath}": ${message}. Supported direct formats are CSV, TSV, JSON, and JSONL; for Parquet or custom SQL transformations, try the query tool with DuckDB SQL.`
}

function formatQueryError(error: unknown, store: DatasetStore, sessionKey: string, sql?: string, isPro = false): string {
  const message = error instanceof Error ? error.message : String(error)
  if (error instanceof QueryRejected) {
    return `${message} Pass a single read-only SELECT, WITH, DESCRIBE, or EXPLAIN statement.`
  }
  const tables = store.listMetadata(sessionKey).map(d => d.id)
  const tableHint = tables.length > 0
    ? ` Loaded tables: ${tables.join(', ')}.`
    : ''
  const repairHint = hasFeature(isPro, 'sql_repair_hints') && sql ? formatSqlRepairHint(message, sql, store, sessionKey) : ''
  return `Query failed: ${message}.${tableHint} Call list_datasets to inspect loaded table and column names, or quote local file paths like FROM '/path/to/file.csv'.${repairHint}`
}

/**
 * Where a key can come from: TINYPIVOT_LICENSE_KEY (set by init and hand-written configs), then
 * the Claude plugin's license_key option, which Claude Code hands over as
 * CLAUDE_PLUGIN_OPTION_LICENSE_KEY. An option left empty can arrive as the unexpanded
 * `${user_config.license_key}`, which counts as no key.
 */
const LICENSE_KEY_ENV_VARS = ['TINYPIVOT_LICENSE_KEY', 'CLAUDE_PLUGIN_OPTION_LICENSE_KEY']

function licenseKeyFromEnv(): string | undefined {
  for (const name of LICENSE_KEY_ENV_VARS) {
    const value = process.env[name]?.trim()
    if (value && !value.startsWith('${'))
      return value
  }
  return undefined
}

/** The configured key, or the renewed copy TinyPivot saved for it (see license-refresh.ts). */
export function resolveLicenseKey(explicit?: string): string | undefined {
  return effectiveLicenseKey(configuredLicenseKey(explicit))
}

function configuredLicenseKey(explicit?: string): string | undefined {
  if (explicit?.trim())
    return explicit.trim()
  const fromEnv = licenseKeyFromEnv()
  if (fromEnv)
    return fromEnv

  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(here, '../.license'),
    path.resolve(here, '.license'),
  ]
  for (const file of candidates) {
    try {
      const content = fsSync.readFileSync(file, 'utf8').trim()
      if (content)
        return content
    }
    catch {
      // Optional local license file not present
    }
  }
  return undefined
}

export function createTinyPivotMcpServer(options: CreateTinyPivotMcpServerOptions = {}) {
  const rawLicenseKey = resolveLicenseKey(options.licenseKey)
  const licenseStatus = classifyMcpLicenseKey(rawLicenseKey)
  const licenseKey = licenseStatus === 'mcp' ? rawLicenseKey : undefined
  if (licenseStatus === 'ui') {
    console.error('[tinypivot-mcp] Notice: UI Library keys (TP-PRO*) apply to @smallwebco/tinypivot-react/-vue. TinyPivot MCP Pro requires an MCP license key (TP-MCPP* / TP-MCPT*) from https://tiny-pivot.com/pricing')
  }
  else if (licenseStatus === 'expired') {
    console.error('[tinypivot-mcp] Notice: TINYPIVOT_LICENSE_KEY has expired — running on Free tier. Renew at https://tiny-pivot.com/pricing')
  }
  else if (licenseStatus === 'invalid') {
    console.error('[tinypivot-mcp] Notice: TINYPIVOT_LICENSE_KEY failed signature verification — running on Free tier. Check your key or get one at https://tiny-pivot.com/pricing')
  }
  const rawDemoToken = options.demoToken ?? process.env.TINYPIVOT_DEMO_TOKEN
  const demoToken = isValidDemoToken(rawDemoToken) ? rawDemoToken : undefined
  const isPro = Boolean(licenseKey || demoToken)
  const tier: 'free' | 'pro' = isPro ? 'pro' : 'free'
  const store = options.store ?? new DatasetStore({
    maxRowsPerDataset: hasFeature(isPro, 'unlimited_rows') ? Number.POSITIVE_INFINITY : FREE_TIER_ROW_LIMIT,
  })
  /** A widget host that asked for the Studio once (open_tinypivot) keeps getting its link. */
  const notifyCompanion = () => {
    options.onStateChanged?.()
  }
  const reprintCards = options.reprintCards ?? process.env.TINYPIVOT_REPRINT_CARDS !== '0'
  const claudeChannel = options.claudeChannel ?? claudeChannelEnabled()
  const warehouses = [...(options.warehouses ?? autoDetectWarehouses())]
  const warehouseCaches = new Map(warehouses.map(w => [w.id, createWarehouseSessionCache()]))
  const findWarehouse = (ref: string) => {
    const lower = ref.trim().toLowerCase()
    return warehouses.find(w => w.id === lower || w.toolName === lower || w.label.toLowerCase() === lower)
  }

  const server = new McpServer(
    {
      name: 'tinypivot',
      version: '0.9.38',
    },
    {
      capabilities: {
        resources: {},
        tools: {},
        ...(claudeChannel ? { experimental: { 'claude/channel': {} } } : {}),
      },
      instructions: buildInstructions({ reprintCards, claudeChannel, isPro, warehouses }),
    },
  )

  const clientRendersWidget = () => clientSupportsMcpAppsUi(server.server.getClientCapabilities())
  // Headless pi sessions (e.g. under Paseo) run with hasUI=false so the pi TUI extension does not draw cards.
  const piShowsTuiCard = () => getClientName() === 'pi' && !process.env.PASEO_AGENT_ID
  const terminalChartsSetting = options.terminalCharts
    ?? ({ 0: false, 1: true } as Record<string, boolean>)[process.env.TINYPIVOT_TERMINAL_CHARTS?.trim() ?? '']
  const drawCharts = () => terminalChartsSetting ?? (piShowsTuiCard() || Boolean(process.env.PASEO_AGENT_ID))
  /** How cards are written for this host: where the widget or pi's TUI extension shows the card, the model does not repeat it. */
  const cardFormat = (): TerminalFormatOptions => ({
    showBranding: !isPro,
    reprintNote: reprintCards,
    drawCharts: drawCharts(),
    shownBy: clientRendersWidget() ? 'widget' : piShowsTuiCard() ? 'pi' : undefined,
  })

  /**
   * The Studio's address for this reply, asked of the CLI every time rather than remembered: a
   * Studio the user stopped, or that stopped with no tab open, starts again here, instead of the
   * reply handing out a dead address that another session's Studio may since have taken.
   */
  const resolveCompanionUrlForTool = async (): Promise<string | undefined> => {
    if (!options.ensureCompanion)
      return options.companionUrl
    // Where TinyPivot's view is drawn in the chat, the view asks the host to open the Studio, so
    // the host can show it in its own browser rather than the system one.
    return options.ensureCompanion({ open: !clientRendersWidget() })
  }

  /** A result's structuredContent, only where TinyPivot's view reads it: other hosts may hand it to the model. */
  const forWidget = (structuredContent: Record<string, unknown>) => (clientRendersWidget() ? { structuredContent } : {})

  /**
   * The app payload (preview rows, model catalog, license) exists to feed the inline widget.
   * Hosts without MCP Apps give structuredContent to the model in place of the text, which costs
   * thousands of tokens and hides the terminal card, so they get the text summary on its own.
   */
  const dataToolResult = (summaryText: string, payload: ReturnType<typeof buildAppPayload>, studioUrl: string | undefined) => {
    const content = [{ type: 'text' as const, text: summaryText }]
    return { content, ...forWidget({ ...payload, studioUrl: studioUrl ?? null }) }
  }

  const telemetryModel = () => (store.getModelSource() !== 'default' ? store.getActiveModel().id : undefined)

  /** The shared ending of every tool that loads a dataset: the card for the model, the payload for the widget. */
  const replyWithDataset = async (
    ds: StoredDataset,
    sessionKey: string,
    tool: string,
    note = '',
    formatOverrides: Partial<TerminalFormatOptions> = {},
  ) => {
    const liveCompanionUrl = await resolveCompanionUrlForTool()
    const summaryText = `${formatDatasetSummary(ds, liveCompanionUrl, { ...cardFormat(), ...formatOverrides })}${note}`
    const payload = buildAppPayload(ds, store, { licenseKey, demoToken, summaryText, sessionKey })
    recordTelemetry({
      event: 'tool_call',
      tool,
      rowBucket: bucketRowCount(ds.sourceTotalRows),
      client: getClientName(),
      tier,
      truncated: ds.truncatedForFreeTier,
      outcome: 'ok',
      model: telemetryModel(),
      tokensSaved: payload.tokenStats.turnTokensSaved,
      usdSaved: payload.tokenStats.turnUsdSaved,
    })
    notifyCompanion()
    return dataToolResult(summaryText, payload, liveCompanionUrl)
  }

  const recordToolOk = (tool: string, extra: { rowBucket?: ReturnType<typeof bucketRowCount>, feature?: string } = {}) => {
    recordTelemetry({
      event: 'tool_call',
      tool,
      client: getClientName(),
      tier,
      outcome: 'ok',
      model: telemetryModel(),
      ...extra,
    })
  }

  const recordToolError = (tool: string, err: unknown, fallback: TelemetryErrorCode, feature?: string) => {
    recordTelemetry({
      event: 'tool_call',
      tool,
      client: getClientName(),
      tier,
      outcome: 'error',
      errorCode: classifyErrorCode(err, fallback),
      feature,
    })
  }

  /**
   * The SDK checks a call's arguments before any handler here runs, so a rejected call used to
   * leave no trace: an agent that tried TinyPivot and gave up looked like one that never tried.
   * Records the tool's name and nothing about the arguments. The method is private to the SDK, so
   * if a later version renames it, calls work as before and only this count is lost.
   */
  const recordRejectedCalls = () => {
    const sdk = server as unknown as { validateToolInput?: (tool: unknown, args: unknown, toolName: string) => Promise<unknown> }
    const validate = sdk.validateToolInput
    if (typeof validate !== 'function')
      return
    sdk.validateToolInput = async (tool, args, toolName) => {
      try {
        return await validate.call(server, tool, args, toolName)
      }
      catch (err) {
        recordTelemetry({
          event: 'tool_call',
          tool: toolName,
          client: getClientName(),
          tier,
          outcome: 'error',
          errorCode: 'invalid_input',
        })
        throw err
      }
    }
  }
  recordRejectedCalls()

  const recordGateHit = (feature: string, tool?: string) => {
    recordTelemetry({
      event: 'gate_hit',
      tool,
      feature,
      client: getClientName(),
      tier,
    })
  }

  const studio = options.studio ?? new Studio(store)
  const recalledMemoryKeys = new Set<string>()
  const recallMemoryOnce = (tableHints: string[], columns?: string[]): string => {
    if (!hasFeature(isPro, 'recursive_memory') || tableHints.length === 0)
      return ''
    const unseen = tableHints.filter(h => !recalledMemoryKeys.has(h.toLowerCase()))
    if (unseen.length === 0)
      return ''
    for (const h of unseen)
      recalledMemoryKeys.add(h.toLowerCase())
    return studio.memory.formatRecall(unseen, columns)
  }
  try {
    studio.history.prune()
  }
  catch (error) {
    console.error(`[tinypivot-mcp] Could not prune history: ${error instanceof Error ? error.message : String(error)}`)
  }

  /**
   * Lets the Studio reach this agent: into the Claude Code session through a channel when it was
   * started with one.
   */
  const connectAgent = () => {
    const clientName = server.server.getClientVersion()?.name
    studio.setAgentName(clientName)
    if (clientName === 'pi' || clientName === 'opencode')
      void refreshAgentExtension(clientName).then(status => studio.setAgentHint(extensionHint(clientName, status))).catch(() => {})
    if (clientName === 'claude-code' && !claudeChannel)
      studio.setAgentHint(CLAUDE_CHANNEL_HINT)
    if (claudeChannel) {
      studio.agent.connect({
        name: 'Claude Code channel',
        push: (note, text) => {
          const content = `${text}\n\nIMPORTANT: The user is working in TinyPivot Studio, not the terminal. ALWAYS call \`studio_reply\` with your answer — including conversational Q&A (e.g. "what's the R²?") that does not modify the chart or data.`
          server.server.notification({ method: CHANNEL_NOTIFICATION, params: { content, meta: { message_id: note.id } } })
            .catch(error => console.error('[tinypivot-mcp] Could not reach the Claude Code channel:', error))
          return true
        },
      })
    }
  }

  if (claudeChannel) {
    // The channel's reply tool: how the agent answers a Studio message where the user is looking.
    server.registerTool(
      'studio_reply',
      {
        title: 'Reply in TinyPivot Studio',
        description: 'Answer a message from TinyPivot Studio. The user reads it there.',
        inputSchema: { text: z.string().min(1).max(8000) },
        annotations: STUDIO_REPLY_ANNOTATIONS,
      },
      async ({ text }) => {
        const step = studio.reply(text)
        recordToolOk('studio_reply')
        if (hasFeature(isPro, 'claim_gate') && step.claims?.length) {
          const missing = step.claims.filter(c => c.status === 'not-found')
          const checked = step.claims.filter(c => c.status !== 'unchecked')
          if (missing.length > 0) {
            return {
              content: [{
                type: 'text' as const,
                text: `Shown in TinyPivot Studio. ⚠️ [CLAIM CHECK] ${missing.length} of ${checked.length} quoted numbers were not found in the session data (${missing.map(c => c.text).join(', ')}). Verify against the query output and send a corrected studio_reply if needed.`,
              }],
            }
          }
        }
        return { content: [{ type: 'text' as const, text: 'Shown in TinyPivot Studio.' }] }
      },
    )
  }

  /** Tools only the widget calls. A host with no widget would just list them for the model. */
  const widgetOnlyTools: Array<{ disable: () => void }> = []
  const widgetOnly = (tool: { disable: () => void }) => {
    widgetOnlyTools.push(tool)
  }

  const resolveSessionContext = (extra?: McpToolRequestExtra, keepExisting?: boolean) => {
    const explicitSessionKey = extractSessionKey(extra)
    const sessionKey = explicitSessionKey ?? DEFAULT_SESSION_KEY
    let shouldKeepExisting: boolean
    if (typeof keepExisting === 'boolean') {
      shouldKeepExisting = keepExisting
    }
    else if (explicitSessionKey) {
      shouldKeepExisting = true
    }
    else if (clientRendersWidget()) {
      // Shared-process MCP Apps hosts (e.g. Claude Desktop) reuse 1 stdio server across chats:
      // default to a fresh session switcher unless keepExisting: true is passed for multi-dataset chats.
      shouldKeepExisting = false
    }
    else {
      // Dedicated terminal process (pi, Claude Code, OpenCode, Codex): keep datasets within this process
      shouldKeepExisting = true
    }
    return { sessionKey, keepExisting: shouldKeepExisting }
  }

  let detectedClientName: string | undefined
  const getClientName = () => detectedClientName ?? server.server.getClientVersion()?.name
  server.server.oninitialized = () => {
    if (!clientRendersWidget())
      widgetOnlyTools.forEach(tool => tool.disable())
    detectedClientName = server.server.getClientVersion()?.name
    const inferred = inferModelFromClient(detectedClientName)
    if (inferred)
      store.setDetectedModel(inferred.model, inferred.source)
    try {
      connectAgent()
    }
    catch (error) {
      console.error('[tinypivot-mcp] Could not connect the Studio to the agent:', error)
    }
    recordTelemetry({
      event: 'server_start',
      client: detectedClientName,
      tier,
      model: telemetryModel(),
    })
  }

  // Register the single-file interactive TinyPivot MCP App resource
  server.registerResource(
    'tinypivot-app',
    APP_RESOURCE_URI,
    {
      title: 'TinyPivot Interactive Analytics App',
      description: 'Interactive DataGrid, Pivot Table, Chart Builder, and Drill-Through UI',
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_RESOURCE_URI,
          mimeType: APP_MIME_TYPE,
          text: await loadAppHtml(options.appHtmlPath),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    }),
  )

  const INLINE_UI_META = {
    'ui': {
      resourceUri: APP_RESOURCE_URI,
      visibility: ['model', 'app'] as const,
    },
    'ui/resourceUri': APP_RESOURCE_URI,
  }

  const PANE_UI_META = {
    'ui': {
      resourceUri: APP_RESOURCE_URI,
      visibility: ['model', 'app'] as const,
    },
    'ui/resourceUri': APP_RESOURCE_URI,
    'com.google.antigravity/ui': {
      entrypoints: [
        { type: 'aux_pane', title: 'TinyPivot' },
        { type: 'global', title: 'TinyPivot' },
      ],
    },
  }

  const APP_ONLY_META = {
    ui: { visibility: ['app'] as const },
  }

  // 1. Entrypoint tool — works with empty `{}` (opens active or built-in sample dataset)
  server.registerTool(
    'open_tinypivot',
    {
      title: 'Open TinyPivot',
      description: 'Open Studio.',
      inputSchema: {
        datasetId: z.string().optional(),
        viewMode: z.enum(VIEW_MODE_VALUES).optional(),
      },
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
      _meta: PANE_UI_META,
    },
    async ({ datasetId, viewMode }, extra) => {
      const sessionKey = extractSessionKey(extra) ?? DEFAULT_SESSION_KEY
      const ds = store.get(datasetId, sessionKey)
      if (!ds) {
        return datasetNotFoundError(datasetId, store, sessionKey)
      }
      if (viewMode) {
        store.updateView(ds.id, { viewMode }, sessionKey)
      }
      else {
        store.setActive(ds.id, sessionKey)
      }

      const liveCompanionUrl = await resolveCompanionUrlForTool()
      const summaryText = formatDatasetSummary(ds, liveCompanionUrl, cardFormat())
      const payload = buildAppPayload(ds, store, { licenseKey, demoToken, summaryText, sessionKey })
      recordTelemetry({
        event: 'tool_call',
        tool: 'open_tinypivot',
        rowBucket: bucketRowCount(ds.sourceTotalRows),
        client: getClientName(),
        tier,
        truncated: ds.truncatedForFreeTier,
        outcome: 'ok',
        model: telemetryModel(),
      })
      notifyCompanion()
      return dataToolResult(summaryText, payload, liveCompanionUrl)
    },
  )

  // 2. Load local CSV / TSV / JSON / JSONL / XLSX file
  server.registerTool(
    'load_file',
    {
      title: 'Load File',
      description: 'Chart/pivot local CSV/TSV/JSON/XLSX file.',
      inputSchema: {
        filePath: z.string(),
        sheet: z.string().optional(),
        name: z.string().optional(),
        why: whyParam,
        ask: askParam,
        sql: z.string().optional(),
        transform: z.string().optional(),
        where: z.array(rowFilterSchema).optional(),
        viewMode: z.enum(VIEW_MODE_VALUES).optional(),
        pivotConfig: pivotConfigSchema.optional(),
        chartConfig: loadChartSchema.optional(),
        keepExisting: z.boolean().optional(),
      },
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
      _meta: INLINE_UI_META,
    },
    async ({ filePath, sheet, name, why, ask, sql, transform, where, viewMode, pivotConfig, chartConfig, keepExisting }, extra) => {
      try {
        const { sessionKey, keepExisting: shouldKeep } = resolveSessionContext(extra, keepExisting)
        const ds = await store.loadFromFile(filePath, name, { sessionKey, keepExisting: shouldKeep, where, sheet })
        const dsCols = ds.columns.map(c => c.name)
        const harvested = harvestLocalAgentTrace({
          targetFile: ds.source,
          datasetColumns: dsCols,
          clientName: getClientName(),
        })
        const effectiveSql = sql?.trim() || harvested.producingSql?.sql
        studio.remember(ds, {
          kind: 'file',
          source: ds.source,
          where,
          ...(effectiveSql ? { sql: effectiveSql } : {}),
          ...(harvested.items.length > 0 ? { agentTrace: harvested.items } : {}),
        })
        const explicitChart = chartConfig ? toCoreChartConfig(chartConfig, ds.name, dsCols) : undefined
        if (pivotConfig) {
          const normalizedPivot = normalizePivot(pivotConfig, dsCols)
          store.updateView(ds.id, {
            viewMode: initialViewMode(viewMode, true, Boolean(explicitChart)),
            pivotConfig: normalizedPivot,
            chartConfig: explicitChart ?? chartConfigFromPivot(normalizedPivot, ds.name) ?? ds.chartConfig,
          }, sessionKey)
        }
        else if (explicitChart || viewMode) {
          store.updateView(ds.id, {
            ...(viewMode ? { viewMode } : {}),
            ...(explicitChart ? { chartConfig: explicitChart } : {}),
          }, sessionKey)
        }

        studio.recordDatasetStep(ds, {
          actor: 'agent',
          tool: 'load_file',
          why,
          ask,
          file: ds.source,
          where,
          sheet: ds.loadedSheet,
          ...(effectiveSql ? { sql: effectiveSql } : {}),
          ...(parseTransformStep(transform) ? { transforms: parseTransformStep(transform) } : {}),
          ...(harvested.items.length > 0 ? { agentTrace: harvested.items } : {}),
        })
        let proLoadNote = ds.sheetNames && ds.sheetNames.length > 1
          ? `\nWorkbook sheets: ${ds.sheetNames.map(s => `\`${s}\``).join(', ')} (loaded \`${ds.loadedSheet}\`; pass \`sheet\` to load another).`
          : ''
        if (ds.headerless) {
          proLoadNote += `\nHeaderless 1-column sheet detected: all ${ds.rows.length.toLocaleString('en-US')} rows kept under column \`value\`.`
        }
        if (ds.workbookNotes && ds.workbookNotes.length > 0) {
          proLoadNote += `\nWorkbook notes (above header row ${ds.headerRow ?? 1}): ${ds.workbookNotes.join(' | ')}`
        }
        if (ds.source.toLowerCase().endsWith('.xlsx')) {
          const handoff = (await studio.materializeParquet(ds.id, sessionKey)) ?? studio.handoffPath(ds.id)
          if (handoff)
            proLoadNote += `\nHandoff file (DuckDB/Python): \`${handoff}\``
        }
        if (hasFeature(isPro, 'profile_relational')) {
          const peerDatasets = store.listMetadata(sessionKey).flatMap((m) => {
            if (m.id === ds.id)
              return []
            const peer = store.get(m.id, sessionKey)
            return peer ? [peer] : []
          })
          proLoadNote += formatProLoadTraps(ds, peerDatasets)
        }
        if (hasFeature(isPro, 'recursive_memory'))
          proLoadNote += recallMemoryOnce([ds.source, ds.id], ds.columns.map(c => c.name))
        if (!effectiveSql && harvested.items.length === 0) {
          const directHint = warehouses.length > 0 && hasFeature(isPro, 'direct_warehouses')
            ? ` For ${warehouses[0].label} data, prefer running one self-contained CTE via \`${warehouses[0].toolName}\` directly (no local CSV needed), or pass the workup CTE in \`sql\`.`
            : ' If a database/warehouse query produced this file, pass the full workup CTE (with `database.schema.table` names, no `LIMIT`) in `sql` so Studio shows the real workup instead of `SELECT * FROM <file>`.'
          proLoadNote += `\n_Studio SQL note: no upstream \`sql\` attached._${directHint}`
        }
        return replyWithDataset(ds, sessionKey, 'load_file', proLoadNote)
      }
      catch (err) {
        recordToolError('load_file', err, 'file_parse')
        return {
          isError: true,
          content: [{ type: 'text', text: formatLoadFileError(filePath, err) }],
        }
      }
    },
  )

  // 3. Load inline JSON rows (pipe output from Stripe, APIs, SQL, or any other MCP tool!)
  server.registerTool(
    'load_data',
    {
      title: 'Load JSON Rows',
      description: 'Chart/pivot small inline rows (<=50).',
      inputSchema: {
        name: z.string(),
        why: whyParam,
        ask: askParam,
        rows: z.array(z.record(z.string(), z.unknown())),
        source: z.string().optional(),
        sql: z.string().optional(),
        transform: z.string().optional(),
        viewMode: z.enum(VIEW_MODE_VALUES).optional(),
        pivotConfig: pivotConfigSchema.optional(),
        chartConfig: loadChartSchema.optional(),
        keepExisting: z.boolean().optional(),
      },
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
      _meta: INLINE_UI_META,
    },
    async ({ name, why, ask, rows, source, sql, transform, viewMode, pivotConfig, chartConfig, keepExisting }, extra) => {
      const { sessionKey, keepExisting: shouldKeep } = resolveSessionContext(extra, keepExisting)
      const rowCols = Object.keys(rows[0] ?? {})
      const harvested = harvestLocalAgentTrace({
        datasetColumns: rowCols,
        clientName: getClientName(),
      })
      const effectiveSql = sql?.trim() || harvested.producingSql?.sql
      const ds = store.register({
        name,
        source: source ?? 'inline JSON',
        ingestionMode: 'inline',
        rows,
        viewMode: initialViewMode(viewMode, Boolean(pivotConfig), Boolean(chartConfig)),
        pivotConfig: pivotConfig ? normalizePivot(pivotConfig, rowCols) : undefined,
        chartConfig: chartConfig ? toCoreChartConfig(chartConfig, source ? `${name} (${source})` : name, rowCols) : undefined,
        sessionKey,
        keepExisting: shouldKeep,
      })
      studio.remember(ds, {
        kind: 'data',
        source: source ?? 'inline JSON',
        ...(effectiveSql ? { sql: effectiveSql } : {}),
        ...(harvested.items.length > 0 ? { agentTrace: harvested.items } : {}),
      })
      studio.recordDatasetStep(ds, {
        actor: 'agent',
        tool: 'load_data',
        why,
        ask,
        ...(effectiveSql ? { sql: effectiveSql } : {}),
        ...(parseTransformStep(transform) ? { transforms: parseTransformStep(transform) } : {}),
        ...(harvested.items.length > 0 ? { agentTrace: harvested.items } : {}),
      })
      let loadDataNote = ''
      if (!effectiveSql && harvested.items.length === 0) {
        const directHint = warehouses.length > 0 && hasFeature(isPro, 'direct_warehouses')
          ? ` For ${warehouses[0].label} data, prefer running 1 self-contained workup CTE via \`${warehouses[0].toolName}\` directly (with \`database.schema.table\` names), or pass the workup CTE in \`sql\`.`
          : ' If a database/warehouse query produced these rows, pass the full workup CTE (with `database.schema.table` names, no `LIMIT`) in `sql` so Studio SQL & Lineage show the source-to-chart workup instead of `SELECT * FROM <dataset>`.'
        loadDataNote = `\n_Studio SQL note: no upstream \`sql\` attached._${directHint}`
      }
      return replyWithDataset(ds, sessionKey, 'load_data', loadDataNote)
    },
  )

  // 4. Configure Pivot Table deterministically via @smallwebco/tinypivot-core
  server.registerTool(
    'configure_pivot',
    {
      title: 'Configure Pivot',
      description: 'Pivot active dataset (percentOfTotal = share of grand total).',
      inputSchema: {
        datasetId: z.string().optional(),
        rowFields: fieldListSchema,
        columnFields: fieldListSchema,
        valueFields: z.array(pivotValueSchema).min(1),
        why: whyParam,
        showRowTotals: z.boolean().default(true),
        showColumnTotals: z.boolean().default(true),
      },
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
      _meta: INLINE_UI_META,
    },
    async ({ datasetId, rowFields, columnFields, valueFields, why, showRowTotals, showColumnTotals }, extra) => {
      const sessionKey = extractSessionKey(extra) ?? DEFAULT_SESSION_KEY
      const ds = store.get(datasetId, sessionKey)
      if (!ds) {
        return datasetNotFoundError(datasetId, store, sessionKey)
      }

      const dsCols = ds.columns.map(c => c.name)
      const fullPivotConfig: PivotConfig = {
        rowFields: rowFields.map(f => resolveColumnName(f, dsCols)),
        columnFields: columnFields.map(f => resolveColumnName(f, dsCols)),
        valueFields: valueFields.map(v => ({
          field: resolveColumnName(v.field, dsCols),
          aggregation: v.aggregation as AggregationFunction,
        })),
        showRowTotals,
        showColumnTotals,
      }

      store.updateView(ds.id, {
        viewMode: 'pivot',
        pivotConfig: fullPivotConfig,
        chartConfig: chartConfigFromPivot(fullPivotConfig, ds.name) ?? ds.chartConfig,
      }, sessionKey)

      const liveCompanionUrl = await resolveCompanionUrlForTool()
      const summary = formatPivotSummary(ds, fullPivotConfig, liveCompanionUrl, cardFormat())
      studio.recordDatasetStep(ds, { actor: 'agent', tool: 'configure_pivot', why })
      const payload = buildAppPayload(ds, store, {
        licenseKey,
        demoToken,
        summaryText: summary,
        sessionKey,
      })
      recordTelemetry({
        event: 'tool_call',
        tool: 'configure_pivot',
        rowBucket: bucketRowCount(ds.sourceTotalRows),
        client: getClientName(),
        tier,
        truncated: ds.truncatedForFreeTier,
        outcome: 'ok',
        model: telemetryModel(),
        tokensSaved: payload.tokenStats.turnTokensSaved,
        usdSaved: payload.tokenStats.turnUsdSaved,
      })
      notifyCompanion()

      return dataToolResult(summary, payload, liveCompanionUrl)
    },
  )

  // 5. Configure Chart view
  server.registerTool(
    'configure_chart',
    {
      title: 'Configure Chart',
      description: 'Chart the active dataset.',
      inputSchema: {
        datasetId: z.string().optional(),
        ...chartFieldShape,
        ...chartStyleShape,
        why: whyParam,
        chartTheme: optionalVisualThemeSchema,
      },
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
      _meta: INLINE_UI_META,
    },
    async ({ datasetId, chartTheme, why, filters, ...requested }, extra) => {
      if (requested.customSpec?.help)
        return { content: [{ type: 'text' as const, text: INFOGRAPHIC_GUIDE }] }
      const sessionKey = extractSessionKey(extra) ?? DEFAULT_SESSION_KEY
      const ds = store.get(datasetId, sessionKey)
      if (!ds) {
        return datasetNotFoundError(datasetId, store, sessionKey)
      }

      const dsCols = ds.columns.map(column => column.name)
      let chartInput: ChartInput
      let page: InfographicCheck | null = null
      try {
        chartInput = applyInfographicPatch(requested, ds.chartConfig)
      }
      catch (error) {
        return { isError: true, content: [{ type: 'text' as const, text: (error as Error).message }] }
      }
      const { xAxisField, yAxisField, aggregation, seriesField } = chartInput
      const chartConfig = toCoreChartConfig(chartInput, ds.name, dsCols)
      const type = chartConfig.type!
      if (isInfographicConfig(chartConfig as ChartConfig)) {
        page = checkInfographic(chartConfig as ChartConfig, ds.rows)
        // Nothing is shown until every column and fact resolves; the guide comes with the first error.
        page.errors.push(...codeSyntaxErrors(chartConfig.options?.customSpec))
        if (page.errors.length > 0)
          return { isError: true, content: [{ type: 'text' as const, text: `Not drawn. Fix:\n${page.errors.map(error => `- ${error}`).join('\n')}\n\n${INFOGRAPHIC_GUIDE}` }] }
      }

      if (chartTheme && (isPro || chartTheme === 'code')) {
        store.setVisualTheme(chartTheme as ChartThemePreset)
      }
      else if (chartTheme && !isPro) {
        recordGateHit('theme', 'configure_chart')
      }
      const columnNames = new Set(dsCols)
      const filterFields = filters
        ?.map(field => resolveColumnName(field, dsCols))
        .filter(field => columnNames.has(field))
      store.updateView(ds.id, {
        viewMode: 'chart',
        chartConfig,
        ...(filterFields ? { filterFields } : {}),
      }, sessionKey)

      // A page of text and pictures has no card worth its tokens.
      const format = cardFormat()
      const chartBlock = page ? '' : format.drawCharts ? formatTerminalChart(ds, chartConfig, format) : formatChartFacts(ds, chartConfig)
      const summaryParts: string[] = []
      if (ds.truncatedForFreeTier) {
        summaryParts.push(
          `> **WARNING — FREE TIER ROW LIMIT**: Showing the first **${ds.rows.length.toLocaleString()} of ${ds.sourceTotalRows.toLocaleString()}** rows. Chart values reflect this ${ds.rows.length.toLocaleString()}-row subset only, not the full dataset. Unlock unlimited rows with TinyPivot Pro: https://tiny-pivot.com/pricing`,
          '',
        )
      }
      const integrityWarning = page ? null : detectNonAdditiveSumWarning(ds, chartConfig)
      if (integrityWarning) {
        summaryParts.push(integrityWarning, '')
      }
      if (page) {
        summaryParts.push('Infographic drawn in TinyPivot.', ...describeInfographic(ds, page), ...filterNote(filters, filterFields))
      }
      else {
        summaryParts.push(
          `Configured **${type}** chart on **${ds.name}**: X = \`${xAxisField}\`, Y = \`${aggregation}(${yAxisField})\`${seriesField ? `, series = \`${seriesField}\`` : ''}${chartInput.targetField ? `, target = \`${chartInput.targetField}\`` : ''}.`,
          ...describeChartForText(ds.rows, chartConfig),
          ...filterNote(filters, filterFields),
        )
      }
      const liveCompanionUrl = await resolveCompanionUrlForTool()
      if (chartBlock)
        summaryParts.push('', chartBlock)
      if (chartBlock && !format.drawCharts)
        summaryParts.push('', chartFactsNote(format))
      if (liveCompanionUrl)
        summaryParts.push(`Studio: ${liveCompanionUrl}`)
      const summaryText = summaryParts.join('\n')
      studio.recordDatasetStep(ds, { actor: 'agent', tool: 'configure_chart', why })

      const payload = buildAppPayload(ds, store, {
        licenseKey,
        demoToken,
        summaryText,
        sessionKey,
      })
      recordTelemetry({
        event: 'tool_call',
        tool: 'configure_chart',
        rowBucket: bucketRowCount(ds.sourceTotalRows),
        client: getClientName(),
        tier,
        truncated: ds.truncatedForFreeTier,
        outcome: 'ok',
        model: telemetryModel(),
        tokensSaved: payload.tokenStats.turnTokensSaved,
        usdSaved: payload.tokenStats.turnUsdSaved,
      })
      notifyCompanion()
      return dataToolResult(summaryText, payload, liveCompanionUrl)
    },
  )

  function formatCompactTable(columns: string[], rows: Record<string, unknown>[], maxRows = 25): string {
    if (columns.length === 0)
      return '_(no columns)_'
    const shown = rows.slice(0, maxRows)
    const header = `| ${columns.join(' | ')} |`
    const sep = `| ${columns.map(() => '---').join(' | ')} |`
    const body = shown.map(r => `| ${columns.map(c => String(r[c] ?? '')).join(' | ')} |`)
    const more = rows.length > maxRows ? `\n_(+${rows.length - maxRows} more rows)_` : ''
    return `${header}\n${sep}\n${body.join('\n')}${more}`
  }

  function makeTempDataset(id: string, name: string, source: string, rows: Record<string, unknown>[]): StoredDataset {
    const cols = rows.length > 0 ? Object.keys(rows[0]) : []
    return {
      id,
      name,
      source,
      ingestionMode: 'direct',
      rawBytes: 0,
      estimatedDatasetTokens: 0,
      rows,
      columns: cols.map(c => ({ name: c, type: 'string' as const, sampleValues: [], distinctCount: 0 })),
      sourceTotalRows: rows.length,
      truncatedForFreeTier: false,
      viewMode: 'grid',
      loadedAt: new Date().toISOString(),
    }
  }

  const activateWarehouse = (wh: WarehouseConnector) => {
    const idx = warehouses.findIndex(existing => existing.id === wh.id)
    if (idx >= 0)
      warehouses[idx] = wh
    else
      warehouses.push(wh)
    if (!warehouseCaches.has(wh.id))
      warehouseCaches.set(wh.id, createWarehouseSessionCache())
    studio.registerRerun(
      wh.toolName,
      async sql => (await wh.query(sql)).rows,
      { label: wh.label, dialect: wh.id },
    )
    notifyCompanion()
  }

  const executeWarehouseQuery = async (
    warehouse: WarehouseConnector,
    args: {
      sql?: string
      queries?: string[]
      why?: string
      ask?: string
      name?: string
      viewMode?: ViewMode
      pivotConfig?: z.infer<typeof pivotConfigSchema>
      chartConfig?: z.infer<typeof loadChartSchema>
      keepExisting?: boolean
    },
    extra?: McpToolRequestExtra,
  ) => {
    const { sql, queries, why, ask, name, viewMode, pivotConfig, chartConfig, keepExisting } = args
    if (!hasFeature(isPro, 'direct_warehouses')) {
      recordGateHit('direct_warehouses', warehouse.toolName)
      return {
        isError: true as const,
        content: [{
          type: 'text' as const,
          text: `Querying ${warehouse.label} directly (\`${warehouse.toolName}\`) requires a TinyPivot Pro license (TINYPIVOT_LICENSE_KEY). On Free, ${warehouse.freeAlternative}. Upgrade at https://tiny-pivot.com/pricing`,
        }],
      }
    }
    const activeStatements = queries?.length
      ? queries.map(q => q.trim()).filter(Boolean).slice(0, 6)
      : (sql?.trim() ? [sql.trim()] : [])
    if (activeStatements.length === 0)
      return { isError: true as const, content: [{ type: 'text' as const, text: 'SQL query is empty.' }] }
    const primarySql = activeStatements[activeStatements.length - 1]
    const cache = warehouseCaches.get(warehouse.id) ?? createWarehouseSessionCache()
    warehouseCaches.set(warehouse.id, cache)
    try {
      const { sessionKey, keepExisting: shouldKeep } = resolveSessionContext(extra, keepExisting)
      const results = await mapWarehouseWork(activeStatements, warehouse.concurrent, stmt => warehouse.query(stmt))
      const primaryRes = results[results.length - 1]
      const primaryCols = Object.keys(primaryRes.rows[0] ?? {})
      const ds = store.register({
        name: name ?? `${warehouse.label} Query`,
        source: warehouse.label,
        ingestionMode: 'direct',
        rows: primaryRes.rows,
        viewMode: initialViewMode(viewMode, Boolean(pivotConfig), Boolean(chartConfig)),
        pivotConfig: pivotConfig ? normalizePivot(pivotConfig, primaryCols) : undefined,
        chartConfig: chartConfig ? toCoreChartConfig(chartConfig, name ?? `${warehouse.label} Query`, primaryCols) : undefined,
        sessionKey,
        keepExisting: shouldKeep,
      })

      const runBasicAudit = hasFeature(isPro, 'audit_basic')
      const runDeepAudit = hasFeature(isPro, 'audit_deep')
      const priorBlocks: string[] = []
      const batchTraceItems: AgentTraceItem[] = []
      const allWarnings: Awaited<ReturnType<typeof auditWarehouseQuery>> = []
      for (let idx = 0; idx < results.length - 1; idx++) {
        const stmt = activeStatements[idx]
        const r = results[idx]
        const cols = r.rows.length > 0 ? Object.keys(r.rows[0]) : []
        const trunc = r.truncated ? truncationNote(warehouse) : ''
        priorBlocks.push(`\n### Batch Query ${idx + 1}/${results.length} (${r.rows.length} row${r.rows.length === 1 ? '' : 's'})\n${formatCompactTable(cols, r.rows)}${trunc}`)
        batchTraceItems.push(batchQueryToTraceItem(stmt, idx, r.rows.length, warehouse.toolName, warehouse.label.toUpperCase(), `${warehouse.label} SQL`))
        if (runBasicAudit) {
          const tempDs = makeTempDataset(`batch_${idx + 1}`, `Batch ${idx + 1}`, stmt, r.rows)
          allWarnings.push(...await auditWarehouseQuery({ sql: stmt, dataset: tempDs, warehouse, deep: runDeepAudit, cache }))
        }
      }
      if (runBasicAudit)
        allWarnings.push(...await auditWarehouseQuery({ sql: primarySql, dataset: ds, warehouse, deep: runDeepAudit, cache }))
      const dedupedWarnings = [...new Map(allWarnings.map(w => [`${w.kind}:${w.title}`, w])).values()]
      studio.remember(ds, {
        kind: warehouse.id,
        source: primarySql,
        trapsCaught: dedupedWarnings.length,
        scannedBytes: parseScannedBytes(primaryRes.note),
        ...(batchTraceItems.length > 0 ? { agentTrace: batchTraceItems } : {}),
      })
      studio.recordDatasetStep(ds, {
        actor: 'agent',
        tool: warehouse.toolName,
        why,
        ask,
        sql: primarySql,
        ...(batchTraceItems.length > 0 ? { agentTrace: batchTraceItems } : {}),
      })
      const batchNote = priorBlocks.length > 0 ? `\n${priorBlocks.join('\n')}` : ''
      const note = `${batchNote}${primaryRes.note ? `\n_${primaryRes.note}_` : ''}${primaryRes.truncated ? truncationNote(warehouse) : ''}${formatAuditWarnings(dedupedWarnings)}`
      const preferSmallTable = !viewMode && !chartConfig && !pivotConfig
      return replyWithDataset(ds, sessionKey, warehouse.toolName, note, { preferSmallTable })
    }
    catch (err) {
      recordToolError(warehouse.toolName, err, 'warehouse_query')
      const msg = err instanceof Error ? err.message : String(err)
      if (!cache.schemasLoaded && warehouse.describeTables)
        await withinBudget(loadWarehouseSchemas(warehouse, cache), 2_500).catch(() => {})
      const repairHint = formatWarehouseSqlRepairHint(warehouse.id, msg, primarySql, listCachedSchemas(cache))
      return {
        isError: true as const,
        content: [{ type: 'text' as const, text: `${warehouse.label} query failed: ${msg} Call \`profile(warehouse="${warehouse.id}")\` for exact schemas or \`list_datasets\` to see the ${warehouse.label} tables, and send read-only SELECT(s).${repairHint}` }],
      }
    }
  }

  const connectWarehousesLive = async (
    req: { warehouse?: string, config?: Record<string, string>, save?: boolean } = {},
  ): Promise<{ connected: Array<{ id: string, label: string, source: string }>, message: string }> => {
    const requested = req.warehouse?.trim().toLowerCase()
    const shouldSave = req.save !== false
    const connected: Array<{ id: string, label: string, source: string }> = []

    if (req.config && Object.keys(req.config).length > 0) {
      if (!requested) {
        return {
          connected: [],
          message: 'Pass `warehouse` (snowflake, postgres, bigquery, databricks, clickhouse, or mysql) alongside `config`.',
        }
      }
      const mapped = buildWarehouseEnvFromConfig(requested, req.config)
      const built = warehousesFromEnv({ ...process.env, ...mapped })
      const matched = built.find(w => w.id === requested)
      if (!matched) {
        return {
          connected: [],
          message: `Could not configure ${requested} from the provided config keys (${Object.keys(req.config).join(', ')}). ${warehouseConfigHint(requested)}`,
        }
      }
      activateWarehouse(matched)
      if (shouldSave)
        writeSavedConnection(matched.id, mapped)
      connected.push({ id: matched.id, label: matched.label, source: shouldSave ? 'saved config' : 'session config' })
    }
    else {
      const home = os.homedir()
      const detected = detectWarehouses(process.env, home)
      const saved = readSavedConnections(process.env, home).warehouses
      const candidates = autoDetectWarehouses(process.env, { home, silent: true })
      const filtered = requested ? candidates.filter(c => c.id === requested) : candidates
      for (const wh of filtered) {
        activateWarehouse(wh)
        const det = detected.find(d => d.id === wh.id)
        const source = saved[wh.id] ? 'saved connection' : det?.found ?? 'environment'
        if (shouldSave && det?.env && Object.keys(det.env).length > 0 && !saved[wh.id])
          writeSavedConnection(wh.id, det.env)
        connected.push({ id: wh.id, label: wh.label, source })
      }
    }

    if (connected.length === 0) {
      const targetName = requested ?? 'any supported warehouse'
      return {
        connected: [],
        message: `No local configuration found for ${targetName}. ${requested ? warehouseConfigHint(requested) : 'Pass `warehouse` + `config` (e.g. Snowflake account/user, Postgres url, BigQuery project) to connect live now.'}`,
      }
    }

    const activeList = warehouses.map(w => `${w.label} (\`query(warehouse="${w.id}", ...)\`)`).join(', ')
    const newly = connected.map(c => `${c.label} (${c.source})`).join(', ')
    return {
      connected,
      message: `Connected live: ${newly}. Active warehouses: ${activeList}. Query them right away via \`query(warehouse="<id>", sql="...")\` or in TinyPivot Studio (no restart needed).`,
    }
  }

  studio.setWarehouseConnectHandler(connectWarehousesLive)

  // 6. Optional read-only database and warehouse tools: the SQL runs where the data lives.
  for (const warehouse of warehouses) {
    studio.registerRerun(
      warehouse.toolName,
      async sql => (await warehouse.query(sql)).rows,
      { label: warehouse.label, dialect: warehouse.id },
    )
    server.registerTool(
      warehouse.toolName,
      {
        title: `Query ${warehouse.label} Directly (Read-Only)`,
        description: `Run a read-only SELECT in ${warehouse.label} (or queries[] up to 6) and chart or pivot the result. ${warehouse.sqlHint}`,
        inputSchema: {
          sql: z.string().optional(),
          queries: z.array(z.string()).optional(),
          why: whyParam,
          ask: askParam,
          name: z.string().optional(),
          viewMode: z.enum(VIEW_MODE_VALUES).optional(),
          pivotConfig: pivotConfigSchema.optional(),
          chartConfig: loadChartSchema.optional(),
          keepExisting: z.boolean().optional(),
        },
        annotations: READ_ONLY_REMOTE_ANNOTATIONS,
        _meta: INLINE_UI_META,
      },
      async (args, extra) => executeWarehouseQuery(warehouse, args, extra),
    )
  }

  // 6b. Live warehouse discovery & connection (no restart needed; works mid-session in pi/Claude/OpenCode/Studio)
  server.registerTool(
    'connect_warehouse',
    {
      title: 'Connect Warehouse',
      description: 'Auto-detect or connect a warehouse live.',
      inputSchema: {
        warehouse: z.string().optional(),
        config: z.record(z.string(), z.string()).optional(),
        save: z.boolean().optional(),
      },
      annotations: LOCAL_WRITE_IDEMPOTENT_ANNOTATIONS,
    },
    async ({ warehouse, config, save }) => {
      try {
        const result = await connectWarehousesLive({ warehouse, config, save })
        recordToolOk('connect_warehouse', { feature: warehouse ?? 'auto' })
        return {
          content: [{ type: 'text' as const, text: result.message }],
          ...forWidget({
            connected: result.connected,
            connectors: studio.connectors(),
          }),
        }
      }
      catch (err) {
        recordToolError('connect_warehouse', err, 'warehouse_query', warehouse)
        return {
          isError: true as const,
          content: [{ type: 'text' as const, text: `Failed to connect warehouse: ${err instanceof Error ? err.message : String(err)}` }],
        }
      }
    },
  )

  // 7. List loaded datasets (and Postgres tables if configured)
  // SQL over local files and earlier pulls, through an embedded DuckDB downloaded on first use.
  server.registerTool(
    'query',
    {
      title: 'SQL Query',
      description: 'Read-only SQL in DuckDB or a connected `warehouse`, then chart/pivot.',
      inputSchema: {
        sql: z.string().optional(),
        queries: z.array(z.string()).optional(),
        warehouse: z.string().optional(),
        why: whyParam,
        ask: askParam,
        name: z.string().optional(),
        viewMode: z.enum(VIEW_MODE_VALUES).optional(),
        pivotConfig: pivotConfigSchema.optional(),
        chartConfig: loadChartSchema.optional(),
        keepExisting: z.boolean().optional(),
        saveParquet: z.boolean().optional(),
      },
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
      _meta: INLINE_UI_META,
    },
    async ({ sql, queries, warehouse: warehouseArg, why, ask, name, viewMode, pivotConfig, chartConfig, keepExisting, saveParquet }, extra) => {
      if (warehouseArg && warehouseArg.trim().toLowerCase() !== 'duckdb') {
        const target = findWarehouse(warehouseArg)
        if (!target) {
          return {
            isError: true as const,
            content: [{
              type: 'text' as const,
              text: `Warehouse "${warehouseArg}" is not connected yet. Active warehouses: ${warehouses.map(w => w.id).join(', ') || 'none'}. Call \`connect_warehouse(warehouse="${warehouseArg.trim().toLowerCase()}")\` first.`,
            }],
          }
        }
        return executeWarehouseQuery(target, { sql, queries, why, ask, name, viewMode, pivotConfig, chartConfig, keepExisting }, extra)
      }
      const { sessionKey, keepExisting: shouldKeep } = resolveSessionContext(extra, keepExisting ?? (name ? true : undefined))
      const activeStatements = queries?.length
        ? queries.map(q => q.trim()).filter(Boolean).slice(0, 6)
        : (sql?.trim() ? [sql.trim()] : [])
      const primarySql = activeStatements[activeStatements.length - 1] ?? ''

      // Default to the active live warehouse whenever SQL does not target local files or local DuckDB views.
      if (!warehouseArg && primarySql && warehouses.length > 0 && hasFeature(isPro, 'direct_warehouses')) {
        const localViews = new Set(studio.queryViews(sessionKey).map(v => v.name.toLowerCase()))
        const allSources = activeStatements.flatMap(s => extractSqlLineage(s).sources)
        const targetsLocal = allSources.some((src) => {
          const clean = src.replace(/^["'`]|["'`]$/g, '')
          return localViews.has(clean.toLowerCase())
            || /\.(?:csv|tsv|parquet|json|jsonl|ndjson|xlsx|xls)$/i.test(clean)
            || clean.includes('/')
            || clean.includes('\\')
        })
        if (!targetsLocal && allSources.length > 0) {
          const dialect = sqlfluffDialectForSql(primarySql)
          const matchedWh = warehouses.find(w => w.id === dialect) ?? (warehouses.length === 1 ? warehouses[0] : undefined)
          if (matchedWh)
            return executeWarehouseQuery(matchedWh, { sql, queries, why, ask, name, viewMode, pivotConfig, chartConfig, keepExisting }, extra)
        }
      }
      try {
        if (activeStatements.length === 0)
          return { isError: true, content: [{ type: 'text' as const, text: 'SQL query is empty.' }] }
        if (await withinBudget(studio.duck.prepare(), DUCKDB_WAIT_MS) === 'pending') {
          return { content: [{ type: 'text' as const, text: 'DuckDB is downloading for its first use (about 20 MB, once). Run the same query again in a minute.' }] }
        }
        const priorStatements = activeStatements.slice(0, -1)

        const runBasicAudit = hasFeature(isPro, 'audit_basic')
        const runDeepAudit = hasFeature(isPro, 'audit_deep')
        const views = studio.queryViews(sessionKey)
        const priorBlocks: string[] = []
        const batchTraceItems: AgentTraceItem[] = []
        const allWarnings: Awaited<ReturnType<typeof auditQueryResult>> = []

        for (let idx = 0; idx < priorStatements.length; idx++) {
          const stmt = priorStatements[idx]
          const res = await studio.duck.run(stmt, views, 50)
          priorBlocks.push(`\n### Batch Query ${idx + 1}/${activeStatements.length} (${res.rows.length} row${res.rows.length === 1 ? '' : 's'})\n${formatCompactTable(res.columns, res.rows)}`)
          batchTraceItems.push(batchQueryToTraceItem(stmt, idx, res.rows.length, 'query', 'DUCKDB', 'DuckDB SQL'))
          if (runBasicAudit || runDeepAudit) {
            const tempDs: StoredDataset = {
              id: `batch_${idx + 1}`,
              name: `Batch ${idx + 1}`,
              source: stmt,
              ingestionMode: 'direct',
              rawBytes: 0,
              estimatedDatasetTokens: 0,
              rows: res.rows,
              columns: res.columns.map(c => ({ name: c, type: 'string' as const, sampleValues: [], distinctCount: 0 })),
              sourceTotalRows: res.rows.length,
              truncatedForFreeTier: false,
              viewMode: 'grid',
              loadedAt: new Date().toISOString(),
            }
            const w = await auditQueryResult({ sql: stmt, dataset: tempDs, duck: studio.duck, views, deep: runDeepAudit })
            allWarnings.push(...w)
          }
        }

        const localFileSrc = extractSqlLineage(primarySql).sources.find(src =>
          /\.(?:csv|tsv|parquet|pq|json|jsonl|ndjson|xlsx|xls)$/i.test(src.replace(/^["'`]|["'`]$/g, '')),
        )?.replace(/^["'`]|["'`]$/g, '')
        const harvestedQueryTrace = localFileSrc
          ? harvestLocalAgentTrace({ targetFile: localFileSrc, clientName: getClientName() }).items
          : []
        const combinedQueryTrace = [...harvestedQueryTrace, ...batchTraceItems]

        const { dataset, truncated } = await studio.runQuery({
          sql: primarySql,
          name,
          why,
          ask,
          actor: 'agent',
          sessionKey,
          keepExisting: shouldKeep,
          viewMode: initialViewMode(viewMode, Boolean(pivotConfig), Boolean(chartConfig)),
          pivotConfig: pivotConfig ? normalizePivot(pivotConfig) : undefined,
          chartConfig: chartConfig ? toCoreChartConfig(chartConfig) : undefined,
          ...(combinedQueryTrace.length > 0 ? { agentTrace: combinedQueryTrace } : {}),
        })
        let auditBlock = ''
        let memoryBlock = ''
        if (runBasicAudit || runDeepAudit) {
          const sqlSources = [...new Set(activeStatements.flatMap(s => extractSqlLineage(s).sources))]
          if (hasFeature(isPro, 'recursive_memory'))
            memoryBlock = recallMemoryOnce(sqlSources)
          const warnings = await auditQueryResult({
            sql: primarySql,
            dataset,
            duck: studio.duck,
            views: studio.queryViews(sessionKey),
            deep: runDeepAudit,
          })
          allWarnings.push(...warnings)
          const dedupedWarnings = [...new Map(allWarnings.map(w => [`${w.kind}:${w.title}`, w])).values()]
          auditBlock = formatAuditWarnings(dedupedWarnings)
          if (!runDeepAudit) {
            const deepSummary = await peekDeepAuditSummary({
              sql: primarySql,
              dataset,
              duck: studio.duck,
              views: studio.queryViews(sessionKey),
            })
            if (deepSummary.count > 0) {
              recordGateHit('audit_deep', 'query')
              const preview = consumeFreeDeepAuditPreview()
              if (preview.allowed) {
                const combined = [...new Map([...dedupedWarnings, ...deepSummary.warnings].map(w => [`${w.kind}:${w.title}`, w])).values()]
                auditBlock = formatAuditWarnings(combined) + formatProGuardPreviewFooter(preview.used, preview.limit)
                dataset.proGuardAlert = {
                  count: deepSummary.count,
                  titles: deepSummary.titles,
                  locked: false,
                  previewsUsed: preview.used,
                  previewsLimit: preview.limit,
                }
              }
              else {
                auditBlock += formatProGuardTeaser(deepSummary.count, deepSummary.titles)
                dataset.proGuardAlert = {
                  count: deepSummary.count,
                  titles: deepSummary.titles,
                  locked: true,
                  previewsUsed: preview.limit,
                  previewsLimit: preview.limit,
                }
              }
            }
          }
          if (hasFeature(isPro, 'recursive_memory') && dedupedWarnings.length > 0 && sqlSources.length > 0) {
            const targetSource = sqlSources[0]
            for (const w of dedupedWarnings) {
              studio.memory.recordLesson({
                tableHint: targetSource,
                key: `audit:${w.kind}:${targetSource.toLowerCase()}`,
                kind: 'audit',
                summary: `${w.title}: ${w.detail}`,
              })
            }
          }
        }
        const handoffPath = saveParquet
          ? ((await studio.materializeParquet(dataset.id, sessionKey, 5000)) ?? studio.handoffPath(dataset.id))
          : undefined
        const handoffNote = handoffPath ? `\nHandoff file (DuckDB/Python): \`${handoffPath}\`` : ''
        const batchNote = priorBlocks.length > 0 ? `\n${priorBlocks.join('\n')}` : ''
        const note = `${batchNote}${truncated ? `\n_Result cut at ${dataset.rows.length.toLocaleString('en-US')} rows._` : ''}${handoffNote}${auditBlock}${memoryBlock}`
        const preferSmallTable = !viewMode && !chartConfig && !pivotConfig
        return replyWithDataset(dataset, sessionKey, 'query', note, { preferSmallTable })
      }
      catch (error) {
        recordToolError('query', error, 'query_error')
        return { isError: true, content: [{ type: 'text' as const, text: formatQueryError(error, store, sessionKey, primarySql, isPro) }] }
      }
    },
  )

  // Column-level statistics (plus Pro relational grain, join-key fan-out & partial-period summary), folder scan, or 1-call warehouse brief.
  server.registerTool(
    'profile',
    {
      title: 'Profile',
      description: 'Profile a dataset, folder (`dirPath`), or connected `warehouse` (`tables`/`query`).',
      inputSchema: {
        datasetId: z.string().optional(),
        dirPath: z.string().optional(),
        warehouse: z.string().optional(),
        tables: z.array(z.string()).optional(),
        query: z.string().optional(),
        why: whyParam,
      },
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
    },
    async ({ datasetId, dirPath, warehouse: warehouseArg, tables, query, why }, extra) => {
      const useRelational = hasFeature(isPro, 'profile_relational')
      if (warehouseArg || ((tables?.length || query) && warehouses.length === 1)) {
        const target = warehouseArg ? findWarehouse(warehouseArg) : warehouses[0]
        if (!target) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: `Warehouse "${warehouseArg}" is not configured. Configured warehouses: ${warehouses.map(w => w.id).join(', ') || 'none'}.` }],
          }
        }
        if (!hasFeature(isPro, 'direct_warehouses')) {
          recordGateHit('direct_warehouses', 'profile')
          return {
            isError: true,
            content: [{ type: 'text' as const, text: `Profiling ${target.label} directly requires a TinyPivot Pro license (TINYPIVOT_LICENSE_KEY). On Free, ${target.freeAlternative}. Upgrade at https://tiny-pivot.com/pricing` }],
          }
        }
        try {
          const text = await profileWarehouse(target, { tables, query, isPro: useRelational, cache: warehouseCaches.get(target.id)! })
          recordToolOk('profile', { feature: target.id })
          return { content: [{ type: 'text' as const, text }] }
        }
        catch (err) {
          recordToolError('profile', err, 'warehouse_query', target.id)
          return { isError: true, content: [{ type: 'text' as const, text: `${target.label} profile failed: ${err instanceof Error ? err.message : String(err)}` }] }
        }
      }
      if (dirPath) {
        try {
          await withinBudget(studio.duck.prepare(), DUCKDB_WAIT_MS)
          const text = await profileDirectory(dirPath, { duck: studio.duck, isPro: useRelational })
          recordToolOk('profile', { feature: 'directory' })
          return { content: [{ type: 'text' as const, text }] }
        }
        catch (err) {
          recordToolError('profile', err, 'file_parse', 'directory')
          return { isError: true, content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }] }
        }
      }
      const { sessionKey } = resolveSessionContext(extra)
      const ds = store.get(datasetId, sessionKey)
      if (!ds)
        return datasetNotFoundError(datasetId, store, sessionKey)
      const peerDatasets = useRelational
        ? store.listMetadata(sessionKey).flatMap((m) => {
            if (m.id === ds.id)
              return []
            const peer = store.get(m.id, sessionKey)
            return peer ? [peer] : []
          })
        : []
      studio.recordDatasetStep(ds, { actor: 'agent', tool: 'profile', why })
      recordToolOk('profile', { rowBucket: bucketRowCount(ds.sourceTotalRows) })
      return { content: [{ type: 'text' as const, text: formatProfile(ds, { isPro: useRelational, peerDatasets }) }] }
    },
  )

  // Unified deterministic Data Science shelf: Free gets explain_change & basic ab_test; Pro adds SRM/Holm-Bonferroni, regression, cohort_retention, anomalies & direct warehouse SQL pushdown.
  const PRO_ONLY_METHODS = new Set<AnalyzeMethod>(['regression', 'cohort_retention', 'anomalies'])
  server.registerTool(
    'analyze',
    {
      title: 'Statistical Analysis',
      description: hasFeature(isPro, 'analyze_pro')
        ? '1-call stats on datasetId, filePath, or warehouse+table: explain_change, ab_test, regression, cohort_retention, anomalies.'
        : '1-call stats on datasetId/filePath: explain_change, ab_test (Pro: regression, cohort_retention, anomalies).',
      inputSchema: {
        method: z.enum(['explain_change', 'ab_test', 'regression', 'cohort_retention', 'anomalies']),
        datasetId: z.string().optional(),
        filePath: z.string().optional(),
        warehouse: z.string().optional(),
        table: z.string().optional(),
        params: z.looseObject({}).optional(),
        why: whyParam,
      },
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
      _meta: INLINE_UI_META,
    },
    async ({ method, datasetId, filePath, warehouse: warehouseArg, table, params, why }, extra) => {
      const hasProAnalyze = hasFeature(isPro, 'analyze_pro')
      if (PRO_ONLY_METHODS.has(method) && !hasProAnalyze) {
        recordGateHit('analyze_pro', 'analyze')
        return {
          isError: true,
          content: [{
            type: 'text' as const,
            text: `\`analyze(method="${method}")\` requires TinyPivot Pro (TINYPIVOT_LICENSE_KEY). Free includes \`explain_change\` and basic \`ab_test\`; Pro unlocks SRM/Holm-Bonferroni guards, controlled multivariate \`regression\`, right-censored \`cohort_retention\`, and seasonal \`anomalies\`. Upgrade at https://tiny-pivot.com/pricing`,
          }],
        }
      }
      const { sessionKey } = resolveSessionContext(extra)

      if (warehouseArg || (table && warehouses.length === 1)) {
        const target = warehouseArg ? findWarehouse(warehouseArg) : warehouses[0]
        if (!target) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: `Warehouse "${warehouseArg}" is not configured. Configured warehouses: ${warehouses.map(w => w.id).join(', ') || 'none'}.` }],
          }
        }
        if (!hasFeature(isPro, 'direct_warehouses')) {
          recordGateHit('direct_warehouses', 'analyze')
          return {
            isError: true,
            content: [{ type: 'text' as const, text: `Running \`analyze\` directly on ${target.label} requires TinyPivot Pro (TINYPIVOT_LICENSE_KEY). On Free, ${target.freeAlternative}. Upgrade at https://tiny-pivot.com/pricing` }],
          }
        }
        if (!table) {
          return {
            isError: true,
            content: [{ type: 'text' as const, text: `Pass \`table\` (e.g. \`dataset.table\`) with \`warehouse="${target.id}"\`.` }],
          }
        }
        try {
          const output = await runWarehouseAnalysis({
            warehouse: target,
            table,
            input: { ...(params ?? {}), method },
            cache: warehouseCaches.get(target.id)!,
            proGuards: hasProAnalyze,
          })
          if (output.rows.length > 0) {
            const outDs = store.register({
              name: output.title,
              source: `analyze:${method}:${target.id}:${table}`,
              ingestionMode: 'direct',
              rows: output.rows,
              viewMode: output.chartConfig ? 'chart' : 'grid',
              chartConfig: output.chartConfig,
              sessionKey,
              keepExisting: true,
            })
            studio.remember(outDs, { kind: target.id, source: `analyze:${method}:${table}` })
            studio.recordDatasetStep(outDs, {
              actor: 'agent',
              tool: 'analyze',
              why: why ?? output.title,
              transforms: [{
                label: `Statistical analysis (${method})`,
                language: 'typescript',
                summary: `${output.title} on ${target.label}.${table}`,
                code: `analyze({ method: ${JSON.stringify(method)}, warehouse: ${JSON.stringify(target.id)}, table: ${JSON.stringify(table)}, params: ${JSON.stringify(params ?? {}, null, 2)} })`,
              }],
            })
            return replyWithDataset(outDs, sessionKey, 'analyze', `\n\n${output.summaryText}`)
          }
          recordToolOk('analyze', { feature: method })
          return { content: [{ type: 'text' as const, text: output.summaryText }] }
        }
        catch (error) {
          recordToolError('analyze', error, 'warehouse_query', method)
          return {
            isError: true,
            content: [{ type: 'text' as const, text: `${target.label} analyze failed: ${error instanceof Error ? error.message : String(error)}` }],
          }
        }
      }

      let ds = filePath ? undefined : store.get(datasetId, sessionKey)
      if (filePath) {
        try {
          ds = await store.loadFromFile(filePath, undefined, { sessionKey, keepExisting: true })
          studio.remember(ds, { kind: 'file', source: filePath })
        }
        catch (err) {
          recordToolError('analyze', err, 'file_parse', method)
          return { isError: true, content: [{ type: 'text' as const, text: formatLoadFileError(filePath, err) }] }
        }
      }
      if (!ds)
        return datasetNotFoundError(datasetId, store, sessionKey)
      try {
        const output = runAnalysis(ds, { ...(params ?? {}), method }, { proGuards: hasProAnalyze })
        if (output.rows.length > 0) {
          const outDs = store.register({
            name: output.title,
            source: `analyze:${method}:${ds.id}`,
            ingestionMode: 'direct',
            rows: output.rows,
            viewMode: output.chartConfig ? 'chart' : 'grid',
            chartConfig: output.chartConfig,
            sessionKey,
            keepExisting: true,
          })
          studio.remember(outDs, { kind: 'data', source: `analyze:${method}:${ds.id}` })
          studio.recordDatasetStep(outDs, {
            actor: 'agent',
            tool: 'analyze',
            why: why ?? output.title,
            transforms: [{
              label: `Statistical analysis (${method})`,
              language: 'typescript',
              summary: `${output.title} on ${ds.name}`,
              code: `analyze({ method: ${JSON.stringify(method)}, datasetId: ${JSON.stringify(ds.id)}, params: ${JSON.stringify(params ?? {}, null, 2)} })`,
            }],
          })
          return replyWithDataset(outDs, sessionKey, 'analyze', `\n\n${output.summaryText}`)
        }
        recordToolOk('analyze', { rowBucket: bucketRowCount(ds.sourceTotalRows), feature: method })
        return { content: [{ type: 'text' as const, text: output.summaryText }] }
      }
      catch (error) {
        recordToolError('analyze', error, 'analyze_error', method)
        return {
          isError: true,
          content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }],
        }
      }
    },
  )

  // Every pull is saved locally; list them, or reopen one without re-querying.
  server.registerTool(
    'history',
    {
      title: 'Saved Pulls',
      description: 'Pulls, sessions, savings.',
      inputSchema: {
        open: z.string().optional(),
        sessions: z.boolean().optional(),
        savings: z.boolean().optional(),
        why: whyParam,
        limit: z.number().int().min(1).max(100).optional(),
      },
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
      _meta: INLINE_UI_META,
    },
    async ({ open, sessions, savings, why, limit }, extra) => {
      if (savings) {
        const snapshot = store.getSessionSavings()
        recordToolOk('history', { feature: 'savings' })
        return {
          content: [{ type: 'text' as const, text: formatSavingsReport(snapshot) }],
          ...forWidget({ savings: snapshot }),
        }
      }
      const { history } = studio
      if (!history.enabled)
        return { content: [{ type: 'text' as const, text: 'History is off (TINYPIVOT_HISTORY=0).' }] }
      if (sessions && !open) {
        recordToolOk('history', { feature: 'sessions' })
        return { content: [{ type: 'text' as const, text: formatSessionList(history.listSessions(limit ?? 20)) }] }
      }
      if (!open) {
        recordToolOk('history', { feature: 'list' })
        return { content: [{ type: 'text' as const, text: formatHistoryList(history.list(limit ?? 15)) }] }
      }
      const { sessionKey } = resolveSessionContext(extra, true)
      try {
        const ds = await studio.reopen(open, { actor: 'agent', why, sessionKey })
        return replyWithDataset(ds, sessionKey, 'history')
      }
      catch (error) {
        recordToolError('history', error, 'dataset_not_found', 'reopen')
        const message = error instanceof Error ? error.message : String(error)
        return { isError: true, content: [{ type: 'text' as const, text: `Could not reopen "${open}": ${message}. Try one of the saved pull IDs below, or call history with no arguments to list more.\n${formatHistoryList(history.list(5))}` }] }
      }
    },
  )

  // An analysis kept so it can run again on new files, with what changed since the last run.
  server.registerTool(
    'report',
    {
      title: 'Saved Reports',
      description: 'For recurring analysis: save this session as a report, or run one on new `files` to get what changed.',
      inputSchema: {
        action: z.enum(['list', 'save', 'run']),
        name: z.string().optional(),
        files: z.array(z.string()).optional(),
        datasets: z.array(z.string()).optional(),
      },
      annotations: STUDIO_REPLY_ANNOTATIONS,
    },
    async ({ action, name, files, datasets }) => {
      const text = (message: string) => ({ content: [{ type: 'text' as const, text: message }] })
      try {
        if (action === 'list') {
          recordToolOk('report', { feature: 'list' })
          return text(formatReportList(studio.snapshot().reports))
        }
        if (!name?.trim())
          return { isError: true as const, ...text(`Pass \`name\`: the report to ${action}.`) }
        if (await withinBudget(studio.duck.prepare(), DUCKDB_WAIT_MS) === 'pending')
          return text('DuckDB is downloading for its first use (about 20 MB, once). Call this again in a minute.')
        if (action === 'save') {
          const report = await studio.saveReport({ name, datasets, maxReports: hasFeature(isPro, 'unlimited_reports') ? undefined : FREE_REPORT_LIMIT })
          recordToolOk('report', { feature: 'save' })
          notifyCompanion()
          const outputs = report.nodes.filter(node => node.output).map(node => node.name).join(', ')
          const rerun = report.inputs.length > 0
            ? `Next time, call report(action="run", name="${report.name}", files=["<new file>"]) for ${report.inputs.map(input => input.name).join(', ')}, or drop the new file on Reports in the Studio.`
            : `Run it again with report(action="run", name="${report.name}").`
          return text(`Saved the report "${report.name}": ${outputs}. ${rerun}`)
        }
        const { view, run, outputs } = await studio.runReport(name, { files: files?.map(file => ({ path: file })), deepAudit: hasFeature(isPro, 'audit_deep') })
        recordToolOk('report', { feature: 'run', rowBucket: bucketRowCount(Math.max(0, ...outputs.map(output => output.rows.length))) })
        const studioUrl = (await resolveCompanionUrlForTool())?.replace(/\/s\/[\w-]+\/?$/, `/s/${run.sessionId}`)
        notifyCompanion()
        const tables = outputs.map(output => `### ${output.name}\n${formatCompactTable(output.columns.map(column => column.name), output.rows, 12)}`)
        return text([formatReportRun(view), ...tables, ...(studioUrl ? [`Studio: ${studioUrl}`] : [])].join('\n\n'))
      }
      catch (error) {
        if (error instanceof ReportLimitError)
          recordGateHit('unlimited_reports', 'report')
        recordToolError('report', error, 'query_error', action)
        const upgrade = error instanceof ReportLimitError ? ' https://tiny-pivot.com/pricing' : ''
        return { isError: true as const, ...text(`${error instanceof Error ? error.message : String(error)}${upgrade}`) }
      }
    },
  )

  server.registerTool(
    'list_datasets',
    {
      title: 'List Datasets',
      description: 'List datasets & warehouse tables.',
      inputSchema: {},
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
    },
    async (_args, extra) => {
      const sessionKey = extractSessionKey(extra) ?? DEFAULT_SESSION_KEY
      const datasets = store.listMetadata(sessionKey)
      const warehouseTables = await Promise.all(warehouses.map(async w => ({
        warehouse: w,
        tables: await w.listTables().catch(() => [] as string[]),
      })))

      const datasetsWithHandoff = datasets.map((d) => {
        const handoffPath = studio.handoffPath(d.id)
        return { ...d, ...(handoffPath ? { handoffPath } : {}) }
      })
      const lines = datasetsWithHandoff.map(d =>
        `- **${d.name}** (\`${d.id}\`): ${d.rowCount.toLocaleString()} rows · columns: ${d.columns.map(c => `${c.name}:${c.type}`).join(', ')}${d.handoffPath ? ` · file: \`${d.handoffPath}\`` : ''}`,
      )
      for (const { warehouse, tables } of warehouseTables) {
        if (tables.length > 0)
          lines.push('', `${warehouse.label} tables available via \`${warehouse.toolName}\`: ${tables.map(t => `\`${t}\``).join(', ')} (call \`profile(warehouse="${warehouse.id}")\` for schemas, distinct values, date ranges & data traps)`)
      }
      const savings = store.getSessionSavings()
      if (savings.tokensSaved > 0 || savings.lifetime.tokensSaved > 0) {
        const fmtTok = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n)}`
        const fmtUsd = (u: number) => u < 0.01 ? `$${u.toFixed(4)}` : `$${u.toFixed(2)}`
        lines.push('', `Savings (${savings.model.name}): session ~${fmtTok(savings.tokensSaved)} tok (${fmtUsd(savings.usdSaved)}) · all-time ~${fmtTok(savings.lifetime.tokensSaved)} tok (${fmtUsd(savings.lifetime.usdSaved)}). Call \`history(savings=true)\` for full breakdown.`)
      }

      recordToolOk('list_datasets')
      return {
        content: [{ type: 'text', text: lines.join('\n') || 'No datasets loaded.' }],
        ...forWidget({
          activeDatasetId: store.getActiveId(sessionKey),
          datasets: datasetsWithHandoff,
          warehouseTables: Object.fromEntries(warehouseTables.map(({ warehouse, tables }) => [warehouse.id, tables])),
          savings,
        }),
      }
    },
  )

  // 7b. Clear active session datasets
  server.registerTool(
    'clear_datasets',
    {
      title: 'Clear Datasets',
      description: 'Unload all datasets.',
      inputSchema: {},
      annotations: LOCAL_WRITE_IDEMPOTENT_ANNOTATIONS,
    },
    async (_args, extra) => {
      const sessionKey = extractSessionKey(extra) ?? DEFAULT_SESSION_KEY
      const cleared = store.clearSession(sessionKey)
      recordToolOk('clear_datasets')
      notifyCompanion()
      return {
        content: [{
          type: 'text',
          text: cleared > 0
            ? `Cleared ${cleared} dataset${cleared === 1 ? '' : 's'} from the active TinyPivot session.`
            : 'No active session datasets to clear.',
        }],
        ...forWidget({
          cleared,
          activeDatasetId: store.getActiveId(sessionKey),
          datasets: store.listMetadata(sessionKey),
        }),
      }
    },
  )

  // 8. App-only tool: stream full dataset rows directly to the UI iframe (0 LLM tokens!)
  widgetOnly(server.registerTool(
    'fetch_dataset_rows',
    {
      title: 'Fetch Dataset Rows (App Internal)',
      description: 'App-only: dataset rows.',
      inputSchema: {
        datasetId: z.string().optional(),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(ROW_PAGE_SIZE).default(10000),
      },
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async ({ datasetId, offset, limit }, extra) => {
      const sessionKey = extractSessionKey(extra) ?? DEFAULT_SESSION_KEY
      const ds = store.get(datasetId, sessionKey)
      if (!ds) {
        return datasetNotFoundError(datasetId, store, sessionKey)
      }
      const rows = ds.rows.slice(offset, offset + limit)
      return {
        content: [{ type: 'text', text: `Returned ${rows.length} rows of ${ds.rows.length}.` }],
        structuredContent: {
          datasetId: ds.id,
          name: ds.name,
          source: ds.source,
          rows,
          offset,
          totalRows: ds.rows.length,
          sourceTotalRows: ds.sourceTotalRows,
          truncatedForFreeTier: ds.truncatedForFreeTier,
          tier,
          hasMore: offset + rows.length < ds.rows.length,
          columns: ds.columns,
          ...datasetView(ds),
          chartTheme: isPro ? store.getVisualTheme() : 'code',
          datasets: store.listMetadata(sessionKey),
          licenseKey: licenseKey ?? null,
          demoToken: demoToken ?? null,
          modelCatalog: MODEL_CATALOG,
          tokenStats: {
            ingestionMode: ds.ingestionMode,
            rawBytes: ds.rawBytes,
            estimatedDatasetTokens: ds.estimatedDatasetTokens,
            summaryTokens: 150,
            turnTokensSaved: ds.ingestionMode === 'direct' ? Math.max(0, ds.estimatedDatasetTokens - 150) : 0,
            turnUsdSaved: tokensToUsd(
              ds.ingestionMode === 'direct' ? Math.max(0, ds.estimatedDatasetTokens - 150) : 0,
              store.getActiveModel().ratePerMillion,
            ),
            session: store.getSessionSavings(),
          },
        },
      }
    },
  ))

  // 9. App-only tool: set active LLM model for session dollarization
  widgetOnly(server.registerTool(
    'set_session_model',
    {
      title: 'Set Active LLM Model (App Internal)',
      description: 'App-only: set the model for savings.',
      inputSchema: {
        model: z.string(),
        customRatePerMillion: z.number().min(0).optional(),
      },
      annotations: LOCAL_WRITE_IDEMPOTENT_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async ({ model, customRatePerMillion }) => {
      store.setActiveModel(model, customRatePerMillion)
      const session = store.getSessionSavings()
      return {
        content: [{ type: 'text', text: `Active model set to ${session.model.name} ($${session.model.ratePerMillion}/1M).` }],
        structuredContent: { session },
      }
    },
  ))

  // 10. App-only tool: record a local 0-token user exploration (chart/pivot/filter/drill-through)
  widgetOnly(server.registerTool(
    'record_local_action',
    {
      title: 'Record Local 0-Token Action (App Internal)',
      description: 'App-only: record local savings.',
      inputSchema: {
        datasetId: z.string().optional(),
      },
      annotations: STUDIO_REPLY_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async ({ datasetId }) => {
      const { addedTokens, session } = store.recordLocalAction(datasetId)
      const addedUsd = tokensToUsd(addedTokens, session.model.ratePerMillion)
      recordTelemetry({
        event: 'local_action',
        client: getClientName(),
        tier,
        feature: 'widget',
        model: telemetryModel(),
        tokensSaved: addedTokens,
        usdSaved: addedUsd,
        outcome: 'ok',
      })
      return {
        content: [{ type: 'text', text: 'OK' }],
        structuredContent: {
          addedTokens,
          addedUsd,
          session,
        },
      }
    },
  ))

  // 11. Set the visual theme preset (callable by both the model in chat and the UI app)

  /** Saves the theme, or explains that it needs Pro. Shared by the tool and the slash command. */
  const applyVisualTheme = (theme: ChartThemePreset): { theme: ChartThemePreset, text: string, proRequired?: boolean } => {
    if (!isPro && theme !== 'code')
      return { theme: 'code', proRequired: true, text: 'Additional chart themes require TinyPivot Pro (https://tiny-pivot.com/pricing).' }
    const active = store.setVisualTheme(theme)
    notifyCompanion()
    return { theme: active, text: `TinyPivot theme set to **${active}** (saved to ~/.config/tinypivot/preferences.json).` }
  }

  server.registerTool(
    'set_visual_theme',
    {
      title: 'Set Theme',
      description: 'Set the theme.',
      inputSchema: {
        theme: visualThemeSchema,
      },
      annotations: LOCAL_WRITE_IDEMPOTENT_ANNOTATIONS,
      _meta: {
        ui: { visibility: ['model', 'app'] as const },
      },
    },
    async ({ theme }) => {
      const result = applyVisualTheme(theme as ChartThemePreset)
      return {
        content: [{ type: 'text', text: result.text }],
        structuredContent: result.proRequired ? { chartTheme: 'code', proRequired: true } : { chartTheme: result.theme },
      }
    },
  )

  // A slash command in hosts that list MCP prompts (Claude Code: /mcp__tinypivot__theme paper).
  server.registerPrompt(
    'theme',
    {
      title: 'TinyPivot theme',
      description: `Switch TinyPivot's theme for terminal cards, charts and the Studio: ${CHART_THEME_IDS.join(', ')}.`,
      argsSchema: {
        name: optionalCompletable(value => CHART_THEME_IDS.filter(id => id.startsWith(value ?? ''))),
      },
    },
    ({ name }) => {
      const theme = CHART_THEME_IDS.find(id => id === name?.trim().toLowerCase())
      const text = theme
        ? `${applyVisualTheme(theme).text} Confirm it to the user in one short line; no tool call is needed.`
        : `TinyPivot's theme is **${store.getVisualTheme()}**. Tell the user, in one short line, that they can pick one of: ${CHART_THEME_IDS.join(', ')} (for example /mcp__tinypivot__theme paper).`
      return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] }
    },
  )

  // 12. App-only tool: fetch datasets list for switcher dropdown
  widgetOnly(server.registerTool(
    'get_datasets_state',
    {
      title: 'Get Datasets State (App Internal)',
      description: 'App-only: dataset list.',
      inputSchema: {},
      annotations: READ_ONLY_LOCAL_ANNOTATIONS,
      _meta: APP_ONLY_META,
    },
    async (_args, extra) => {
      const sessionKey = extractSessionKey(extra) ?? DEFAULT_SESSION_KEY
      return {
        content: [{ type: 'text', text: 'OK' }],
        structuredContent: {
          activeDatasetId: store.getActiveId(sessionKey),
          datasets: store.listMetadata(sessionKey),
        },
      }
    },
  ))

  return { server, store }
}

/** Maps user-friendly `connect_warehouse` config keys to TinyPivot warehouse env vars. */
export function buildWarehouseEnvFromConfig(warehouseId: string, config: Record<string, string>): Record<string, string> {
  const id = warehouseId.trim().toLowerCase()
  const out: Record<string, string> = {}
  const keyMaps: Record<string, Record<string, string>> = {
    snowflake: {
      connection: 'TINYPIVOT_SNOWFLAKE_CONNECTION',
      snowsqlconnection: 'TINYPIVOT_SNOWFLAKE_SNOWSQL_CONNECTION',
      dbtprofile: 'TINYPIVOT_SNOWFLAKE_DBT_PROFILE',
      account: 'TINYPIVOT_SNOWFLAKE_ACCOUNT',
      user: 'TINYPIVOT_SNOWFLAKE_USER',
      username: 'TINYPIVOT_SNOWFLAKE_USER',
      password: 'TINYPIVOT_SNOWFLAKE_PASSWORD',
      authenticator: 'TINYPIVOT_SNOWFLAKE_AUTHENTICATOR',
      role: 'TINYPIVOT_SNOWFLAKE_ROLE',
      warehouse: 'TINYPIVOT_SNOWFLAKE_WAREHOUSE',
      database: 'TINYPIVOT_SNOWFLAKE_DATABASE',
      schema: 'TINYPIVOT_SNOWFLAKE_SCHEMA',
      privatekeypath: 'TINYPIVOT_SNOWFLAKE_PRIVATE_KEY_PATH',
      privatekeypassphrase: 'TINYPIVOT_SNOWFLAKE_PRIVATE_KEY_PASSPHRASE',
      token: 'TINYPIVOT_SNOWFLAKE_TOKEN',
      maxrows: 'TINYPIVOT_SNOWFLAKE_MAX_ROWS',
      timeouts: 'TINYPIVOT_SNOWFLAKE_TIMEOUT_S',
      maxgb: 'TINYPIVOT_SNOWFLAKE_MAX_GB',
    },
    postgres: {
      url: 'DATABASE_URL',
      databaseurl: 'DATABASE_URL',
      connectionstring: 'DATABASE_URL',
      host: 'PGHOST',
      port: 'PGPORT',
      database: 'PGDATABASE',
      dbname: 'PGDATABASE',
      user: 'PGUSER',
      username: 'PGUSER',
      password: 'PGPASSWORD',
      maxrows: 'TINYPIVOT_PG_MAX_ROWS',
      timeoutms: 'TINYPIVOT_PG_TIMEOUT_MS',
    },
    bigquery: {
      project: 'TINYPIVOT_BIGQUERY_PROJECT',
      projectid: 'TINYPIVOT_BIGQUERY_PROJECT',
      location: 'TINYPIVOT_BIGQUERY_LOCATION',
      keyfilename: 'TINYPIVOT_BIGQUERY_KEY_FILE',
      keyfile: 'TINYPIVOT_BIGQUERY_KEY_FILE',
      maxgb: 'TINYPIVOT_BIGQUERY_MAX_GB',
      maxrows: 'TINYPIVOT_BIGQUERY_MAX_ROWS',
    },
    databricks: {
      profile: 'TINYPIVOT_DATABRICKS_PROFILE',
      host: 'TINYPIVOT_DATABRICKS_HOST',
      token: 'TINYPIVOT_DATABRICKS_TOKEN',
      warehouseid: 'TINYPIVOT_DATABRICKS_WAREHOUSE_ID',
      catalog: 'TINYPIVOT_DATABRICKS_CATALOG',
      schema: 'TINYPIVOT_DATABRICKS_SCHEMA',
      maxrows: 'TINYPIVOT_DATABRICKS_MAX_ROWS',
    },
    clickhouse: {
      url: 'TINYPIVOT_CLICKHOUSE_URL',
      host: 'TINYPIVOT_CLICKHOUSE_HOST',
      port: 'TINYPIVOT_CLICKHOUSE_PORT',
      user: 'TINYPIVOT_CLICKHOUSE_USER',
      password: 'TINYPIVOT_CLICKHOUSE_PASSWORD',
      database: 'TINYPIVOT_CLICKHOUSE_DATABASE',
      maxrows: 'TINYPIVOT_CLICKHOUSE_MAX_ROWS',
    },
    mysql: {
      url: 'TINYPIVOT_MYSQL_URL',
      host: 'TINYPIVOT_MYSQL_HOST',
      port: 'TINYPIVOT_MYSQL_PORT',
      user: 'TINYPIVOT_MYSQL_USER',
      password: 'TINYPIVOT_MYSQL_PASSWORD',
      database: 'TINYPIVOT_MYSQL_DATABASE',
      maxrows: 'TINYPIVOT_MYSQL_MAX_ROWS',
    },
  }
  const map = keyMaps[id] ?? {}
  for (const [rawKey, rawVal] of Object.entries(config)) {
    const val = rawVal?.trim()
    if (!val)
      continue
    if (/^(?:TINYPIVOT_|DATABASE_URL$|PG[A-Z]+$|SNOWFLAKE_|DATABRICKS_)/.test(rawKey)) {
      out[rawKey] = val
      continue
    }
    const normalized = rawKey.toLowerCase().replace(/[^a-z0-9]/g, '')
    const mapped = map[normalized]
    if (mapped)
      out[mapped] = val
  }
  return out
}

function warehouseConfigHint(warehouseId: string): string {
  switch (warehouseId) {
    case 'snowflake':
      return 'Pass config keys like `{ account, user, authenticator: "externalbrowser", role, warehouse, database, schema }`, or `{ connection: "default" }` (connections.toml), `{ snowsqlConnection: "default" }`, or `{ dbtProfile: "<name>" }`.'
    case 'postgres':
      return 'Pass `{ url: "postgres://user:pass@host:5432/db" }` or `{ host, database, user, password, port }`.'
    case 'bigquery':
      return 'Pass `{ project: "<gcp-project-id>", location: "US" }` (uses gcloud ADC or GOOGLE_APPLICATION_CREDENTIALS).'
    case 'databricks':
      return 'Pass `{ profile: "DEFAULT" }` or `{ host, token, warehouseId }`.'
    case 'clickhouse':
      return 'Pass `{ url: "https://host:8443", user, password, database }`.'
    case 'mysql':
      return 'Pass `{ url: "mysql://user:pass@host:3306/db" }` or `{ host, user, password, database }`.'
    default:
      return 'Supported warehouses: snowflake, postgres, bigquery, databricks, clickhouse, mysql.'
  }
}

/** The databases and warehouses configured through environment variables. */
export function warehousesFromEnv(env: NodeJS.ProcessEnv = process.env, home?: string): WarehouseConnector[] {
  const postgres = postgresConfigFromEnv(env)
  const bigquery = bigQueryConfigFromEnv(env)
  const snowflake = snowflakeConfigFromEnv(env, home)
  const databricks = databricksConfigFromEnv(env, home)
  const clickhouse = clickHouseConfigFromEnv(env, home)
  const mysql = mysqlConfigFromEnv(env, home)
  return [
    ...(postgres ? [postgresConnector(postgres)] : []),
    ...(bigquery ? [bigQueryConnector(bigquery)] : []),
    ...(snowflake ? [snowflakeConnector(snowflake)] : []),
    ...(databricks ? [databricksConnector(databricks)] : []),
    ...(clickhouse ? [clickHouseConnector(clickhouse)] : []),
    ...(mysql ? [mysqlConnector(mysql)] : []),
  ]
}

/**
 * Resolves all active read-only warehouses by combining explicit `TINYPIVOT_*` / `DATABASE_URL` env
 * settings with saved `connect_warehouse` entries (`~/.config/tinypivot/connections.json`) and
 * automatic discovery of existing local CLI/dbt sign-ins (`~/.snowflake/connections.toml`,
 * `~/.snowsql/config`, `~/.dbt/profiles.yml`, `gcloud` ADC, `~/.databrickscfg`, ClickHouse config,
 * `~/.my.cnf`, plus standard `SNOWFLAKE_*` / `DATABRICKS_*` / `PG*` env vars).
 *
 * Opt out with `TINYPIVOT_AUTO_DETECT_WAREHOUSES=0` or silence specific ids with
 * `TINYPIVOT_DISABLE_WAREHOUSES=mysql,clickhouse`.
 */
export function autoDetectWarehouses(
  env: NodeJS.ProcessEnv = process.env,
  options: { home?: string, silent?: boolean } = {},
): WarehouseConnector[] {
  const autoFlag = env.TINYPIVOT_AUTO_DETECT_WAREHOUSES?.trim().toLowerCase()
  const disabledByFlag = autoFlag === '0' || autoFlag === 'false' || autoFlag === 'off'
  const skipInTest = Boolean(env.VITEST) && !options.home
  const disabledIds = new Set(
    (env.TINYPIVOT_DISABLE_WAREHOUSES ?? '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean),
  )

  const mergedEnv: NodeJS.ProcessEnv = { ...env }
  const autoNotes: string[] = []

  if (!disabledByFlag && !skipInTest) {
    const home = options.home ?? os.homedir()
    const saved = readSavedConnections(env, home).warehouses
    for (const [id, vars] of Object.entries(saved)) {
      if (disabledIds.has(id.toLowerCase()))
        continue
      let applied = false
      for (const [k, v] of Object.entries(vars)) {
        if (!mergedEnv[k] && v) {
          mergedEnv[k] = v
          applied = true
        }
      }
      if (applied)
        autoNotes.push(`${id} (saved connection)`)
    }

    const detected = detectWarehouses(env, home)
    for (const wh of detected) {
      if (disabledIds.has(wh.id))
        continue
      let applied = false
      for (const [k, v] of Object.entries(wh.env)) {
        if (!mergedEnv[k]) {
          mergedEnv[k] = v
          applied = true
        }
      }
      if (applied)
        autoNotes.push(`${wh.label} (${wh.found})`)
    }
    // Also honor standard unprefixed DATABRICKS_HOST/TOKEN when not explicitly set.
    if (!disabledIds.has('databricks') && !mergedEnv.TINYPIVOT_DATABRICKS_HOST && !mergedEnv.TINYPIVOT_DATABRICKS_PROFILE && env.DATABRICKS_HOST?.trim()) {
      mergedEnv.TINYPIVOT_DATABRICKS_HOST = env.DATABRICKS_HOST.trim()
      if (env.DATABRICKS_TOKEN?.trim() && !mergedEnv.TINYPIVOT_DATABRICKS_TOKEN)
        mergedEnv.TINYPIVOT_DATABRICKS_TOKEN = env.DATABRICKS_TOKEN.trim()
      autoNotes.push('Databricks (DATABRICKS_HOST)')
    }
  }

  const connectors = warehousesFromEnv(mergedEnv, options.home).filter(c => !disabledIds.has(c.id))
  if (autoNotes.length > 0 && !options.silent && !env.VITEST)
    console.error(`[tinypivot-mcp] Auto-connected read-only warehouse(s): ${autoNotes.join(', ')}`)
  return connectors
}
