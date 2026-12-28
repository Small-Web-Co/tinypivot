import type { ChartConfig, DataGridViewMode, PivotConfig } from '@smallwebco/tinypivot-core'
import type { HistoryEntry, SessionSummary } from './history.js'
import type { RowFilter } from './store.js'

/**
 * What the local server and the browser Studio exchange. Kept free of Node imports so the
 * browser bundle can share it.
 */

/** The header every Studio write must carry. Browsers will not send it cross-site without a preflight the server never grants. */
export const STUDIO_HEADER = 'x-tinypivot'

export type StepActor = 'agent' | 'user'

export interface StepRevision {
  at: string
  actor: StepActor
  sql?: string
  datasetId?: string
  rows?: number
  fingerprint?: Fingerprint
  note?: string
}

export interface TraceStep {
  id: string
  at: string
  actor: StepActor
  /** The tool or Studio action, e.g. `query`, `configure_chart`, `history`. */
  tool: string
  /** Why the step was taken, in the agent's (or user's) words. */
  why?: string
  datasetId?: string
  datasetName?: string
  rows?: number
  sql?: string
  /** ISO timestamp when the user last edited this step's SQL in place. */
  editedAt?: string
  /** Prior versions preserved whenever this step's SQL is edited. */
  revisions?: StepRevision[]
  file?: string
  where?: RowFilter[]
  /** For a load from a workbook: the sheet that was read. */
  sheet?: string
  /** What is shown, e.g. "line chart: sum(mrr) by month, split by year". */
  view?: string
  /** The view as it was after this step, so opening the step shows exactly that. */
  viewMode?: DataGridViewMode
  chartConfig?: Partial<ChartConfig>
  pivotConfig?: Partial<PivotConfig>
  historyId?: string
  /** The user's request this step serves, in their words, when the agent passed it along. */
  ask?: string
  /** Column names of the result. */
  columns?: string[]
  /** The result's size and content hash (row order ignored), so a rerun can show it reproduces. */
  fingerprint?: Fingerprint
  /** For a load from a file: the file as it was then, so the Studio can tell whether it changed. */
  source?: SourceFile
  /** Post-SQL data transforms (Python/TypeScript scripts, forecasts, statistical analyses) shown below SQL. */
  transforms?: TransformStep[]
  /** Upstream agent trace steps related to data sources, queries, file development, and filtering. */
  agentTrace?: AgentTraceItem[]
  /** For an answer: each number it quotes and whether the data backs it. */
  claims?: Claim[]
}

export type AgentTraceCategory = 'source' | 'query' | 'filter' | 'export' | 'transform' | 'inspect'

export interface AgentTraceItem {
  id: string
  category: AgentTraceCategory
  /** Compact engine or action badge, e.g. `SNOWFLAKE`, `POSTGRES → CSV`, `PYTHON`, `SHELL FILTER`, `PRE-FILTER`. */
  badge: string
  /** Originating agent tool name (e.g. `Bash`, `mcp__...`, `python3`, `load_file`). */
  tool: string
  /** Concise scannable 1-line summary of what was done. */
  title: string
  /** Upstream data sources (fully-qualified warehouse tables or input files) touched by this step. */
  sources?: string[]
  /** Explicit filter predicates / exclusions applied in this step. */
  filters?: string[]
  /** Output file path written or exported by this step, when applicable. */
  outputFile?: string
  /** Extracted SQL statement run in this step (directly inspectable in the SQL editor). */
  sql?: string
  /** SQL dialect label when `sql` is present (`Snowflake SQL`, `PostgreSQL SQL`, `DuckDB SQL`, etc.). */
  dialect?: string
  /** Non-SQL code or command (Python script, shell pipeline) when relevant. */
  code?: string
  /** Language tag for `code` (`python`, `bash`, `sql`, `typescript`). */
  language?: string
  /** Compact outcome summary when known (e.g. `10,120 rows`, `2023-01-01..2026-11-30`). */
  outcome?: string
}

export interface TransformStep {
  label: string
  language?: string
  summary?: string
  code?: string
}

export interface Fingerprint {
  rows: number
  hash: string
}

export interface SourceFile {
  file: string
  bytes: number
  modifiedAt: string
}

/**
 * A number quoted in an answer. `found`: a cell, total or share in the data rounds to it.
 * `not-found`: nothing does. `unchecked`: a percentage that is not a share, such as a growth rate.
 */
export interface Claim {
  text: string
  status: 'found' | 'not-found' | 'unchecked'
  where?: string
}

