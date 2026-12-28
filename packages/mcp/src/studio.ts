import type { ChartConfig, DataGridViewMode, PivotConfig } from '@smallwebco/tinypivot-core'
import type { RawAgentToolCall } from './agent-trace.js'
import type { ClaimSource } from './claims.js'
import type { HistoryEntry, RecordInput } from './history.js'
import type { ReportNode, ReportRunner, ReportRunResult, SavedReport } from './reports.js'
import type { SqlFormatter } from './sql-format.js'
import type { RowFilter, StoredDataset } from './store.js'
import type { AgentHint, AgentTraceItem, Fingerprint, NoteAttachment, ReportFile, SourceFile, SqlConnectorInfo, StepActor, StepCheck, StepRevision, StudioFile, StudioNote, StudioSnapshot, TraceStep } from './studio-protocol.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { AgentBridge } from './agent-bridge.js'
import { extractAgentTraceFromCalls } from './agent-trace.js'
import { auditQueryResult } from './audit.js'
import { checkClaims } from './claims.js'
import { DuckDbRunner, quoteIdentifier, quoteLiteral, withinBudget } from './duckdb.js'
import { HistoryStore, SESSIONS_DIR, UPLOADS_DIR } from './history.js'
import { extractSqlLineage, normalizeStepProvenance } from './lineage.js'
import { DataMemoryStore } from './memory.js'
import { findReportRun, reportableOutputs, ReportStore, runReport, saveReport, summarizeReport, viewReportRun } from './reports.js'
import { groupRuns } from './runs.js'
import { sqlfluffDialectForSql, sqlfluffFormatter } from './sql-format.js'
import { DatasetStore, DEFAULT_SESSION_KEY } from './store.js'

/**
 * The Studio is the local workspace behind TinyPivot: a trace of every data step the agent and
 * the user take, with the reason and the exact SQL, filter or chart behind it, plus an inbox of
 * notes the user writes back to the agent. The MCP tools and the browser Studio share one.
 */

export interface StudioQueryInput {
  sql: string
  name?: string
  /** The id to store the result under, for a report that reads it by that name. */
  datasetId?: string
  actor: StepActor
  why?: string
  ask?: string
  sessionKey?: string
  keepExisting?: boolean
  viewMode?: DataGridViewMode
  pivotConfig?: Partial<PivotConfig>
  chartConfig?: Partial<ChartConfig>
  /** A step whose chart or pivot the result keeps, when the result still has the fields it uses. */
  viewFromStepId?: string
  /** Optional explicit SQL connector id (`'duckdb'`, `'query_snowflake'`, etc.) chosen in Studio. */
  connector?: string
  /** Optional upstream agent trace steps related to data sources & filtering. */
  agentTrace?: AgentTraceItem[]
}

const DEFAULT_CONNECTOR_META: Record<string, { label: string, dialect: string }> = {
  query_snowflake: { label: 'Snowflake', dialect: 'snowflake' },
  query_bigquery: { label: 'BigQuery', dialect: 'bigquery' },
  query_databricks: { label: 'Databricks', dialect: 'databricks' },
  query_postgres: { label: 'Postgres', dialect: 'postgres' },
  query_clickhouse: { label: 'ClickHouse', dialect: 'clickhouse' },
  query_mysql: { label: 'MySQL', dialect: 'mysql' },
}

const FILE_EXT_RE = /\.(?:csv|tsv|parquet|json|jsonl|ndjson|xlsx|xls)$/i

interface RemoteRunner {
  run: (sql: string) => Promise<Record<string, unknown>[]>
  label: string
  dialect: string
}

export interface WarehouseConnectRequest {
  warehouse?: string
  config?: Record<string, string>
  save?: boolean
}

export interface WarehouseConnectResult {
  connected: Array<{ id: string, label: string, source: string }>
  connectors: SqlConnectorInfo[]
  message: string
}

/** Steps kept in memory and shown in the Studio; the file keeps more. */
const STEPS_IN_MEMORY = 300
const HISTORY_IN_SNAPSHOT = 50
const ATTACHMENT_MAX_CHARS = 6000
/** The user's request as the agent passed it, kept to a readable length. */
const ASK_MAX_CHARS = 500

/** Friendly names for MCP client names. */
const AGENT_NAMES: Record<string, string> = {
  'claude-code': 'Claude Code',
  'claude-ai': 'Claude Desktop',
  'pi': 'pi',
  'opencode': 'OpenCode',
  'cursor-vscode': 'Cursor',
  'codex-mcp-client': 'Codex',
  'antigravity': 'Antigravity',
  'Visual Studio Code': 'VS Code',
}

export function agentLabel(clientName?: string): string {
  return (clientName && (AGENT_NAMES[clientName] ?? clientName)) || 'your agent'
}
/** When the trace file passes this size it is cut back to the newest STEPS_IN_MEMORY steps. */
const TRACE_FILE_MAX_BYTES = 5 * 1024 * 1024

/** "line chart: sum(mrr) by month, split by year", "pivot: sum(mrr) · rows plan · columns channel", "table". */
export function describeView(dataset: StoredDataset): string {
  const pivot = dataset.pivotConfig
  if (dataset.viewMode === 'pivot' && pivot?.valueFields?.length) {
    const values = pivot.valueFields.map(v => `${v.aggregation}(${v.field})`).join(', ')
    const rows = pivot.rowFields?.length ? ` · rows ${pivot.rowFields.join(', ')}` : ''
    const columns = pivot.columnFields?.length ? ` · columns ${pivot.columnFields.join(', ')}` : ''
    return `pivot: ${values}${rows}${columns}`
  }
  const chart = dataset.chartConfig
  if (dataset.viewMode === 'chart' && chart?.xAxis && chart.yAxis) {
    const series = chart.seriesField ? `, split by ${chart.seriesField.field}` : ''
    return `${chart.type ?? 'bar'} chart: ${chart.yAxis.aggregation ?? 'sum'}(${chart.yAxis.field}) by ${chart.xAxis.field}${series}`
  }
  return 'table'
}

/** The fields a dataset's chart or pivot groups by. */
function viewDimensions(dataset: StoredDataset): string[] {
  const chart = dataset.chartConfig
  const pivot = dataset.pivotConfig
  return [chart?.xAxis?.field, chart?.seriesField?.field, ...(pivot?.rowFields ?? []), ...(pivot?.columnFields ?? [])]
    .filter((field): field is string => Boolean(field))
}

/** The fields a dataset's chart or pivot measures. */
function viewMeasures(dataset: StoredDataset): string[] {
  return [dataset.chartConfig?.yAxis?.field, ...(dataset.pivotConfig?.valueFields ?? []).map(value => value.field)]
    .filter((field): field is string => Boolean(field))
}

/** SQL for a load_file filter, comparing as text the way the in-memory filter does. */
export function whereSql(where: RowFilter[]): string {
  return where
    .map(filter => `CAST(${quoteIdentifier(filter.field)} AS VARCHAR) IN (${filter.equals.map(value => quoteLiteral(String(value))).join(', ')})`)
    .join(' AND ')
}

/** The SQL that reproduces a file load, so the user can start editing from it. */
export function fileStepSql(file: string, where?: RowFilter[]): string {
  return `SELECT *\nFROM ${quoteLiteral(file)}${where?.length ? `\nWHERE ${whereSql(where)}` : ''}`
}

/** Every field a dataset's chart or pivot reads. */
function viewFields(dataset: StoredDataset): string[] {
  const chart = dataset.chartConfig
  const pivot = dataset.pivotConfig
  return [
    chart?.xAxis?.field,
    chart?.yAxis?.field,
    chart?.seriesField?.field,
    ...(pivot?.rowFields ?? []),
    ...(pivot?.columnFields ?? []),
    ...(pivot?.valueFields ?? []).map(value => value.field),
  ].filter((field): field is string => Boolean(field))
}