/** The result of re-checking a step: did the source stay put, and does the SQL give the same rows again. */
export interface StepCheck {
  kind: 'source' | 'rerun'
  ok: boolean
  detail: string
}

/** Data the user sends along with a message: a selected row, a drilled-into slice, a view. */
export interface NoteAttachment {
  label: string
  text: string
}

/** A file the user dropped into the Studio, saved where the agent can read it. */
export interface StudioFile {
  id: string
  name: string
  /** `data` the agent can load with load_file, an `image` it can look at, or any other `file`. */
  kind: 'data' | 'image' | 'file'
  bytes: number
  path: string
}

/** A message from the Studio, sent straight into the agent's conversation. */
export interface StudioNote {
  id: string
  at: string
  text: string
  stepId?: string
  attachment?: NoteAttachment
  files?: StudioFile[]
}

/** How the user can make their agent take Studio messages live: a sentence, and a command to copy if there is one. */
export interface AgentHint {
  text: string
  command?: string
}

/** An active SQL execution engine available to Studio's Save & Run toolbar (DuckDB + connected warehouses). */
export interface SqlConnectorInfo {
  /** Engine id (`'duckdb'`, `'query_snowflake'`, `'query_bigquery'`, `'query_postgres'`, etc.). */
  id: string
  /** Short human label shown in the Studio SQL toolbar (e.g. `'Snowflake'`, `'DuckDB'`). */
  label: string
  /** SQLFluff dialect id (`'snowflake'`, `'bigquery'`, `'postgres'`, `'duckdb'`, etc.). */
  dialect: string
}

/** What the browser Studio shows: the trace, saved pulls, isolated session info and how to reach the agent. */
export interface StudioSnapshot {
  /** Which isolated session this snapshot belongs to. */
  sessionId: string
  /** The live agent's session id, or `null` when running standalone (`tinypivot-mcp studio`). */
  liveSessionId: string | null
  /** Whether this session is pinned (kept forever, exempt from 30-day automatic pruning). */
  pinned: boolean
  /** Saved sessions on disk that the user can open in full isolation. */
  sessions: SessionSummary[]
  /**
   * Each step, with the SQL that reproduces it when there is one (file loads and inherited
   * chart/pivot views included), and that SQL laid out by SQLFluff once it has been (absent
   * without SQLFluff: the browser formats it). `sqlTool` records the originating SQL tool when
   * SQL was inherited by a chart/pivot step so dialect labels and formatting stay accurate.
   */
  steps: Array<TraceStep & { editableSql?: string, formattedSql?: string, sqlTool?: string }>
  history: HistoryEntry[]
  historyEnabled: boolean
  /** Ids of the datasets loaded right now in THIS isolated session, so a step can open its dataset directly. */
  loadedIds: string[]
  /** SQL connectors available to execute edits in Studio (always includes DuckDB, plus any configured warehouses). */
  connectors?: SqlConnectorInfo[]
  /** The agent the Studio talks to, and the ways it reaches it live right now (empty: the Studio cannot message it). */
  agent: { name?: string, live: string[], busy: boolean, hint?: AgentHint }
  /** Every saved report, most recently run first. */
  reports: ReportSummary[]
  /** The tables this session could save as a report. */
  reportable: ReportOutput[]
  /** Set when this session is one run of a saved report. */
  reportRun?: ReportRunView
}

/** One chart, pivot or table a report rebuilds. */
export interface ReportOutput {
  datasetId: string
  name: string
  view: string
}

export interface ReportFile {
  name: string
  path: string
}

export interface ReportSummary {
  id: string
  name: string
  outputs: number
  /** The files the last run read. Empty for a report that only queries a warehouse. */
  files: ReportFile[]
  lastRunAt: string
  /** The session that shows the last run. */
  lastSessionId: string
  runs: number
}

/** How one output differs from the run before it. */
export interface ReportChange {
  datasetId: string
  name: string
  status: 'changed' | 'same' | 'new'
  direction?: 'up' | 'down'
  headline: string
  /** What moved the number, periods that were restated, groups that came or went. */
  details: string[]
}

export interface ReportRunView {
  reportId: string
  name: string
  at: string
  /** When the run it is compared with was made; absent on the first. */
  comparedAt?: string
  files: ReportFile[]
  comparedFiles?: ReportFile[]
  changes: ReportChange[]
  /** What to check before trusting the numbers: fixed dates, columns that changed type, audit findings. */
  warnings: string[]
}