/** How SQL reads an earlier pull back: materialized Parquet or JSONL rows (e.g. queries, inline data, XLSX sheets), else the source file. */
function historyTableExpression(entry: HistoryEntry, rowsPath: string | undefined, parquetPath?: string): string | undefined {
  if (parquetPath && fs.existsSync(parquetPath))
    return `read_parquet(${quoteLiteral(parquetPath)})`
  if (rowsPath)
    return `read_json_auto(${quoteLiteral(rowsPath)})`
  if (entry.kind === 'file') {
    const file = quoteLiteral(entry.source)
    return entry.where?.length ? `(SELECT * FROM ${file} WHERE ${whereSql(entry.where)})` : file
  }
  return undefined
}

/** A sentence about the tool rather than the data: it names TinyPivot or the Studio, or links to it. */
const ABOUT_TINYPIVOT = /TinyPivot|\bStudio\b|https?:\/\/(?:127\.0\.0\.1|localhost)[:/]/
const SENTENCE_END = /(?<=[.!?:])\s+(?=\S)/

/** A line without its sentences about TinyPivot; empty when nothing else was in it. */
function withoutSelfReference(line: string): string {
  const [, bullet = '', body] = /^(\s*(?:[-*]|\d+\.)\s+)?(.*)$/.exec(line)!
  const kept = body.split(SENTENCE_END).filter(sentence => !ABOUT_TINYPIVOT.test(sentence)).join(' ')
  return kept.trim() ? `${bullet}${kept}` : ''
}

/**
 * An answer as the Studio shows it. Out go the terminal cards the agent echoed into it (the
 * Studio already shows those views, and box drawing does not read outside a terminal) and its
 * sentences about TinyPivot itself ("the chart is live in TinyPivot Studio: <link>"): the user
 * is already in the Studio and wants the answer about their data.
 */
export function studioAnswer(text: string): string {
  const cardless = text.replace(/```text\n[\s\S]*?```\n?/g, block => (/[╭╰│┤├]/.test(block) ? '' : block))
  let inCode = false
  const lines = cardless.split('\n').flatMap((line) => {
    if (line.trimStart().startsWith('```'))
      inCode = !inCode
    if (inCode || line.trimStart().startsWith('```') || !line.trim())
      return [line]
    const kept = withoutSelfReference(line)
    return kept ? [kept] : []
  })
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() || text.trim()
}

/** Rows reduce to a count and a hash of every row, sorted, so the same result in any order matches. */
export function fingerprintRows(rows: Record<string, unknown>[]): Fingerprint {
  const rowHashes = rows.map(row => crypto.createHash('sha1').update(JSON.stringify(row, (_, value) => (typeof value === 'bigint' ? value.toString() : value))).digest('hex'))
  rowHashes.sort()
  return { rows: rows.length, hash: crypto.createHash('sha256').update(rowHashes.join('')).digest('hex').slice(0, 16) }
}

/** The file's size and modification time now, or undefined when it cannot be read. */
function sourceFile(file: string): SourceFile | undefined {
  try {
    const stat = fs.statSync(file)
    return { file, bytes: stat.size, modifiedAt: stat.mtime.toISOString() }
  }
  catch {
    return undefined
  }
}

function checkSource(then: SourceFile): StepCheck {
  const now = sourceFile(then.file)
  if (!now)
    return { kind: 'source', ok: false, detail: 'The file is gone or cannot be read.' }
  const ok = now.bytes === then.bytes && now.modifiedAt === then.modifiedAt
  return { kind: 'source', ok, detail: ok ? 'The file is unchanged since this step.' : `The file changed: ${now.bytes.toLocaleString('en-US')} bytes, saved ${now.modifiedAt}.` }
}

const DATA_EXTENSIONS = new Set(['.csv', '.tsv', '.txt', '.json', '.jsonl', '.ndjson', '.parquet', '.xlsx', '.xls'])
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'])

/** Whether a dropped file is data to load, an image to look at, or anything else. */
export function fileKind(name: string): StudioFile['kind'] {
  const extension = path.extname(name).toLowerCase()
  if (DATA_EXTENSIONS.has(extension))
    return 'data'
  return IMAGE_EXTENSIONS.has(extension) ? 'image' : 'file'
}

/** How a dropped file reads to the agent, by kind. */
const FILE_LINES: Record<StudioFile['kind'], (filePath: string) => string> = {
  data: filePath => `Attached data file: ${filePath} (load it with load_file).`,
  image: filePath => `Attached image: ${filePath} (open it to see what the user means).`,
  file: filePath => `Attached file: ${filePath}.`,
}

let sequence = 0

/** `20261125-101403-4f2a`: sortable by start time, unique per process. */
function newSessionId(): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  return `${stamp}-${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function nextId(prefix: string): string {
  sequence += 1
  return `${prefix}-${Date.now().toString(36)}-${sequence.toString(36)}`
}

export class Studio {
  readonly history: HistoryStore
  readonly memory: DataMemoryStore
  readonly duck: DuckDbRunner
  private steps: TraceStep[] = []
  /** Files dropped into the Studio this conversation, by id. */
  private readonly files = new Map<string, StudioFile>()
  private readonly pullsByDataset = new Map<string, HistoryEntry>()
  private readonly listeners = new Set<() => void>()
  private changeQueued = false
  /** Ways to reach the user's agent live; without one, notes wait for its next TinyPivot reply. */
  readonly agent = new AgentBridge(() => this.changed())
  /** The outputs of the last report this conversation ran, which its answer may quote. */
  private reportSources: ClaimSource[] = []
  private agentName?: string
  private agentBusy = false
  private agentHint?: AgentHint
  readonly formatSql: SqlFormatter
  /** Each step's SQL as SQLFluff lays it out, once formatted (null: SQLFluff is not available). */
  private readonly formattedSql = new Map<string, string | null>()
  /** Tools whose SQL runs in a database or warehouse, with how to run it there again. */
  private readonly remoteRuns = new Map<string, RemoteRunner>()
  private warehouseConnectHandler?: (req: WarehouseConnectRequest) => Promise<Omit<WarehouseConnectResult, 'connectors'>>

  /**
   * Which conversation this Studio belongs to. Rotates to a fresh id after prolonged inactivity so
   * long-lived IDE MCP processes keep separate analyses cleanly isolated on disk.
   */
  private _sessionId: string

  get sessionId(): string {
    return this._sessionId
  }

  constructor(readonly store: DatasetStore, options: { history?: HistoryStore, memory?: DataMemoryStore, duck?: DuckDbRunner, sessionId?: string, formatSql?: SqlFormatter } = {}) {
    this.history = options.history ?? new HistoryStore()
    this.memory = options.memory ?? new DataMemoryStore()
    this.formatSql = options.formatSql ?? sqlfluffFormatter()
    this.duck = options.duck ?? new DuckDbRunner()
    this._sessionId = options.sessionId ?? newSessionId()
    this.steps = this.readTraceFile()
  }

  /** Number of trace steps recorded in the active session. */
  stepCount(): number {
    return this.steps.length
  }

  /**
   * Starts a fresh isolated session after inactivity, releasing in-memory datasets while keeping
   * the previous session's trace and saved pulls safely archived on disk.
   */
  rotateSession(sessionKey = DEFAULT_SESSION_KEY): string {
    const previousId = this._sessionId
    this.store.clearSession(sessionKey)
    this.steps = []
    this.files.clear()
    this.pullsByDataset.clear()
    let next = newSessionId()
    if (next === previousId)
      next = `${next}-${(++sequence).toString(36)}`
    this._sessionId = next
    this.changed()
    return next
  }

  /** Lets steps from a direct database tool run their SQL there again, instead of in the local DuckDB. */
  registerRerun(
    tool: string,
    run: (sql: string) => Promise<Record<string, unknown>[]>,
    meta?: { label?: string, dialect?: string },
  ): void {
    const fallback = DEFAULT_CONNECTOR_META[tool] ?? {
      label: tool.replace(/^query_/, '').replace(/^\w/, c => c.toUpperCase()),
      dialect: tool.replace(/^query_/, ''),
    }
    this.remoteRuns.set(tool, {
      run,
      label: meta?.label ?? fallback.label,
      dialect: meta?.dialect ?? fallback.dialect,
    })
    this.changed()
  }

  /** Wires live warehouse discovery/connection so Studio's Connect button activates connectors without restart. */
  setWarehouseConnectHandler(
    handler: (req: WarehouseConnectRequest) => Promise<Omit<WarehouseConnectResult, 'connectors'>>,
  ): void {
    this.warehouseConnectHandler = handler
  }

  /** Runs live warehouse auto-detection or explicit connection and refreshes Studio connectors. */
  async connectWarehouses(req: WarehouseConnectRequest = {}): Promise<WarehouseConnectResult> {
    if (!this.warehouseConnectHandler) {
      return {
        connected: [],
        connectors: this.connectors(),
        message: 'Live warehouse discovery is not wired in this Studio instance. Ask your agent to run connect_warehouse or run npx @smallwebco/tinypivot-mcp@latest init.',
      }
    }
    const result = await this.warehouseConnectHandler(req)
    this.changed()
    return { ...result, connectors: this.connectors() }
  }

  /** Copies registered warehouse connectors onto an isolated/reopened session Studio. */
  copyRerunsFrom(other: Studio): void {
    for (const [tool, entry] of other.remoteRuns.entries())
      this.remoteRuns.set(tool, entry)
    if (other.warehouseConnectHandler)
      this.warehouseConnectHandler = other.warehouseConnectHandler
  }

  /** Lists active SQL connectors available in Studio (DuckDB + any configured warehouses). */
  connectors(): SqlConnectorInfo[] {
    return [
      { id: 'duckdb', label: 'DuckDB', dialect: 'duckdb' },
      ...[...this.remoteRuns.entries()].map(([id, entry]) => ({ id, label: entry.label, dialect: entry.dialect })),
    ]
  }

  /** Finds the originating SQL tool (e.g. `query_snowflake`) for a dataset when a chart/pivot step inherited its SQL. */
  private originToolForDataset(datasetId?: string): string | undefined {
    if (!datasetId)
      return undefined
    for (let i = this.steps.length - 1; i >= 0; i--) {
      const s = this.steps[i]
      if (s.datasetId === datasetId && s.sql && this.remoteRuns.has(s.tool))
        return s.tool
    }
    return undefined
  }

  /**
   * Resolves which SQL engine should run `sql`:
   * 1) explicit UI connector choice (`requested`)
   * 2) step's own tool or originating dataset's warehouse tool (`stepTool` / `inheritedTool`)
   * 3) auto-detection when `sql` targets remote warehouse FQDNs (`database.schema.table`)
   * 4) local DuckDB otherwise
   */
  private resolveExecutionTarget(opts: {
    requested?: string
    stepTool?: string
    inheritedTool?: string
    sql: string
    sessionKey: string
  }): { id: string, label: string, runner?: RemoteRunner } {
    const { requested, stepTool, inheritedTool, sql, sessionKey } = opts
    if (requested === 'duckdb')
      return { id: 'duckdb', label: 'DuckDB' }
    if (requested) {
      const explicit = this.remoteRuns.get(requested)
      if (!explicit)
        throw new Error(`Connector "${requested}" is not configured in this Studio session.`)
      return { id: requested, label: explicit.label, runner: explicit }
    }

    const localViews = new Set(this.queryViews(sessionKey).map(v => v.name.toLowerCase()))
    const sources = extractSqlLineage(sql).sources
    const usesLocalSource = sources.some((src) => {
      const clean = src.replace(/^["'`]|["'`]$/g, '')
      return localViews.has(clean.toLowerCase()) || FILE_EXT_RE.test(clean) || clean.includes('/') || clean.includes('\\')
    })

    // If the SQL references local DuckDB tables/files directly, always run in DuckDB.
    if (usesLocalSource && !sources.some(s => s.split('.').length >= 3))
      return { id: 'duckdb', label: 'DuckDB' }

    const directTool = stepTool && this.remoteRuns.has(stepTool)
      ? stepTool
      : (inheritedTool && this.remoteRuns.has(inheritedTool) ? inheritedTool : undefined)
    if (directTool) {
      const runner = this.remoteRuns.get(directTool)!
      return { id: directTool, label: runner.label, runner }
    }

    // Detect 3-part warehouse FQDN (DATABASE.SCHEMA.TABLE) or non-local 2-part SCHEMA.TABLE.
    const remoteFqdns = sources.filter((src) => {
      const clean = src.replace(/^["'`]|["'`]$/g, '')
      if (localViews.has(clean.toLowerCase()) || FILE_EXT_RE.test(clean) || clean.includes('/') || clean.includes('\\'))
        return false
      return clean.split('.').filter(Boolean).length >= 2
    })

    if (this.remoteRuns.size > 0 && sources.length > 0 && !usesLocalSource) {
      const guessedDialect = sqlfluffDialectForSql(sql)
      for (const [id, runner] of this.remoteRuns.entries()) {
        if (runner.dialect === guessedDialect)
          return { id, label: runner.label, runner }
      }
      if (this.remoteRuns.size === 1) {
        const [[id, runner]] = [...this.remoteRuns.entries()]
        return { id, label: runner.label, runner }
      }
      if (remoteFqdns.length > 0) {
        const names = [...this.remoteRuns.values()].map(r => r.label).join(', ')
        throw new Error(`Multiple warehouse connectors are active (${names}). Pick the connector in the SQL toolbar before running.`)
      }
    }

    if (remoteFqdns.length > 0) {
      throw new Error(
        `This SQL queries warehouse table "${remoteFqdns[0]}", which does not exist in local DuckDB, and no warehouse connector is configured in this Studio session. `
        + 'Click "+ Connect" in the SQL toolbar (or ask your agent to connect your warehouse) to run live warehouse SQL without restarting.',
      )
    }

    return { id: 'duckdb', label: 'DuckDB' }
  }

  /** Runs SQL on the resolved connector (connected warehouse or local DuckDB). */
  private async runStepSql(
    tool: string | undefined,
    sql: string,
    sessionKey: string,
    options: { requestedConnector?: string, datasetId?: string } = {},
  ): Promise<{ rows: Record<string, unknown>[], truncated: boolean, connectorId: string, connectorLabel: string }> {
    const target = this.resolveExecutionTarget({
      requested: options.requestedConnector,
      stepTool: tool,
      inheritedTool: this.originToolForDataset(options.datasetId),
      sql,
      sessionKey,
    })
    if (target.runner) {
      const rows = await target.runner.run(sql)
      return { rows, truncated: false, connectorId: target.id, connectorLabel: target.label }
    }
    const res = await this.duck.run(sql, this.queryViews(sessionKey))
    return { ...res, connectorId: 'duckdb', connectorLabel: 'DuckDB' }
  }

  /** Calls `listener` (once per tick at most) whenever the trace or the notes change. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(): void {
    if (this.changeQueued)
      return
    this.changeQueued = true
    queueMicrotask(() => {
      this.changeQueued = false
      for (const listener of this.listeners)
        listener()
    })
  }

  snapshot(sessionKey = DEFAULT_SESSION_KEY, options: { liveSessionId?: string | null } = {}): StudioSnapshot {
    const liveSessionId = options.liveSessionId !== undefined ? options.liveSessionId : this.sessionId
    const isLive = liveSessionId === this.sessionId
    const pinned = this.history.enabled ? this.history.isSessionPinned(this.sessionId) : false
    const savedSessions = this.history.enabled ? this.history.listSessions(50) : []
    const sessions = savedSessions.some(s => s.id === this.sessionId)
      ? savedSessions
      : [this.history.summarizeSession(this.sessionId, this.steps, pinned), ...savedSessions]

    const originByDataset = new Map<string, { sql: string, tool?: string, transforms?: TraceStep['transforms'], agentTrace?: TraceStep['agentTrace'] }>()
    const steps = this.steps.map((rawStep) => {
      const step = normalizeStepProvenance(rawStep) ?? rawStep
      const ownSql = step.sql ?? (step.file ? fileStepSql(step.file, step.where) : undefined)
      if ((ownSql || step.transforms?.length || step.agentTrace?.length) && step.datasetId) {
        const prev = originByDataset.get(step.datasetId)
        originByDataset.set(step.datasetId, {
          sql: ownSql ?? prev?.sql ?? '',
          tool: ownSql ? step.tool : prev?.tool,
          transforms: step.transforms?.length ? step.transforms : prev?.transforms,
          agentTrace: step.agentTrace?.length ? step.agentTrace : prev?.agentTrace,
        })
      }
      const inherited = step.datasetId ? originByDataset.get(step.datasetId) : undefined
      const editableSql = ownSql ?? (inherited?.sql || undefined)
      const sqlTool = ownSql ? step.tool : inherited?.tool
      const transforms = step.transforms?.length ? step.transforms : inherited?.transforms
      const agentTrace = step.agentTrace?.length ? step.agentTrace : inherited?.agentTrace
      const formattedSql = editableSql ? this.formatted(editableSql, sqlfluffDialectForSql(editableSql, sqlTool)) : undefined
      return {
        ...step,
        editableSql,
        ...(formattedSql ? { formattedSql } : {}),
        ...(sqlTool && sqlTool !== step.tool ? { sqlTool } : {}),
        ...(transforms?.length ? { transforms } : {}),
        ...(agentTrace?.length ? { agentTrace } : {}),
      }
    })

    return {
      sessionId: this.sessionId,
      liveSessionId,
      pinned,
      sessions,
      steps,
      history: this.history.enabled ? this.history.list(HISTORY_IN_SNAPSHOT) : [],
      historyEnabled: this.history.enabled,
      loadedIds: this.store.listMetadata(sessionKey).map(meta => meta.id),
      connectors: this.connectors(),
      agent: isLive
        ? { name: this.agentName ? agentLabel(this.agentName) : undefined, live: this.agent.live(), busy: this.agentBusy, ...(this.agentHint ? { hint: this.agentHint } : {}) }
        : { name: undefined, live: [], busy: false },
      ...this.reportSnapshot(),
    }
  }

  private reportSnapshot(): Pick<StudioSnapshot, 'reports' | 'reportable' | 'reportRun'> {
    if (!this.history.enabled)
      return { reports: [], reportable: [] }
    const reports = new ReportStore(this.history.dir).list()
    const current = findReportRun(reports, this.sessionId)
    return {
      reports: reports.map(summarizeReport),
      reportable: reportableOutputs(this.steps),
      // The first run is the analysis the report was saved from, which has nothing to compare with.
      ...(current?.run.comparedWith ? { reportRun: viewReportRun(current.report, current.run) } : {}),
    }
  }

  /** Saves this session as a report that can run again on new files. */
  async saveReport(options: { name: string, datasets?: string[], maxReports?: number }): Promise<SavedReport> {
    const report = await saveReport(this, options)
    this.changed()
    return report
  }

  /** Runs a saved report in a session of its own, so its tables never mix with this one's. */
  async runReport(reportId: string, options: { files?: Array<{ path: string, name?: string }>, deepAudit?: boolean } = {}): Promise<ReportRunResult> {
    const result = await runReport(this.history, reportId, { ...options, createRunner: () => this.reportRunner() })
    this.reportSources = result.outputs.map(dataset => ({ name: dataset.name, rows: dataset.rows, dimensions: viewDimensions(dataset), measures: viewMeasures(dataset) }))
    this.changed()
    return result
  }

  deleteReport(reportId: string): boolean {
    const removed = this.history.enabled && new ReportStore(this.history.dir).remove(reportId)
    this.changed()
    return removed
  }

  private reportRunner(): ReportRunner {
    // The session's own connection: another session may be reading a table of the same name.
    const studio = new Studio(new DatasetStore({ maxRowsPerDataset: Number.POSITIVE_INFINITY, savingsPath: null }), {
      history: this.history,
      memory: this.memory,
      duck: this.duck.fork(),
      formatSql: this.formatSql,
    })
    studio.copyRerunsFrom(this)
    return {
      sessionId: studio.sessionId,
      history: studio.history,
      duck: studio.duck,
      recentSteps: () => studio.recentSteps(),
      getStepDataset: stepId => studio.getStepDataset(stepId),
      runReportNode: (node, { ask }) => studio.runReportNode(node, ask),
      adoptFile: file => studio.adoptUpload(file),
      discard: () => studio.discardSession(),
      audit: (dataset, sql, deep) => auditQueryResult({ sql, dataset, duck: studio.duck, views: studio.queryViews(), deep }),
    }
  }

  /** Rebuilds one table of a report under the id it had, so SQL that reads it by name still does. */
  private async runReportNode(node: ReportNode, ask: string): Promise<StoredDataset> {
    const view = { viewMode: node.viewMode, chartConfig: node.chartConfig, pivotConfig: node.pivotConfig }
    if (node.kind === 'sql') {
      const { dataset } = await this.runQuery({ sql: node.sql!, name: node.name, datasetId: node.datasetId, actor: 'user', why: node.why, ask, connector: node.connector, ...view })
      return dataset
    }
    const load = (sheet?: string) => this.store.loadFromFile(node.file!, node.name, { id: node.datasetId, where: node.where, sheet })
    // A new workbook often names its sheet after the month, so fall back to its first one.
    const loaded = node.sheet ? await load(node.sheet).catch(() => load()) : await load()
    const dataset = this.store.updateView(loaded.id, view) ?? loaded
    this.remember(dataset, { kind: 'file', source: dataset.source, where: node.where })
    this.recordDatasetStep(dataset, { actor: 'user', tool: 'load_file', why: node.why, ask, file: dataset.source, where: node.where, sheet: loaded.loadedSheet })
    return dataset
  }

  /** Copies a file dropped into another session's uploads into this one's, so it is kept as long as this session is. */
  private adoptUpload(file: ReportFile): ReportFile {
    if (!file.path.startsWith(path.join(this.history.dir, UPLOADS_DIR) + path.sep))
      return file
    const saved = this.saveFile(file.name, fs.readFileSync(file.path))
    return { name: file.name, path: saved.path }
  }

  /** Removes the trace and files of a session whose run failed. */
  private discardSession(): void {
    fs.rmSync(this.traceFile, { force: true })
    fs.rmSync(path.join(this.history.dir, UPLOADS_DIR, this.sessionId), { recursive: true, force: true })
  }

  /** The file a drop into this Studio was saved as. */
  uploadedFile(id: string): StudioFile | undefined {
    return this.files.get(id)
  }

  /**
   * Rehydrates ONLY the datasets belonging to THIS session from its saved `historyId` pulls into
   * this Studio's isolated `DatasetStore` (without recording duplicate trace steps or bleeding any
   * datasets from other sessions).
   */
  async hydrateFromHistory(sessionKey = DEFAULT_SESSION_KEY): Promise<number> {
    if (!this.history.enabled)
      return 0
    const seen = new Set<string>()
    let loaded = 0
    for (const step of this.steps) {
      if (!step.datasetId || !step.historyId || seen.has(step.datasetId))
        continue
      seen.add(step.datasetId)
      if (this.store.get(step.datasetId, sessionKey))
        continue
      const entry = this.history.get(step.historyId)
      if (!entry)
        continue
      try {
        const rows = entry.kind === 'file' && !entry.rowsFile
          ? (await this.store.loadFromFile(entry.source, entry.name, { sessionKey, keepExisting: true, where: entry.where })).rows
          : this.history.readRows(entry)
        const ds = this.store.register({
          id: step.datasetId,
          name: step.datasetName ?? entry.name,
          source: entry.source,
          ingestionMode: 'direct',
          rows,
          viewMode: step.viewMode,
          chartConfig: step.chartConfig ?? entry.chartConfig,
          pivotConfig: step.pivotConfig ?? entry.pivotConfig,
          sessionKey,
          keepExisting: true,
        })
        this.pullsByDataset.set(ds.id, entry)
        loaded += 1
      }
      catch {
        // Source file may have moved or rows may exceed saved limit; remaining cells still load cleanly.
      }
    }
    // Activate the newest loaded dataset from this session so the initial view matches where it left off.
    const latest = [...this.steps].reverse().find(s => s.datasetId && this.store.get(s.datasetId, sessionKey))
    if (latest?.datasetId) {
      this.store.updateView(latest.datasetId, {
        ...(latest.viewMode ? { viewMode: latest.viewMode } : {}),
        ...(latest.chartConfig ? { chartConfig: latest.chartConfig } : {}),
        ...(latest.pivotConfig ? { pivotConfig: latest.pivotConfig } : {}),
      }, sessionKey)
    }
    return loaded
  }

  /** SQL as SQLFluff lays it out, once it has; asks for it the first time, and tells the Studio when it lands. */
  private formatted(sql: string, dialect = 'duckdb'): string | undefined {
    const cacheKey = `${dialect}\0${sql}`
    if (!this.formattedSql.has(cacheKey)) {
      this.formattedSql.set(cacheKey, null)
      void this.formatSql(sql, dialect).then((text) => {
        this.formattedSql.set(cacheKey, text)
        if (text)
          this.changed()
      })
    }
    return this.formattedSql.get(cacheKey) ?? undefined
  }

  /** What would let this agent receive Studio messages live, shown while it cannot. */
  setAgentHint(hint: AgentHint | undefined): void {
    this.agentHint = hint
    this.changed()
  }

  /** Whether the agent is in the middle of a turn, as its extension reports it. */
  setAgentBusy(busy: boolean): void {
    if (busy === this.agentBusy)
      return
    this.agentBusy = busy
    this.changed()
  }

  /** The MCP client's name, e.g. `claude-code`, shown in the Studio. */
  setAgentName(name: string | undefined): void {
    this.agentName = name
    this.changed()
  }

  private get traceFile(): string {
    return path.join(this.history.dir, SESSIONS_DIR, `${this.sessionId}.jsonl`)
  }

  private readTraceFile(): TraceStep[] {
    if (!this.history.enabled || !fs.existsSync(this.traceFile))
      return []
    return fs.readFileSync(this.traceFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .slice(-STEPS_IN_MEMORY)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as TraceStep]
        }
        catch {
          return []
        }
      })
  }

  private appendToTraceFile(step: TraceStep): void {
    if (!this.history.enabled)
      return
    try {
      fs.mkdirSync(path.dirname(this.traceFile), { recursive: true })
      fs.appendFileSync(this.traceFile, `${JSON.stringify(step)}\n`)
      if (fs.statSync(this.traceFile).size > TRACE_FILE_MAX_BYTES)
        this.rewriteTraceFile()
    }
    catch (error) {
      console.error(`[tinypivot-mcp] Could not save the Studio trace: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Deletes a table the user made with their own SQL, and its steps from the trace. Only the
   * user's own: a table any agent step used stays, so the record of what the agent did is whole.
   */
  removeUserDataset(datasetId: string): void {
    const steps = this.steps.filter(step => step.datasetId === datasetId)
    if (steps.length === 0 || steps.some(step => step.actor !== 'user'))
      throw new Error('Only a table you made with your own SQL can be deleted.')
    this.steps = this.steps.filter(step => step.datasetId !== datasetId)
    this.store.remove(datasetId)
    this.rewriteTraceFile()
    this.changed()
  }

  private rewriteTraceFile(): void {
    if (!this.history.enabled)
      return
    try {
      fs.mkdirSync(path.dirname(this.traceFile), { recursive: true })
      fs.writeFileSync(this.traceFile, this.steps.map(s => `${JSON.stringify(s)}\n`).join(''))
    }
    catch (error) {
      console.error(`[tinypivot-mcp] Could not save the Studio trace: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Adds a step to the trace and returns it. */
  record(step: Omit<TraceStep, 'id' | 'at'>): TraceStep {
    const full: TraceStep = { id: nextId('step'), at: new Date().toISOString(), ...step }
    this.steps.push(full)
    if (this.steps.length > STEPS_IN_MEMORY)
      this.steps = this.steps.slice(-STEPS_IN_MEMORY)
    this.appendToTraceFile(full)
    this.changed()
    return full
  }

  /** Records a step about a dataset, filling in its name, size, columns, fingerprint, view and saved pull. */
  recordDatasetStep(dataset: StoredDataset, step: Pick<TraceStep, 'actor' | 'tool' | 'why' | 'ask' | 'sql' | 'file' | 'where' | 'sheet' | 'transforms' | 'agentTrace'>): TraceStep {
    const source = step.file ? sourceFile(step.file) : undefined
    return this.record({
      ...step,
      ...(step.ask?.trim() ? { ask: step.ask.trim().slice(0, ASK_MAX_CHARS) } : { ask: undefined }),
      datasetId: dataset.id,
      datasetName: dataset.name,
      rows: dataset.rows.length,
      columns: dataset.columns.map(column => column.name),
      fingerprint: fingerprintRows(dataset.rows),
      ...(source ? { source } : {}),
      view: describeView(dataset),
      viewMode: dataset.viewMode,
      ...(dataset.chartConfig ? { chartConfig: structuredClone(dataset.chartConfig) } : {}),
      ...(dataset.pivotConfig ? { pivotConfig: structuredClone(dataset.pivotConfig) } : {}),
      historyId: this.pullsByDataset.get(dataset.id)?.id,
    })
  }

  /**
   * Shows a step's dataset as it was right after the step, reopening it from history when it is
   * no longer loaded; `viewMode` shows it another way, e.g. its rows. Looking is not a step, so
   * nothing is recorded.
   */
  async showStep(stepId: string, options: { viewMode?: DataGridViewMode, sessionKey?: string } = {}): Promise<StoredDataset> {
    const sessionKey = options.sessionKey ?? DEFAULT_SESSION_KEY
    const step = this.steps.find(s => s.id === stepId)
    if (!step?.datasetId)
      throw new Error('That step has no data to show.')
    let dataset = this.store.get(step.datasetId, sessionKey)
    if (!dataset) {
      if (!step.historyId)
        throw new Error('That data is no longer loaded and was not saved to history.')
      dataset = await this.reopen(step.historyId, { actor: 'user', sessionKey, record: false })
    }
    const viewMode = options.viewMode ?? step.viewMode
    return this.store.updateView(dataset.id, {
      ...(viewMode ? { viewMode } : {}),
      ...(step.chartConfig ? { chartConfig: { ...step.chartConfig, seriesField: step.chartConfig.seriesField } } : {}),
      ...(step.pivotConfig ? { pivotConfig: step.pivotConfig } : {}),
    }, sessionKey) ?? dataset
  }

  recentSteps(limit = STEPS_IN_MEMORY): TraceStep[] {
    return this.steps.slice(-limit)
  }

  /** Saves a pull to history and remembers which entry backs the dataset. */
  remember(dataset: StoredDataset, input: RecordInput): HistoryEntry | null {
    const entry = this.history.record(dataset, input)
    if (entry)
      this.pullsByDataset.set(dataset.id, entry)
    return entry
  }

  /** Loaded datasets as tables SQL can read, named by dataset id. */
  queryViews(sessionKey = DEFAULT_SESSION_KEY): Array<{ name: string, from: string }> {
    return this.store.listMetadata(sessionKey).flatMap((meta) => {
      const entry = this.pullsByDataset.get(meta.id)
      const from = entry && historyTableExpression(entry, this.history.rowsPath(entry), this.history.parquetPath(entry))
      return from ? [{ name: meta.id, from }] : []
    })
  }

  /** Local file path an external Python/DuckDB process can read directly for a loaded dataset, if available. */
  handoffPath(datasetId: string): string | undefined {
    const entry = this.pullsByDataset.get(datasetId)
    if (!entry)
      return undefined
    const parquet = this.history.parquetPath(entry)
    if (parquet && fs.existsSync(parquet))
      return parquet
    const rows = this.history.rowsPath(entry)
    if (rows && fs.existsSync(rows))
      return rows
    if (entry.kind === 'file' && !entry.where?.length && !entry.source.toLowerCase().endsWith('.xlsx') && fs.existsSync(entry.source))
      return entry.source
    return undefined
  }

  /**
   * Materializes a loaded dataset as a typed Parquet file inside the history directory so external
   * Python/DuckDB processes can read it directly without re-parsing large .xlsx workbooks.
   * Falls back to undefined (never throwing) if history is disabled or DuckDB isn't ready within budget.
   */
  async materializeParquet(datasetId: string, sessionKey = DEFAULT_SESSION_KEY, timeoutMs = 1500): Promise<string | undefined> {
    if (!this.history.enabled)
      return undefined
    const entry = this.pullsByDataset.get(datasetId)
    if (!entry || entry.rows === 0)
      return undefined
    const existing = this.history.parquetPath(entry)
    if (existing && fs.existsSync(existing))
      return existing
    const views = this.queryViews(sessionKey)
    if (!views.some(v => v.name === datasetId))
      return undefined
    try {
      if (await withinBudget(this.duck.prepare(), timeoutMs) === 'pending')
        return undefined
      const filename = `${entry.id}.parquet`
      const outPath = path.join(this.history.dir, filename)
      await this.duck.exportParquet(views, datasetId, outPath)
      return this.history.attachParquet(entry, filename)
    }
    catch {
      return undefined
    }
  }

  /** Runs read-only SQL on the resolved connector (connected warehouse or local DuckDB), loads the result, saves it and records the step. */
  async runQuery(input: StudioQueryInput): Promise<{ dataset: StoredDataset, truncated: boolean, connectorId: string, connectorLabel: string }> {
    const sessionKey = input.sessionKey ?? DEFAULT_SESSION_KEY
    const viewStep = input.viewFromStepId ? this.steps.find(s => s.id === input.viewFromStepId) : undefined
    const result = await this.runStepSql(viewStep?.tool, input.sql, sessionKey, {
      requestedConnector: input.connector,
      datasetId: viewStep?.datasetId,
    })
    const recordedTool = result.connectorId === 'duckdb' ? 'query' : result.connectorId
    const dataset = this.store.register({
      id: input.datasetId,
      name: input.name ?? (input.actor === 'user' ? 'Your query' : 'SQL query'),
      source: input.sql,
      ingestionMode: 'direct',
      rows: result.rows,
      viewMode: input.viewMode,
      pivotConfig: input.pivotConfig,
      chartConfig: input.chartConfig,
      sessionKey,
      keepExisting: input.keepExisting ?? true,
    })
    const shown = this.keepViewOf(input.viewFromStepId, dataset, sessionKey) ?? dataset
    this.remember(shown, {
      kind: 'query',
      source: input.sql,
      ...(input.agentTrace?.length ? { agentTrace: input.agentTrace } : {}),
    })
    this.recordDatasetStep(shown, {
      actor: input.actor,
      tool: recordedTool,
      why: input.why,
      ask: input.ask,
      sql: input.sql,
      ...(input.agentTrace?.length ? { agentTrace: input.agentTrace } : {}),
    })
    return { dataset: shown, truncated: result.truncated, connectorId: result.connectorId, connectorLabel: result.connectorLabel }
  }

  /**
   * Non-mutating lookup of a step's dataset (for rendering historical cells in Notebook view),
   * reopening from history if no longer in memory without switching the active dataset.
   */
  /**
   * Reads the dataset behind one trace step WITHOUT mutating the live store's active dataset.
   * When a step has its own `historyId` that differs from whatever currently occupies `datasetId`
   * in memory, reads that exact historical snapshot cleanly so exports and step previews never drift.
   */
  async getStepDataset(stepId: string, sessionKey = DEFAULT_SESSION_KEY): Promise<{ step: TraceStep, dataset: StoredDataset }> {
    const step = this.steps.find(s => s.id === stepId)
    if (!step?.datasetId)
      throw new Error('That step has no data to show.')
    const live = this.store.get(step.datasetId, sessionKey)
    const livePullId = this.pullsByDataset.get(step.datasetId)?.id
    if (live && (!step.historyId || !livePullId || livePullId === step.historyId))
      return { step, dataset: live }

    if (step.historyId) {
      const entry = this.history.get(step.historyId)
      if (entry) {
        const rows = this.history.readRows(entry)
        const isolated = new DatasetStore({ maxRowsPerDataset: Number.POSITIVE_INFINITY })
        const dataset = isolated.register({
          name: entry.name ?? step.datasetName ?? step.datasetId,
          source: entry.source,
          ingestionMode: 'direct',
          rows,
          viewMode: step.viewMode ?? (entry.chartConfig ? 'chart' : entry.pivotConfig ? 'pivot' : 'grid'),
          chartConfig: step.chartConfig ?? entry.chartConfig,
          pivotConfig: step.pivotConfig ?? entry.pivotConfig,
        })
        return { step, dataset }
      }
    }

    if (live)
      return { step, dataset: live }
    throw new Error('That data is no longer loaded and was not saved to history.')
  }

  /**
   * Edits an existing step's SQL in place while preserving its prior version in `step.revisions`.
   * Later agent chats append new steps while keeping this step's edited SQL, rows, and revisions intact.
   */
  async updateStepSql(
    stepId: string,
    sql: string,
    options: { name?: string, sessionKey?: string, connector?: string } = {},
  ): Promise<{ step: TraceStep, dataset: StoredDataset, truncated: boolean, connectorId: string, connectorLabel: string }> {
    const step = this.steps.find(s => s.id === stepId)
    if (!step)
      throw new Error('That step is no longer in the trace.')
    const sessionKey = options.sessionKey ?? DEFAULT_SESSION_KEY
    const prevSql = step.sql ?? (step.file ? fileStepSql(step.file, step.where) : undefined)
    const result = await this.runStepSql(step.tool, sql, sessionKey, {
      requestedConnector: options.connector,
      datasetId: step.datasetId,
    })
    const dataset = this.store.register({
      name: options.name ?? step.datasetName ?? 'Edited query',
      source: sql,
      ingestionMode: 'direct',
      rows: result.rows,
      viewMode: step.viewMode,
      pivotConfig: step.pivotConfig,
      chartConfig: step.chartConfig,
      sessionKey,
      keepExisting: true,
    })
    const shown = this.keepViewOf(stepId, dataset, sessionKey) ?? dataset
    const entry = this.remember(shown, { kind: 'query', source: sql })

    const revision: StepRevision = {
      at: step.editedAt ?? step.at,
      actor: step.editedAt ? 'user' : step.actor,
      ...(prevSql ? { sql: prevSql } : {}),
      ...(step.datasetId ? { datasetId: step.datasetId } : {}),
      ...(typeof step.rows === 'number' ? { rows: step.rows } : {}),
      ...(step.fingerprint ? { fingerprint: step.fingerprint } : {}),
      note: 'SQL edited',
    }
    step.revisions = [...(step.revisions ?? []), revision].slice(-20)
    if (result.connectorId !== 'duckdb')
      step.tool = result.connectorId
    step.sql = sql
    step.datasetId = shown.id
    step.datasetName = shown.name
    step.rows = shown.rows.length
    step.columns = shown.columns.map(column => column.name)
    step.fingerprint = fingerprintRows(shown.rows)
    step.view = describeView(shown)
    step.viewMode = shown.viewMode
    step.chartConfig = shown.chartConfig ? structuredClone(shown.chartConfig) : undefined
    step.pivotConfig = shown.pivotConfig ? structuredClone(shown.pivotConfig) : undefined
    step.historyId = entry?.id ?? step.historyId
    step.editedAt = new Date().toISOString()

    this.rewriteTraceFile()
    const editedSources = extractSqlLineage(sql).sources
    if (editedSources.length > 0) {
      const compactSql = sql.replace(/\s+/g, ' ').trim().slice(0, 180)
      this.memory.recordLesson({
        tableHint: editedSources[0],
        key: `edit:${editedSources[0].toLowerCase()}`,
        kind: 'user_edit',
        summary: `User-edited SQL for ${editedSources[0]}: \`${compactSql}\``,
      })
    }
    this.changed()
    return { step, dataset: shown, truncated: result.truncated, connectorId: result.connectorId, connectorLabel: result.connectorLabel }
  }

  /** Restores a step to a previous revision from `step.revisions` while preserving the current state in history. */
  async restoreStepRevision(
    stepId: string,
    revisionIndex: number,
    sessionKey = DEFAULT_SESSION_KEY,
  ): Promise<{ step: TraceStep, dataset?: StoredDataset }> {
    const step = this.steps.find(s => s.id === stepId)
    if (!step)
      throw new Error('That step is no longer in the trace.')
    const target = step.revisions?.[revisionIndex]
    if (!target)
      throw new Error('That revision is no longer available.')

    const currentRev: StepRevision = {
      at: step.editedAt ?? step.at,
      actor: 'user',
      ...(step.sql ? { sql: step.sql } : {}),
      ...(step.datasetId ? { datasetId: step.datasetId } : {}),
      ...(typeof step.rows === 'number' ? { rows: step.rows } : {}),
      ...(step.fingerprint ? { fingerprint: step.fingerprint } : {}),
      note: 'Before restore',
    }
    step.revisions = [...(step.revisions ?? []), currentRev].slice(-20)
    step.editedAt = new Date().toISOString()

    let dataset: StoredDataset | undefined
    if (target.datasetId && this.store.get(target.datasetId, sessionKey)) {
      dataset = this.store.get(target.datasetId, sessionKey)
      step.sql = target.sql
      step.datasetId = dataset!.id
      step.datasetName = dataset!.name
      step.rows = dataset!.rows.length
      step.columns = dataset!.columns.map(c => c.name)
      step.fingerprint = fingerprintRows(dataset!.rows)
      step.view = describeView(dataset!)
    }
    else if (target.sql) {
      const result = await this.runStepSql(step.tool, target.sql, sessionKey, { datasetId: step.datasetId })
      dataset = this.store.register({
        name: step.datasetName ?? 'Restored query',
        source: target.sql,
        ingestionMode: 'direct',
        rows: result.rows,
        viewMode: step.viewMode,
        pivotConfig: step.pivotConfig,
        chartConfig: step.chartConfig,
        sessionKey,
        keepExisting: true,
      })
      this.remember(dataset, { kind: 'query', source: target.sql })
      step.sql = target.sql
      step.datasetId = dataset.id
      step.rows = dataset.rows.length
      step.columns = dataset.columns.map(c => c.name)
      step.fingerprint = fingerprintRows(dataset.rows)
      step.view = describeView(dataset)
    }

    this.rewriteTraceFile()
    this.changed()
    return { step, dataset }
  }

  /** Gives `dataset` the view of the step's dataset when every field that view uses is in the result. */
  private keepViewOf(stepId: string | undefined, dataset: StoredDataset, sessionKey: string): StoredDataset | undefined {
    const step = stepId ? this.steps.find(s => s.id === stepId) : undefined
    const source = step?.datasetId ? this.store.get(step.datasetId, sessionKey) : undefined
    if (!source)
      return undefined
    const columns = new Set(dataset.columns.map(column => column.name))
    const fields = viewFields(source)
    if (fields.length === 0 || !fields.every(field => columns.has(field)))
      return undefined
    return this.store.updateView(dataset.id, {
      viewMode: source.viewMode,
      // Set the series explicitly, so one picked for the new result does not survive the merge.
      ...(source.chartConfig ? { chartConfig: { ...source.chartConfig, seriesField: source.chartConfig.seriesField } } : {}),
      ...(source.pivotConfig ? { pivotConfig: source.pivotConfig } : {}),
    }, sessionKey)
  }

  /** Reopens a saved pull without re-querying, and records the step. */
  async reopen(id: string, options: { actor: StepActor, why?: string, sessionKey?: string, record?: boolean }): Promise<StoredDataset> {
    const entry = this.history.get(id)
    if (!entry)
      throw new Error(`No saved pull "${id}".`)
    const sessionKey = options.sessionKey ?? DEFAULT_SESSION_KEY
    const dataset = entry.kind === 'file' && !entry.rowsFile
      ? await this.store.loadFromFile(entry.source, entry.name, { sessionKey, keepExisting: true, where: entry.where })
      : this.store.register({ name: entry.name, source: entry.source, ingestionMode: 'direct', rows: this.history.readRows(entry), sessionKey, keepExisting: true })
    this.store.updateView(dataset.id, {
      ...(entry.chartConfig ? { chartConfig: entry.chartConfig } : {}),
      ...(entry.pivotConfig ? { pivotConfig: entry.pivotConfig } : {}),
    }, sessionKey)
    this.pullsByDataset.set(dataset.id, entry)
    if (options.record === false)
      return dataset
    this.recordDatasetStep(dataset, {
      actor: options.actor,
      tool: 'history',
      why: options.why,
      ...(entry.agentTrace?.length ? { agentTrace: entry.agentTrace } : {}),
      ...(entry.kind === 'file'
        ? { file: entry.source, where: entry.where, ...(entry.sql ? { sql: entry.sql } : {}) }
        : { sql: entry.kind === 'data' ? entry.sql : entry.source }),
    })
    return dataset
  }

  /**
   * Saves a file the user dropped into the Studio, in this conversation's uploads folder, and
   * returns how a message can refer to it. Only files saved here can be attached to a message.
   */
  saveFile(name: string, bytes: Buffer): StudioFile {
    // A folder per file, so two with one name both keep it.
    const dir = path.join(this.history.dir, UPLOADS_DIR, this.sessionId, nextId('drop'))
    fs.mkdirSync(dir, { recursive: true })
    const safeName = path.basename(name).replace(/[^\w.-]+/g, '-').slice(-120) || 'file'
    const file: StudioFile = {
      id: nextId('file'),
      name: path.basename(name).slice(0, 200) || 'file',
      kind: fileKind(name),
      bytes: bytes.length,
      path: path.join(dir, safeName),
    }
    fs.writeFileSync(file.path, bytes)
    this.files.set(file.id, file)
    return file
  }

  /**
   * Sends the user's message straight into the agent's conversation. Throws when no live
   * connector takes it: the Studio only offers to send when the agent can receive.
   */
  addNote(text: string, options: { stepId?: string, attachment?: NoteAttachment, fileIds?: string[] } = {}): StudioNote {
    const attachment = options.attachment && { label: options.attachment.label.slice(0, 120), text: options.attachment.text.slice(0, ATTACHMENT_MAX_CHARS) }
    const files = (options.fileIds ?? []).flatMap(id => this.files.get(id) ?? [])
    const note: StudioNote = {
      id: nextId('note'),
      at: new Date().toISOString(),
      text: text.trim(),
      ...(options.stepId ? { stepId: options.stepId } : {}),
      ...(attachment ? { attachment } : {}),
      ...(files.length ? { files } : {}),
    }
    if (!this.agent.push(note, this.describeNote(note)))
      throw new Error(`${this.agentName ? agentLabel(this.agentName) : 'Your agent'} cannot receive messages from the Studio. Ask in your terminal instead.`)
    const attached = [attachment?.label, ...files.map(file => file.name)].filter(Boolean)
    this.record({ actor: 'user', tool: 'note', why: note.text, ...(attached.length ? { view: `with ${attached.join(', ')}` } : {}) })
    return note
  }

  /** How a message reads to the agent: where it came from, the text, the step it is about, and any attached data. */
  describeNote(note: StudioNote): string {
    const step = note.stepId ? this.steps.find(s => s.id === note.stepId) : undefined
    const lines = [`Message from the user in TinyPivot Studio: ${note.text}`]
    if (step)
      lines.push(`About the step "${step.why ?? step.view ?? step.tool}"${step.datasetId ? ` on dataset \`${step.datasetId}\`` : ''}${step.sql ? `, SQL: ${step.sql.replace(/\s+/g, ' ')}` : ''}`)
    if (note.attachment)
      lines.push(`Attached (${note.attachment.label}):`, note.attachment.text)
    for (const file of note.files ?? [])
      lines.push(FILE_LINES[file.kind](file.path))
    return lines.join('\n')
  }

  /**
   * The agent's answer to a Studio or paired-terminal question, recorded where the user reads it,
   * with each number it quotes checked against the data loaded since the user last asked something.
   */
  reply(text: string, sessionKey = DEFAULT_SESSION_KEY, options: { ask?: string } = {}): TraceStep {
    const answer = studioAnswer(text)
    const ask = options.ask?.trim().slice(0, 300) || undefined
    const lastRun = groupRuns(this.steps).at(-1)
    const attachAsk = ask && ask !== lastRun?.prompt ? ask : undefined
    const claims = checkClaims(answer, [...this.datasetsSinceLastAsk(sessionKey), ...this.reportSources])
    return this.record({
      actor: 'agent',
      tool: 'reply',
      why: answer,
      ...(attachAsk ? { ask: attachAsk } : {}),
      ...(claims.length ? { claims } : {}),
    })
  }

  /**
   * The datasets the current question has used, newest first: the question as the Studio shows
   * it, so an agent that repeats the request on each step still has its earlier steps checked.
   */
  private datasetsSinceLastAsk(sessionKey: string): ClaimSource[] {
    const question = groupRuns(this.steps).at(-1)?.steps ?? []
    const ids = new Set(question.flatMap(step => (step.datasetId ? [step.datasetId] : [])))
    if (ids.size === 0) {
      const active = this.store.get(undefined, sessionKey)
      if (active)
        ids.add(active.id)
    }
    return [...ids].reverse().flatMap((id) => {
      const dataset = this.store.get(id, sessionKey)
      return dataset ? [{ name: dataset.name, rows: dataset.rows, dimensions: viewDimensions(dataset), measures: viewMeasures(dataset) }] : []
    })
  }

  /**
   * Enriches the latest turn's dataset steps with upstream data-source & filtering tool calls
   * pushed live by an agent harness plugin/hook (Claude Code Stop hook, OpenCode plugin, pi extension).
   */
  ingestAgentToolCalls(rawCalls: RawAgentToolCall[]): boolean {
    if (!Array.isArray(rawCalls) || rawCalls.length === 0)
      return false
    const activeTurn = groupRuns(this.steps).at(-1)?.steps ?? this.steps
    const candidates = activeTurn.filter(s => s.tool === 'load_file' || s.tool === 'load_data' || s.tool === 'query')
    if (candidates.length === 0)
      return false

    let updated = false
    for (const step of candidates) {
      const harvested = extractAgentTraceFromCalls(rawCalls, {
        targetFile: step.file,
        datasetColumns: step.columns,
      })
      if (harvested.items.length === 0)
        continue

      const merged = mergeTraceItems(step.agentTrace ?? [], harvested.items)
      const traceGrew = merged.length > (step.agentTrace?.length ?? 0)
      const shouldPromoteSql = !step.sql?.trim()
        && (step.tool === 'load_file' || step.tool === 'load_data')
        && Boolean(harvested.producingSql?.sql)

      if (!traceGrew && !shouldPromoteSql)
        continue

      step.agentTrace = merged
      if (shouldPromoteSql && harvested.producingSql?.sql)
        step.sql = harvested.producingSql.sql
      if (step.historyId) {
        this.history.updateProvenance(step.historyId, {
          sql: step.sql,
          agentTrace: step.agentTrace,
        })
      }
      updated = true
    }

    if (updated) {
      this.rewriteTraceFile()
      this.changed()
    }
    return updated
  }

  /**
   * Re-checks a step: whether its source file is unchanged, and whether running its SQL again gives
   * the same rows. Results of queries are compared value by value (row order ignored); a file load
   * is compared by row count, since the file reader and SQL may type the same column differently.
   */
  async verifyStep(stepId: string, sessionKey = DEFAULT_SESSION_KEY): Promise<StepCheck[]> {
    const step = this.steps.find(s => s.id === stepId)
    if (!step)
      throw new Error('That step is no longer in the trace.')
    const checks: StepCheck[] = []
    if (step.source)
      checks.push(checkSource(step.source))
    const sql = step.sql ?? (step.file ? fileStepSql(step.file, step.where) : undefined)
    if (sql && step.fingerprint)
      checks.push(await this.checkRerun(sql, step, sessionKey))
    return checks
  }

  private async checkRerun(sql: string, step: TraceStep, sessionKey: string): Promise<StepCheck> {
    const expected = step.fingerprint!
    try {
      const result = await this.runStepSql(step.tool, sql, sessionKey, { datasetId: step.datasetId })
      const again = fingerprintRows(result.rows)
      if (step.tool !== 'query' && result.connectorId === 'duckdb')
        return { kind: 'rerun', ok: again.rows === expected.rows, detail: `The SQL gives ${again.rows.toLocaleString('en-US')} rows again; the load had ${expected.rows.toLocaleString('en-US')}.` }
      const ok = again.rows === expected.rows && again.hash === expected.hash
      return { kind: 'rerun', ok, detail: ok ? `Same ${again.rows.toLocaleString('en-US')} rows, same values.` : `Different result: ${again.rows.toLocaleString('en-US')} rows now, ${expected.rows.toLocaleString('en-US')} then${again.rows === expected.rows ? ', with changed values' : ''}.` }
    }
    catch (error) {
      // When a local CSV file carries upstream warehouse provenance SQL and no live warehouse
      // connector is connected yet, verify the local file snapshot in DuckDB instead of failing.
      if (step.file && step.sql) {
        try {
          const localSql = fileStepSql(step.file, step.where)
          const localRes = await this.duck.run(localSql, this.queryViews(sessionKey))
          const ok = localRes.rows.length === expected.rows
          return {
            kind: 'rerun',
            ok,
            detail: ok
              ? `Local file snapshot reproduces ${localRes.rows.length.toLocaleString('en-US')} rows (connect warehouse to re-run upstream SQL live).`
              : `Local file now has ${localRes.rows.length.toLocaleString('en-US')} rows (expected ${expected.rows.toLocaleString('en-US')}).`,
          }
        }
        catch {}
      }
      return { kind: 'rerun', ok: false, detail: `Could not run it again: ${error instanceof Error ? error.message : String(error)}` }
    }
  }
}

function mergeTraceItems(existing: AgentTraceItem[], incoming: AgentTraceItem[]): AgentTraceItem[] {
  const out = [...existing]
  const sigOf = (item: AgentTraceItem) => `${item.category}|${(item.sql ?? item.code ?? item.title).replace(/\s+/g, ' ').trim().toLowerCase()}`
  const seen = new Set(out.map(sigOf))
  for (const item of incoming) {
    const sig = sigOf(item)
    if (!seen.has(sig)) {
      seen.add(sig)
      out.push(item)
    }
  }
  return out.slice(-28)
}
