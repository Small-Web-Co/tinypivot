import type { ChartConfig, PivotConfig } from '@smallwebco/tinypivot-core'
import type { LineageGraphNode, LineageStep, WorkupStage } from '../src/lineage'
import type { AgentTraceItem, SqlConnectorInfo, StepRevision, TransformStep } from '../src/studio-protocol'
import { SQLDialect, sql as sqlLanguage } from '@codemirror/lang-sql'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Compartment, Prec } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { basicSetup, EditorView } from 'codemirror'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatCodeForDisplay } from '../src/code-trace'
import { buildStepLineage, collectDataAndFilterTrace, composeFullWorkupSql, summarizeTraceOverview } from '../src/lineage'
import { buildReactSnippet } from './chartTransform'
import { postToStudio } from './companionApi'
import { LineageGraph } from './LineageGraph'
import { formatSql, sqlName, sqlOneLine } from './sqlFormat'

/**
 * Inline, collapsible Code pane:
 * - `SQL`: DuckDB read-only SQL editor. When attached to a step, "Save & Run" updates that step
 *   in place while preserving prior SQL versions in `step.revisions` across later chat turns.
 * - `Chart JS`: Minimal, easy-to-read FYI showing how TinyPivot's JS/TS layer aggregates, sorts,
 *   and renders the SQL rows into the active Chart or Pivot table, with 1-click Copy TS.
 */

export interface WorkbenchTable {
  /** What SQL calls the table: the dataset id. */
  id: string
  name: string
  columns: string[]
  /** The SQL that made the table, formatted, for the user to start from. */
  sql?: string
  /** Made by the user's own SQL, so they may delete it. */
  mine?: boolean
}

interface SqlPaneProps {
  /** Which isolated session SQL edits and removals target. */
  sessionId?: string
  /** Active step's SQL, synced into the editor when `syncKey` changes. */
  sql: string
  /** True when `sql` was already laid out by SQLFluff on the server. */
  sqlFormattedByFluff?: boolean
  /** Originating tool name (e.g. `query_snowflake`) for dialect badge and SQLFluff dialect. */
  sqlTool?: string
  /** Changes when the user switches steps or clicks New SQL. */
  syncKey: string
  /** The step being edited: Save & Run updates this step in place (preserving revisions); New forks a new step. */
  fromStepId?: string
  /** Timestamp if the active step has been edited in place. */
  stepEditedAt?: string
  /** Prior revisions saved on the active step. */
  stepRevisions?: StepRevision[]
  /** Active step and all session steps for computing proof-of-work lineage & upstream raw-row links. */
  activeStep?: LineageStep
  allSteps?: LineageStep[]
  connectors?: SqlConnectorInfo[]
  agentLive?: boolean
  agentName?: string
  onAskAgent?: (text: string, fallbackCopy?: string) => void | Promise<void>
  onOpenStepById?: (stepId: string) => void
  /** Active dataset & chart/pivot metadata for the read-only Lineage / Proof-of-Work tab. */
  datasetId?: string
  rowCount: number
  columnCount: number
  datasetName: string
  visualMode: 'chart' | 'pivot'
  chartConfig?: Partial<ChartConfig>
  pivotConfig?: Partial<PivotConfig>
  filterFields?: string[]
  onRestoreRevision: (revisionIndex: number) => Promise<void>

  tables: WorkbenchTable[]
  tablesWidth: number
  onResizeTablesWidth: (width: number) => void
  collapsed: boolean
  onToggleCollapse: () => void
  onExpand: () => void
  onNewSql: () => void
  notify: (message: string) => void
  draggableHeaderProps: React.HTMLAttributes<HTMLElement>
}

/** DuckDB functions offered as the user types, beside SQL keywords and the loaded tables. */
const DUCKDB_FUNCTIONS = [
  'sum',
  'avg',
  'count',
  'min',
  'max',
  'median',
  'mode',
  'quantile_cont',
  'stddev',
  'approx_count_distinct',
  'arg_max',
  'arg_min',
  'first',
  'last',
  'list',
  'string_agg',
  'coalesce',
  'nullif',
  'greatest',
  'least',
  'round',
  'abs',
  'try_cast',
  'date_trunc',
  'date_part',
  'date_diff',
  'strftime',
  'strptime',
  'year',
  'month',
  'quarter',
  'current_date',
  'now',
  'lower',
  'upper',
  'trim',
  'length',
  'concat',
  'replace',
  'split_part',
  'regexp_matches',
  'regexp_replace',
  'unnest',
  'row_number',
  'rank',
  'dense_rank',
  'ntile',
  'lag',
  'lead',
  'read_csv',
  'read_parquet',
  'read_json_auto',
]

/** SQL as DuckDB speaks it, for highlighting and completion. */
const DuckDB = SQLDialect.define({ builtin: [...DUCKDB_FUNCTIONS, 'qualify', 'exclude', 'pivot', 'unpivot', 'ilike'].join(' ') })

/** Where a new query starts: the active dataset (or newest table), never silently truncating with LIMIT. */
export function starterSql(tables: WorkbenchTable[], activeDatasetId?: string): string {
  const target = (activeDatasetId && tables.find(t => t.id === activeDatasetId)?.id)
    ?? (activeDatasetId || undefined)
    ?? tables.at(-1)?.id
  return target ? `SELECT *\nFROM ${sqlName(target)}` : ''
}

const SQL_FONT_STORAGE_KEY = 'tinypivot:sql-font-size'
const SQL_FONT_MIN = 10
const SQL_FONT_MAX = 22
const SQL_FONT_DEFAULT = 13

function loadSqlFontSize(): number {
  try {
    const raw = Number(window.localStorage.getItem(SQL_FONT_STORAGE_KEY))
    if (Number.isFinite(raw) && raw >= SQL_FONT_MIN && raw <= SQL_FONT_MAX)
      return Math.round(raw)
  }
  catch {}
  return SQL_FONT_DEFAULT
}

function buildFontSizeTheme(px: number) {
  return EditorView.theme({
    '.cm-content': { fontSize: `${px}px`, lineHeight: '1.55' },
    '.cm-gutters': { fontSize: `${px}px` },
  })
}

const WAREHOUSE_DIALECT_LABELS: Record<string, string> = {
  query_snowflake: 'Snowflake SQL',
  query_bigquery: 'BigQuery SQL',
  query_databricks: 'Databricks SQL',
  query_clickhouse: 'ClickHouse SQL',
  query_mysql: 'MySQL SQL',
  query_postgres: 'PostgreSQL SQL',
}

const SQLFLUFF_DIALECT_BY_TOOL: Record<string, string> = {
  query_snowflake: 'snowflake',
  query_bigquery: 'bigquery',
  query_databricks: 'databricks',
  query_clickhouse: 'clickhouse',
  query_mysql: 'mysql',
  query_postgres: 'postgres',
}

const editorTheme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'var(--color-background-primary, #0b101b)', color: 'var(--color-text-primary, #e2e8f0)' },
  '.cm-scroller': { overflowY: 'auto', overflowX: 'hidden' },
  '.cm-content': {
    fontFamily: 'var(--tp-mono)',
    caretColor: 'var(--tp-accent)',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    wordBreak: 'break-word',
  },
  '.cm-line': { overflowWrap: 'anywhere', wordBreak: 'break-word' },
  '.cm-gutters': { backgroundColor: 'var(--color-background-secondary, #111827)', color: 'var(--color-text-tertiary, #64748b)', border: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--tp-accent-soft)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-tooltip': { backgroundColor: 'var(--color-background-secondary, #111827)', color: 'var(--color-text-primary, #e2e8f0)', border: '1px solid var(--color-border-primary, rgba(148, 163, 184, 0.3))' },
  '.cm-tooltip-autocomplete': { fontFamily: 'var(--tp-mono)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--tp-accent-soft)', color: 'var(--color-text-primary, #e2e8f0)' },
  '.cm-completionDetail': { color: 'var(--color-text-tertiary, #64748b)', fontStyle: 'normal', marginLeft: '1em' },
  '.cm-completionMatchedText': { color: 'var(--tp-accent)', textDecoration: 'none', fontWeight: '600' },
})

const sqlHighlight = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--tp-accent)', fontWeight: '600' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--tp-accent-2)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--tp-accent-2)' },
  { tag: tags.comment, color: 'var(--color-text-tertiary, #64748b)', fontStyle: 'italic' },
  { tag: [tags.operator, tags.punctuation], color: 'var(--color-text-secondary, #94a3b8)' },
]))

function buildSqlExtension(tables: WorkbenchTable[]) {
  const schema = Object.fromEntries(tables.map(table => [table.id, {
    self: { label: table.id, apply: sqlName(table.id), type: 'type', detail: table.name },
    children: table.columns.map(column => ({ label: column, apply: sqlName(column), type: 'property', detail: table.name })),
  }]))
  return sqlLanguage({ dialect: DuckDB, schema, defaultTable: tables.at(-1)?.id, upperCaseKeywords: true })
}

async function formatted(sql: string, dialect?: string): Promise<{ sql: string, byFluff: boolean }> {
  const out = await postToStudio<{ sql: string | null }>('/api/studio/format', {
    sql,
    ...(dialect ? { dialect } : {}),
  }).catch(() => ({ sql: null }))
  return out.sql ? { sql: out.sql, byFluff: true } : { sql: formatSql(sql), byFluff: false }
}

function shortTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

const CONNECTABLE_WAREHOUSES = [
  { id: 'snowflake', label: 'Snowflake', hint: 'connections.toml, SnowSQL, dbt, SSO' },
  { id: 'postgres', label: 'Postgres', hint: 'DATABASE_URL or PGHOST/PGDATABASE' },
  { id: 'bigquery', label: 'BigQuery', hint: 'gcloud ADC or project id' },
  { id: 'databricks', label: 'Databricks', hint: '~/.databrickscfg or SQL warehouse' },
  { id: 'clickhouse', label: 'ClickHouse', hint: 'ClickHouse HTTP/S URL' },
  { id: 'mysql', label: 'MySQL', hint: '~/.my.cnf or MySQL URL' },
] as const

interface LineageDrawerProps {
  steps: LineageStep[]
  activeStepId?: string
  onSelectStep?: (stepId: string) => void
}

function LineageDrawer({ steps, activeStepId, onSelectStep }: LineageDrawerProps) {
  const querySteps = useMemo(
    () => steps.filter(s => s.tool !== 'reply' && s.tool !== 'note' && s.tool !== 'profile' && Boolean(s.sql || s.editableSql || s.file)),
    [steps],
  )
  if (querySteps.length === 0)
    return <p className="tp-wb-empty">Query lineage appears here as steps run in this session.</p>
  return (
    <div className="tp-lineage-rail">
      <div className="tp-lineage-rail-head">Query Lineage</div>
      <ol className="tp-lineage-rail-list">
        {querySteps.map((step, idx) => {
          const isActive = step.id === activeStepId
          const tool = step.sqlTool ?? step.tool
          const badge = WAREHOUSE_DIALECT_LABELS[tool] ?? (step.file ? 'Local file' : 'DuckDB')
          const preview = step.sql || step.editableSql
            ? sqlOneLine(step.sql ?? step.editableSql ?? '').slice(0, 72)
            : (step.file?.split(/[\\/]/).pop() ?? step.datasetId ?? '')
          return (
            <li key={step.id} className={`tp-lineage-rail-item ${isActive ? 'is-active' : ''}`}>
              <button
                type="button"
                className="tp-lineage-rail-btn"
                title={step.why ?? step.datasetName ?? `Step ${idx + 1}`}
                onClick={() => onSelectStep?.(step.id)}
              >
                <span className="tp-lineage-rail-top">
                  <span className="tp-lineage-rail-num">{`#${idx + 1}`}</span>
                  <span className="tp-lineage-rail-title">{step.datasetName ?? step.why ?? 'Query'}</span>
                </span>
                <span className="tp-lineage-rail-meta">
                  <span>{badge}</span>
                  {typeof step.rows === 'number' && <span>{`${step.rows.toLocaleString()} rows`}</span>}
                </span>
                {preview && <span className="tp-lineage-rail-sql">{preview}</span>}
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

interface TransformAccordionsProps {
  items: TransformStep[]
  sqlFontSize: number
  notify: (message: string) => void
}

function TransformAccordions({ items, sqlFontSize, notify }: TransformAccordionsProps) {
  if (items.length === 0)
    return null
  const copyCode = async (code: string, label: string) => {
    try {
      await navigator.clipboard.writeText(code)
      notify(`Copied ${label}`)
    }
    catch {
      notify('Could not copy to clipboard')
    }
  }
  return (
    <div className="tp-transform-wrap" aria-label="Post-SQL data transformations">
      <div className="tp-transform-head">
        <span>{`Post-SQL transforms (${items.length})`}</span>
      </div>
      <div className="tp-transform-list">
        {items.map((item, idx) => (
          <details key={`${item.label}-${idx}`} className="tp-transform-item">
            <summary className="tp-transform-summary">
              <span className="tp-transform-caret" aria-hidden="true">▸</span>
              {item.language && <span className={`tp-transform-lang is-${item.language}`}>{item.language}</span>}
              <span className="tp-transform-label">{item.label}</span>
              {item.summary && <span className="tp-transform-desc">{item.summary}</span>}
            </summary>
            <div className="tp-transform-body">
              {item.code
                ? (
                    <>
                      <div className="tp-transform-body-bar">
                        <span>{item.summary || item.label}</span>
                        <button
                          type="button"
                          className="tp-mcp-btn"
                          onClick={() => void copyCode(item.code!, item.label)}
                        >
                          Copy
                        </button>
                      </div>
                      <pre className="tp-transform-code" style={{ fontSize: `${Math.max(11, sqlFontSize - 1)}px` }}><code>{item.code}</code></pre>
                    </>
                  )
                : (
                    <p className="tp-transform-plain">{item.summary || item.label}</p>
                  )}
            </div>
          </details>
        ))}
      </div>
    </div>
  )
}

interface WarehouseConnectMenuProps {
  connectors: SqlConnectorInfo[]
  detecting: boolean
  agentLive?: boolean
  agentName?: string
  onDetect: () => void
  onPickWarehouse: (id: string, label: string) => void
}

function WarehouseConnectMenu({
  connectors,
  detecting,
  agentLive,
  agentName,
  onDetect,
  onPickWarehouse,
}: WarehouseConnectMenuProps) {
  const activeDialects = new Set(connectors.map(c => c.dialect.toLowerCase()))
  return (
    <div className="tp-mcp-theme-popover tp-connect-popover" role="menu" aria-label="Connect warehouse">
      <div className="tp-ws-rev-head">Connect read-only warehouse</div>
      <button
        type="button"
        role="menuitem"
        className="tp-mcp-theme-option tp-connect-detect-btn"
        disabled={detecting}
        onClick={onDetect}
      >
        <span className="tp-mcp-theme-opt-text">
          <span className="tp-mcp-theme-opt-label">{detecting ? 'Scanning local configs…' : 'Auto-detect local setups'}</span>
          <span className="tp-mcp-theme-opt-desc">Checks Snowflake CLI, SnowSQL, dbt, Postgres, gcloud &amp; Databricks</span>
        </span>
      </button>
      <div className="tp-connect-divider">
        {agentLive
          ? `Or ask ${agentName ?? 'agent'} to connect live:`
          : 'Or copy 1-line setup command:'}
      </div>
      {CONNECTABLE_WAREHOUSES.map((wh) => {
        const isConnected = activeDialects.has(wh.id)
        return (
          <button
            key={wh.id}
            type="button"
            role="menuitem"
            className={`tp-mcp-theme-option ${isConnected ? 'active' : ''}`}
            onClick={() => onPickWarehouse(wh.id, wh.label)}
          >
            <span className="tp-mcp-theme-opt-text">
              <span className="tp-mcp-theme-opt-label">
                {wh.label}
                {isConnected ? ' · connected' : ''}
              </span>
              <span className="tp-mcp-theme-opt-desc">{wh.hint}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

function shortSourceLabel(src: string): string {
  const unquoted = src.replace(/^['"]|['"]$/g, '')
  if (unquoted.includes('/') || unquoted.includes('\\'))
    return unquoted.replace(/^.*[/\\]/, '')
  return unquoted
}

function dialectKeyFromLabel(label?: string): string | undefined {
  if (!label)
    return undefined
  const lower = label.toLowerCase()
  if (lower.includes('snowflake'))
    return 'snowflake'
  if (lower.includes('bigquery'))
    return 'bigquery'
  if (lower.includes('postgres'))
    return 'postgres'
  if (lower.includes('databricks'))
    return 'databricks'
  if (lower.includes('clickhouse'))
    return 'clickhouse'
  if (lower.includes('mysql'))
    return 'mysql'
  return 'duckdb'
}

/** Sources, and filters, named on the closed trace bar before it says how many more there are. */
const PREVIEW_PILLS = 3

interface DataFilterTracePanelProps {
  title?: string
  items: AgentTraceItem[]
  defaultOpen?: boolean
  autoCollapseOnInspect?: boolean
  resetKey?: string
  sqlFontSize?: number
  activeTraceId?: string | null
  activeCodeTraceId?: string | null
  onInspectSql?: (sql: string, dialect?: string, item?: AgentTraceItem) => void
  onInspectCode?: (code: string, item: AgentTraceItem) => void
  notify: (message: string) => void
}

function formatEmbeddedSqlLiterals(formattedScript: string, language?: string): string {
  if (language === 'javascript' || language === 'typescript') {
    return formattedScript.replace(/`(\s*(?:WITH|SELECT)\b[^`$]{60,})`/gi, (_full, innerSql: string) => {
      const pretty = formatSql(innerSql.trim())
      const indented = pretty.split('\n').map(l => `  ${l}`).join('\n')
      return `\`\n${indented}\n\``
    })
  }
  if (language === 'python') {
    return formattedScript.replace(/("""|''')(\s*(?:WITH|SELECT)\b[\s\S]{60,}?)\1/gi, (_full, quote: string, innerSql: string) => {
      const pretty = formatSql(innerSql.trim())
      const indented = pretty.split('\n').map(l => `  ${l}`).join('\n')
      return `${quote}\n${indented}\n${quote}`
    })
  }
  return formattedScript
}

function formatTraceCode(code: string, language?: string): string {
  if (language === 'sql')
    return formatSql(code)
  const base = formatCodeForDisplay(code, language)
  return formatEmbeddedSqlLiterals(base, language)
}

function SpaciousStageCodeViewer({
  badge,
  label,
  code,
  language,
  fontSize,
  onClose,
  notify,
}: {
  badge: string
  label: string
  code: string
  language?: string
  fontSize: number
  onClose: () => void
  notify: (message: string) => void
}) {
  const formattedCode = useMemo(() => formatTraceCode(code, language), [code, language])
  const lines = useMemo(() => formattedCode.split('\n'), [formattedCode])

  return (
    <div className="tp-sql-code-viewer" role="region" aria-label={`Formatted code for ${label}`}>
      <div className="tp-sql-code-viewer-bar">
        <div className="tp-sql-code-viewer-meta">
          <span className="tp-trace-badge is-transform">{badge}</span>
          <span className="tp-sql-code-viewer-title" title={label}>{label}</span>
          {language && <span className="tp-sql-code-lang-pill">{language.toUpperCase()}</span>}
        </div>
        <div className="tp-trace-actions">
          <button
            type="button"
            className="tp-mcp-btn"
            onClick={() => {
              void navigator.clipboard.writeText(formattedCode)
                .then(() => notify('Copied formatted code'))
                .catch(() => notify('Could not copy to clipboard'))
            }}
          >
            Copy code
          </button>
          <button
            type="button"
            className="tp-mcp-btn tp-mcp-btn-primary"
            onClick={onClose}
            title="Return to formatted SQL in the editor"
          >
            ← Back to SQL
          </button>
        </div>
      </div>
      <div className="tp-sql-code-viewer-body" style={{ fontSize: `${fontSize}px` }}>
        {lines.map((line, idx) => (
          <div key={idx} className="tp-sql-code-row">
            <span className="tp-sql-code-ln" aria-hidden="true">{idx + 1}</span>
            <code className="tp-sql-code-line">{line || ' '}</code>
          </div>
        ))}
      </div>
    </div>
  )
}

export function DataFilterTracePanel({
  title = 'Data Sources & Filtering Trace',
  items,
  defaultOpen = true,
  autoCollapseOnInspect = false,
  resetKey,
  sqlFontSize = SQL_FONT_DEFAULT,
  activeTraceId,
  activeCodeTraceId,
  onInspectSql,
  onInspectCode,
  notify,
}: DataFilterTracePanelProps) {
  const [open, setOpen] = useState(defaultOpen)
  const [openCodeId, setOpenCodeId] = useState<string | null>(null)
  const overview = useMemo(() => summarizeTraceOverview(items), [items])
  const hiddenPills = Math.max(0, overview.sources.length - PREVIEW_PILLS) + Math.max(0, overview.filters.length - PREVIEW_PILLS)

  useEffect(() => {
    setOpen(defaultOpen)
    setOpenCodeId(null)
  }, [defaultOpen, resetKey])

  if (items.length === 0)
    return null

  const copySnippet = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      notify(`Copied ${label}`)
    }
    catch {
      notify('Could not copy to clipboard')
    }
  }

  return (
    <div className={`tp-trace-panel ${open ? 'is-open' : ''}`} aria-label="Agent data sources and filtering trace">
      <button
        type="button"
        className="tp-trace-head"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="tp-trace-head-left">
          <span className="tp-trace-caret" aria-hidden="true">{open ? '▾' : '▸'}</span>
          <span className="tp-trace-title">{title}</span>
          <span className="tp-trace-counts">
            {`${items.length} step${items.length === 1 ? '' : 's'}`}
            {overview.sources.length > 0 && ` · ${overview.sources.length} source${overview.sources.length === 1 ? '' : 's'}`}
            {overview.filters.length > 0 && ` · ${overview.filters.length} filter${overview.filters.length === 1 ? '' : 's'}`}
          </span>
        </span>
        {!open && (overview.sources.length > 0 || overview.filters.length > 0) && (
          <span className="tp-trace-head-preview">
            {overview.sources.slice(0, PREVIEW_PILLS).map(src => (
              <span key={src.full} className="tp-trace-source-pill" title={src.full}>{src.label}</span>
            ))}
            {overview.filters.slice(0, PREVIEW_PILLS).map(flt => (
              <span key={flt} className="tp-trace-filter-pill" title={flt}>{flt}</span>
            ))}
            {hiddenPills > 0 && <span className="tp-trace-counts">{`+${hiddenPills} more`}</span>}
          </span>
        )}
      </button>

      {open && (
        <ol className="tp-trace-list">
          {items.map((item, idx) => {
            const isSqlActive = activeTraceId === item.id && activeCodeTraceId !== item.id
            const isCodeActive = onInspectCode ? activeCodeTraceId === item.id : openCodeId === item.id
            const isRowActive = isSqlActive || isCodeActive
            const isInlineCodeOpen = !onInspectCode && openCodeId === item.id
            const formattedItemCode = item.code ? formatTraceCode(item.code, item.language) : undefined
            const outFile = item.outputFile ? shortSourceLabel(item.outputFile) : undefined
            return (
              <li key={item.id} className={`tp-trace-row is-${item.category} ${isRowActive ? 'is-active' : ''}`}>
                <div className="tp-trace-row-main">
                  <span className="tp-trace-num">{`${idx + 1}.`}</span>
                  <span className={`tp-trace-badge is-${item.category}`}>{item.badge}</span>
                  <span className="tp-trace-row-title" title={item.title}>{item.title}</span>
                  {outFile && (
                    <span className="tp-trace-out-pill" title={`Wrote ${item.outputFile}`}>
                      {`→ ${outFile}`}
                    </span>
                  )}
                  {item.outcome && <span className="tp-trace-outcome">{item.outcome}</span>}
                  <span className="tp-trace-actions">
                    {item.sql && onInspectSql && (
                      <button
                        type="button"
                        className={`tp-trace-act-btn ${isSqlActive ? 'is-active' : ''}`}
                        title="Load this step's formatted SQL into the SQL pane"
                        onClick={() => {
                          onInspectSql(item.sql!, dialectKeyFromLabel(item.dialect), item)
                          if (autoCollapseOnInspect && !isSqlActive)
                            setOpen(false)
                        }}
                      >
                        {isSqlActive ? 'Viewing SQL' : 'SQL'}
                      </button>
                    )}
                    {formattedItemCode && (
                      <button
                        type="button"
                        className={`tp-trace-act-btn ${isCodeActive ? 'is-active' : ''}`}
                        title={onInspectCode ? 'Open formatted code in the SQL pane' : 'Inspect formatted upstream code'}
                        onClick={() => {
                          if (onInspectCode) {
                            onInspectCode(formattedItemCode, item)
                            if (autoCollapseOnInspect && !isCodeActive)
                              setOpen(false)
                          }
                          else {
                            setOpenCodeId(prev => (prev === item.id ? null : item.id))
                          }
                        }}
                      >
                        {isCodeActive ? (onInspectCode ? 'Viewing code' : 'Hide code') : 'Code'}
                      </button>
                    )}
                  </span>
                </div>

                {((item.sources && item.sources.length > 0) || (item.filters && item.filters.length > 0)) && (
                  <div className="tp-trace-pills">
                    {(item.sources ?? []).map(src => (
                      <span key={src} className="tp-trace-source-pill" title={`Source: ${src}`}>
                        <span className="tp-trace-pill-key">src</span>
                        <code>{shortSourceLabel(src)}</code>
                      </span>
                    ))}
                    {(item.filters ?? []).map(flt => (
                      <span key={flt} className="tp-trace-filter-pill" title={`Filter: ${flt}`}>
                        <span className="tp-trace-pill-key">filter</span>
                        <code>{flt}</code>
                      </span>
                    ))}
                  </div>
                )}

                {isInlineCodeOpen && formattedItemCode && (
                  <div className="tp-trace-code-box">
                    <div className="tp-trace-code-bar">
                      <span>{item.language ? item.language.toUpperCase() : item.badge}</span>
                      <button
                        type="button"
                        className="tp-run-link"
                        onClick={() => void copySnippet(formattedItemCode, item.title)}
                      >
                        Copy
                      </button>
                    </div>
                    <pre className="tp-transform-code" style={{ fontSize: `${Math.max(11, sqlFontSize - 1)}px` }}>
                      <code>{formattedItemCode}</code>
                    </pre>
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

/**
 * Proof-of-work Lineage panel: shows underlying source/rows -> SQL filters & aggregations ->
 * output Data Frame & fingerprint hash -> client-side Chart/Pivot aggregation + copyable TS spec.
 */
export function LineageProofPanel({
  step,
  allSteps,
  datasetName,
  rowCount,
  columnCount,
  viewMode,
  chartConfig,
  pivotConfig,
  filterFields,
  sqlFontSize = SQL_FONT_DEFAULT,
  onJumpToStep,
  onOpenSql,
  onOpenCode,
  notify,
}: {
  step?: LineageStep
  allSteps: LineageStep[]
  datasetName: string
  rowCount: number
  columnCount: number
  viewMode: 'chart' | 'pivot' | 'grid'
  chartConfig?: Partial<ChartConfig>
  pivotConfig?: Partial<PivotConfig>
  filterFields?: string[]
  sqlFontSize?: number
  onJumpToStep?: (stepId: string) => void
  onOpenSql?: (sql?: string, dialect?: string) => void
  onOpenCode?: (code: string, item: AgentTraceItem) => void
  notify: (message: string) => void
}) {
  const [tsOpen, setTsOpen] = useState(false)
  const lineage = useMemo(
    () => buildStepLineage(step, allSteps, { datasetName, rowCount, columnCount, viewMode, chartConfig, pivotConfig, filterFields }),
    [allSteps, chartConfig, columnCount, datasetName, filterFields, pivotConfig, rowCount, step, viewMode],
  )
  const traceItems = useMemo(
    () => collectDataAndFilterTrace(step, allSteps, { viewMode, chartConfig, pivotConfig, filterFields }),
    [allSteps, chartConfig, filterFields, pivotConfig, step, viewMode],
  )
  const tsCode = useMemo(
    () => buildReactSnippet({ datasetName, viewMode, chartConfig, pivotConfig, filterFields }),
    [chartConfig, datasetName, filterFields, pivotConfig, viewMode],
  )

  const copyTs = async () => {
    try {
      await navigator.clipboard.writeText(tsCode)
      notify('Copied TypeScript chart spec')
    }
    catch {
      notify('Copy blocked')
    }
  }

  return (
    <div className="tp-ws-fyi">
      <div className="tp-lg-toolbar" aria-label="Lineage graph controls">
        <span className="tp-lg-hint">
          Click any step or CTE with SQL/code to inspect it · click any column pill to trace across tables &amp; visuals
        </span>
        <div className="tp-ws-fyi-actions">
          {step?.fingerprint && (
            <span className="tp-lg-proof-pill" title={`Deterministic SHA-256 over all ${step.fingerprint.rows.toLocaleString('en-US')} rows`}>
              {`✓ #${step.fingerprint.hash.slice(0, 8)}`}
            </span>
          )}
          <button type="button" className={`tp-mcp-btn ${tsOpen ? 'active' : ''}`} onClick={() => setTsOpen(o => !o)}>
            {tsOpen ? 'Hide TS' : 'TS Spec'}
          </button>
          <button type="button" className="tp-mcp-btn" onClick={() => void copyTs()}>
            Copy TS
          </button>
        </div>
      </div>

      <LineageGraph
        graph={lineage.graph}
        sqlFontSize={sqlFontSize}
        onJumpToStep={onJumpToStep}
        onOpenSql={onOpenSql}
        notify={notify}
      />

      <DataFilterTracePanel
        items={traceItems}
        defaultOpen={true}
        resetKey={step?.id}
        sqlFontSize={sqlFontSize}
        onInspectSql={onOpenSql ? (stepSql, dialect) => onOpenSql(stepSql, dialect) : undefined}
        onInspectCode={onOpenCode}
        notify={notify}
      />

      {tsOpen && (
        <pre className="tp-ws-fyi-code" style={{ fontSize: `${sqlFontSize}px` }}><code>{tsCode}</code></pre>
      )}
    </div>
  )
}

export function SqlPane({
  sessionId,
  sql,
  sqlFormattedByFluff = false,
  sqlTool,
  syncKey,
  fromStepId,
  stepEditedAt,
  stepRevisions,
  activeStep,
  allSteps = [],
  connectors = [{ id: 'duckdb', label: 'DuckDB', dialect: 'duckdb' }],
  agentLive,
  agentName,
  onAskAgent,
  onOpenStepById,
  datasetId,
  rowCount,
  columnCount,
  datasetName,
  visualMode,
  chartConfig,
  pivotConfig,
  filterFields,
  onRestoreRevision,
  tables,
  tablesWidth,
  onResizeTablesWidth,
  collapsed,
  onToggleCollapse,
  onExpand,
  onNewSql,
  notify,
  draggableHeaderProps,
}: SqlPaneProps) {
  const [codeTab, setCodeTab] = useState<'sql' | 'fyi'>('sql')
  const [sqlScope, setSqlScope] = useState<'full' | 'step'>('full')
  const [connectedGraphOpen, setConnectedGraphOpen] = useState(false)
  const [inspectedStage, setInspectedStage] = useState<{
    id: string
    label: string
    badge: string
    dialect?: string
    code?: string
    language?: string
    traceId?: string
    stepId?: string
    graphNodeId?: string
  } | null>(null)
  const [name, setName] = useState('')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [trailOpen, setTrailOpen] = useState(false)
  const [revisionsOpen, setRevisionsOpen] = useState(false)
  const [connectMenuOpen, setConnectMenuOpen] = useState(false)
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [detectingWarehouses, setDetectingWarehouses] = useState(false)
  const [resizingTables, setResizingTables] = useState(false)
  const [sqlFontSize, setSqlFontSize] = useState<number>(() => loadSqlFontSize())
  const [headerWidth, setHeaderWidth] = useState(960)
  const headerRef = useRef<HTMLElement | null>(null)
  const isOverride = syncKey.startsWith('override:')
  const workup = useMemo(
    () => (isOverride
      ? null
      : composeFullWorkupSql(activeStep, allSteps, { viewMode: visualMode, chartConfig, pivotConfig })),
    [activeStep, allSteps, chartConfig, isOverride, pivotConfig, visualMode],
  )
  const dataFilterTrace = useMemo(
    () => (isOverride
      ? []
      : collectDataAndFilterTrace(activeStep, allSteps, {
          viewMode: visualMode,
          chartConfig,
          pivotConfig,
          filterFields,
        })),
    [activeStep, allSteps, chartConfig, filterFields, isOverride, pivotConfig, visualMode],
  )
  const connectedLineage = useMemo(
    () => (connectedGraphOpen && !collapsed && codeTab === 'sql'
      ? buildStepLineage(activeStep, allSteps, {
          datasetName,
          rowCount,
          columnCount,
          viewMode: visualMode,
          chartConfig,
          pivotConfig,
          filterFields,
        })
      : null),
    [activeStep, allSteps, chartConfig, codeTab, collapsed, columnCount, connectedGraphOpen, datasetName, filterFields, pivotConfig, rowCount, visualMode],
  )
  const hasFullWorkup = Boolean(workup?.fullSql && (workup.isComposed || workup.isLocalFileOnly || workup.isInlineDataOnly))
  const showingComposedFullCte = Boolean(hasFullWorkup && sqlScope === 'full')
  const effectiveSyncKey = showingComposedFullCte ? `${syncKey}:full` : `${syncKey}:step`
  const resolvedSql = showingComposedFullCte && workup?.fullSql
    ? formatSql(workup.fullSql)
    : ((workup?.isLocalFileOnly || workup?.isComposed) && workup?.stepSql
        ? formatSql(workup.stepSql)
        : (sql || starterSql(tables, datasetId)))
  const effectiveFluffed = !showingComposedFullCte && !workup?.isLocalFileOnly && !workup?.localFileName && sqlFormattedByFluff
  const [draftSql, setDraftSql] = useState(() => resolvedSql)

  const sqlHostRef = useRef<HTMLDivElement | null>(null)
  const tablesRef = useRef<HTMLElement | null>(null)
  const sqlViewRef = useRef<EditorView | null>(null)
  const sqlCompartment = useRef(new Compartment())
  const fontSizeCompartment = useRef(new Compartment())
  const runSqlRef = useRef<() => void>(() => {})
  const lastSyncKeyRef = useRef(effectiveSyncKey)
  const lastSyncedSqlRef = useRef(resolvedSql)
  const autoFormattedInputRef = useRef<string | null>(effectiveFluffed ? resolvedSql : null)
  const isDirtyRef = useRef(false)
  const syncingEditorRef = useRef(false)

  const activeSqlTool = sqlTool ?? activeStep?.sqlTool ?? activeStep?.tool
  const remoteConnectors = useMemo(() => connectors.filter(c => c.id !== 'duckdb'), [connectors])
  const inferredConnectorId = useMemo(() => {
    if (activeSqlTool && connectors.some(c => c.id === activeSqlTool))
      return activeSqlTool
    if (workup?.dialectId) {
      const byDialect = remoteConnectors.find(c => c.dialect === workup.dialectId)
      if (byDialect)
        return byDialect.id
    }
    if (remoteConnectors.length === 0)
      return 'duckdb'
    // Stay on DuckDB only when SQL explicitly reads a local file or a local loaded table.
    const localIds = new Set(tables.map(t => t.id.toLowerCase()))
    const targetsLocalFile = /['"][^'"]+\.(?:csv|tsv|parquet|json|jsonl|ndjson|xlsx|xls)['"]/i.test(resolvedSql)
      || /\bread_(?:csv|parquet|json)(?:_auto)?\s*\(/i.test(resolvedSql)
    const fromTableMatch = /\b(?:FROM|JOIN)\s+["`]?([A-Z_][\w$]*)["`]?(?!\s*\.)/i.exec(resolvedSql)
    const targetsLocalView = Boolean(fromTableMatch && localIds.has(fromTableMatch[1].toLowerCase()))
    if (targetsLocalFile || workup?.isLocalFileOnly || workup?.isInlineDataOnly || (targetsLocalView && !workup?.isComposed))
      return 'duckdb'
    // Otherwise ALWAYS default to the active live warehouse connection.
    return remoteConnectors[0].id
  }, [activeSqlTool, connectors, remoteConnectors, resolvedSql, tables, workup?.dialectId, workup?.isComposed, workup?.isInlineDataOnly, workup?.isLocalFileOnly])

  const [connectorOverride, setConnectorOverride] = useState<string | null>(null)
  useEffect(() => {
    setConnectorOverride(null)
  }, [effectiveSyncKey])
  const activeConnectorId = connectorOverride && connectors.some(c => c.id === connectorOverride)
    ? connectorOverride
    : inferredConnectorId
  const activeConnector = connectors.find(c => c.id === activeConnectorId) ?? connectors[0]

  const sqlfluffDialect = activeConnector?.dialect && activeConnector.id !== 'duckdb'
    ? activeConnector.dialect
    : (workup?.dialectId ?? (activeSqlTool ? (SQLFLUFF_DIALECT_BY_TOOL[activeSqlTool] ?? 'duckdb') : 'duckdb'))

  const changeSqlFontSize = useCallback((updater: number | ((prev: number) => number)) => {
    setSqlFontSize((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater
      const clamped = Math.max(SQL_FONT_MIN, Math.min(SQL_FONT_MAX, Math.round(next)))
      try {
        window.localStorage.setItem(SQL_FONT_STORAGE_KEY, String(clamped))
      }
      catch {}
      return clamped
    })
  }, [])

  useEffect(() => {
    if (!resizingTables)
      return
    const move = (event: PointerEvent) => {
      const left = tablesRef.current?.getBoundingClientRect().left ?? 0
      onResizeTablesWidth(event.clientX - left)
    }
    const stop = () => setResizingTables(false)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    document.body.classList.add('tp-resizing')
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      document.body.classList.remove('tp-resizing')
    }
  }, [onResizeTablesWidth, resizingTables])

  // Sync SQL draft when switching steps, toggling Full CTE vs Step SQL, restoring a revision,
  // clicking New SQL, or when the backing SQL arrives asynchronously after initial mount.
  useEffect(() => {
    const syncKeyChanged = lastSyncKeyRef.current !== effectiveSyncKey
    const sqlArrivedCleanly = !isDirtyRef.current && resolvedSql !== lastSyncedSqlRef.current
    if (!syncKeyChanged && !sqlArrivedCleanly)
      return
    lastSyncKeyRef.current = effectiveSyncKey
    lastSyncedSqlRef.current = resolvedSql
    isDirtyRef.current = false
    setDraftSql(resolvedSql)
    if (effectiveFluffed)
      autoFormattedInputRef.current = resolvedSql
    setError(null)
    if (syncKeyChanged) {
      setRevisionsOpen(false)
      setInspectedStage(null)
    }
    const sv = sqlViewRef.current
    if (sv && sv.state.doc.toString() !== resolvedSql) {
      syncingEditorRef.current = true
      sv.dispatch({ changes: { from: 0, to: sv.state.doc.length, insert: resolvedSql } })
      syncingEditorRef.current = false
    }
  }, [effectiveFluffed, effectiveSyncKey, resolvedSql])

  // Auto-format loaded SQL via SQLFluff on the server when not already formatted by SQLFluff.
  useEffect(() => {
    const raw = (showingComposedFullCte && workup?.fullSql ? workup.fullSql : resolvedSql).trim()
    if (!raw || effectiveFluffed || isDirtyRef.current)
      return
    const formatKey = `${sqlfluffDialect}\0${raw}`
    if (autoFormattedInputRef.current === formatKey)
      return
    autoFormattedInputRef.current = formatKey
    let cancelled = false
    void formatted(raw, sqlfluffDialect).then((out) => {
      if (cancelled || isDirtyRef.current)
        return
      if (!out.sql || out.sql === lastSyncedSqlRef.current)
        return
      lastSyncedSqlRef.current = out.sql
      setDraftSql(out.sql)
      const sv = sqlViewRef.current
      if (sv && sv.state.doc.toString() !== out.sql) {
        syncingEditorRef.current = true
        sv.dispatch({ changes: { from: 0, to: sv.state.doc.length, insert: out.sql } })
        syncingEditorRef.current = false
      }
    })
    return () => {
      cancelled = true
    }
  }, [effectiveFluffed, effectiveSyncKey, resolvedSql, showingComposedFullCte, sqlfluffDialect, workup?.fullSql])

  // Mount SQL CodeMirror when expanded on the SQL tab.
  useEffect(() => {
    if (collapsed || codeTab !== 'sql' || !sqlHostRef.current)
      return
    const initialDoc = isDirtyRef.current ? draftSql : (resolvedSql || draftSql)
    const view = new EditorView({
      doc: initialDoc,
      parent: sqlHostRef.current,
      extensions: [
        basicSetup,
        EditorView.lineWrapping,
        sqlCompartment.current.of(buildSqlExtension(tables)),
        fontSizeCompartment.current.of(buildFontSizeTheme(sqlFontSize)),
        Prec.high(sqlHighlight),
        editorTheme,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            if (!syncingEditorRef.current)
              isDirtyRef.current = true
            setDraftSql(update.state.doc.toString())
          }
        }),
        Prec.highest(keymap.of([{
          key: 'Mod-Enter',
          run: () => {
            runSqlRef.current()
            return true
          },
        }])),
      ],
    })
    sqlViewRef.current = view
    return () => {
      view.destroy()
      sqlViewRef.current = null
    }
  }, [collapsed, codeTab])

  // Reconfigure SQL schema completion dynamically when tables change.
  useEffect(() => {
    const view = sqlViewRef.current
    if (!view)
      return
    view.dispatch({ effects: sqlCompartment.current.reconfigure(buildSqlExtension(tables)) })
  }, [tables])

  // Live-update CodeMirror font size without remounting the editor.
  useEffect(() => {
    const view = sqlViewRef.current
    if (!view)
      return
    view.dispatch({ effects: fontSizeCompartment.current.reconfigure(buildFontSizeTheme(sqlFontSize)) })
  }, [sqlFontSize])

  const getSql = () => sqlViewRef.current?.state.doc.toString() ?? draftSql

  const runSql = useCallback(async (mode: 'update' | 'new') => {
    const query = getSql().trim()
    if (!query || running)
      return
    setRunning(true)
    setError(null)
    try {
      const updateStepId = mode === 'update' && fromStepId ? fromStepId : undefined
      const out = await postToStudio<{ datasetId: string, rows: number, truncated: boolean, updated?: boolean, connectorLabel?: string }>('/api/studio/query', {
        sessionId,
        sql: query,
        name: name.trim() || undefined,
        connector: activeConnectorId,
        ...(updateStepId ? { updateStepId } : { fromStepId }),
      })
      setName('')
      const via = out.connectorLabel ? `${out.connectorLabel} · ` : ''
      notify(`${via}${out.updated ? 'Step updated · ' : ''}${out.rows.toLocaleString()} rows${out.truncated ? ' (capped)' : ''}`)
    }
    catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    finally {
      setRunning(false)
    }
  }, [activeConnectorId, draftSql, fromStepId, name, notify, running, sessionId])
  runSqlRef.current = () => void runSql(fromStepId ? 'update' : 'new')

  const applySqlToEditor = useCallback((stepSql: string, dialect?: string, markDirty = true) => {
    const immediate = formatSql(stepSql)
    isDirtyRef.current = markDirty
    setDraftSql(immediate)
    const view = sqlViewRef.current
    if (view) {
      syncingEditorRef.current = true
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: immediate } })
      syncingEditorRef.current = false
    }
    void formatted(stepSql, dialect ?? sqlfluffDialect).then((out) => {
      if (!out.sql || out.sql === immediate)
        return
      setDraftSql(out.sql)
      const sv = sqlViewRef.current
      if (sv && sv.state.doc.toString() === immediate) {
        syncingEditorRef.current = true
        sv.dispatch({ changes: { from: 0, to: sv.state.doc.length, insert: out.sql } })
        syncingEditorRef.current = false
      }
    })
  }, [sqlfluffDialect])

  const openLineageSql = useCallback((stepSql?: string, dialect?: string) => {
    setCodeTab('sql')
    if (collapsed)
      onExpand()
    if (!stepSql?.trim())
      return
    applySqlToEditor(stepSql, dialect, true)
  }, [applySqlToEditor, collapsed, onExpand])

  const resetToFullWorkup = useCallback(() => {
    setInspectedStage(null)
    if (hasFullWorkup)
      setSqlScope('full')
    const target = workup?.fullSql || resolvedSql
    if (target?.trim())
      applySqlToEditor(target, workup?.dialectId ?? sqlfluffDialect, false)
  }, [applySqlToEditor, hasFullWorkup, resolvedSql, sqlfluffDialect, workup?.dialectId, workup?.fullSql])

  const inspectWorkupStage = useCallback((stage: WorkupStage) => {
    if (inspectedStage?.id === stage.id) {
      resetToFullWorkup()
      return
    }
    if (!stage.sql && stage.code) {
      setInspectedStage({
        id: stage.id,
        label: stage.label,
        badge: stage.badge,
        code: formatTraceCode(stage.code, stage.language),
        language: stage.language,
        stepId: stage.stepId,
      })
      return
    }
    setInspectedStage({
      id: stage.id,
      label: stage.label,
      badge: stage.badge,
      dialect: stage.dialect,
      stepId: stage.stepId,
    })
    if (stage.sql)
      applySqlToEditor(stage.sql, dialectKeyFromLabel(stage.dialect), true)
  }, [applySqlToEditor, inspectedStage?.id, resetToFullWorkup])

  const inspectTraceItemSql = useCallback((stepSql: string, dialect?: string, item?: AgentTraceItem) => {
    setCodeTab('sql')
    if (collapsed)
      onExpand()
    if (item && inspectedStage?.traceId === item.id && !inspectedStage.code) {
      resetToFullWorkup()
      return
    }
    if (item) {
      setInspectedStage({
        id: `trace:${item.id}`,
        label: item.title,
        badge: item.badge,
        dialect: item.dialect,
        traceId: item.id,
      })
    }
    applySqlToEditor(stepSql, dialect, true)
  }, [applySqlToEditor, collapsed, inspectedStage?.code, inspectedStage?.traceId, onExpand, resetToFullWorkup])

  const inspectTraceItemCode = useCallback((code: string, item: AgentTraceItem) => {
    setCodeTab('sql')
    if (collapsed)
      onExpand()
    if (inspectedStage?.traceId === item.id && Boolean(inspectedStage.code)) {
      resetToFullWorkup()
      return
    }
    setInspectedStage({
      id: `trace-code:${item.id}`,
      label: item.title,
      badge: item.badge,
      code: formatTraceCode(code, item.language),
      language: item.language,
      traceId: item.id,
    })
  }, [collapsed, inspectedStage?.code, inspectedStage?.traceId, onExpand, resetToFullWorkup])

  const inspectGraphNode = useCallback((node: LineageGraphNode | null) => {
    if (!node) {
      resetToFullWorkup()
      return
    }
    if (!node.sql && node.code) {
      setInspectedStage({
        id: `graph:${node.id}`,
        label: node.title,
        badge: node.badge,
        code: formatTraceCode(node.code, node.language),
        language: node.language,
        stepId: node.stepId,
        graphNodeId: node.id,
      })
      return
    }
    if (!node.sql) {
      resetToFullWorkup()
      return
    }
    setInspectedStage({
      id: `graph:${node.id}`,
      label: node.title,
      badge: node.badge,
      dialect: node.dialect,
      stepId: node.stepId,
      graphNodeId: node.id,
    })
    applySqlToEditor(node.sql, dialectKeyFromLabel(node.dialect), true)
  }, [applySqlToEditor, resetToFullWorkup])

  const handleDetectWarehouses = useCallback(async () => {
    setDetectingWarehouses(true)
    try {
      const res = await postToStudio<{ connected: Array<{ id: string, label: string, source: string }>, message: string }>('/api/studio/connect', { sessionId })
      if (res.connected.length > 0) {
        setConnectMenuOpen(false)
        notify(`Connected ${res.connected.map(c => c.label).join(', ')} live`)
      }
      else {
        notify('No local warehouse configs found — pick a warehouse below to connect')
      }
    }
    catch (err) {
      notify(err instanceof Error ? err.message : 'Warehouse auto-detect failed')
    }
    finally {
      setDetectingWarehouses(false)
    }
  }, [notify, sessionId])

  const handlePickWarehouse = useCallback((id: string, label: string) => {
    setConnectMenuOpen(false)
    const prompt = `Connect TinyPivot to ${label} using connect_warehouse (check my local ${label}/dbt/CLI configs or ask me for connection details), then re-run this analysis live against ${label}.`
    const cli = `npx -y @smallwebco/tinypivot-mcp@latest init --connect=${id}`
    void onAskAgent?.(prompt, cli)
  }, [onAskAgent])

  useEffect(() => {
    const el = headerRef.current
    if (!el || typeof ResizeObserver === 'undefined')
      return
    const update = () => {
      const width = el.getBoundingClientRect().width
      if (width > 0)
        setHeaderWidth(width)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const previewLine = useMemo(() => {
    const text = (draftSql || resolvedSql || '').trim()
    return text ? sqlOneLine(text) : 'Write or edit SQL over loaded tables…'
  }, [draftSql, resolvedSql])

  const queryStepCount = useMemo(
    () => allSteps.filter(s => s.tool !== 'reply' && s.tool !== 'note' && s.tool !== 'profile' && Boolean(s.sql || s.editableSql || s.file)).length,
    [allSteps],
  )
  const revisionCount = stepRevisions?.length ?? 0
  const isLocalFileMode = Boolean(workup?.isLocalFileOnly || workup?.isInlineDataOnly)
  const hasUpstreamFileWorkup = Boolean(workup?.localFileName && !isLocalFileMode)
  const stepScopeLabel = hasUpstreamFileWorkup ? 'Local SQL' : 'Step SQL'
  const warehouseLabel = workup?.dialectLabel ?? (activeSqlTool ? WAREHOUSE_DIALECT_LABELS[activeSqlTool] : undefined)

  const postSqlTransforms = useMemo<TransformStep[]>(() => {
    const items: TransformStep[] = []
    if (activeStep?.transforms?.length)
      items.push(...activeStep.transforms)
    if (workup?.isComposed && workup.stepSql && !workup.isLocalFileOnly && !workup.isInlineDataOnly) {
      items.push({
        label: 'Local DuckDB step',
        language: 'sql',
        summary: 'Transformed upstream SQL output locally before rendering',
        code: formatSql(workup.stepSql),
      })
    }
    if (visualMode === 'pivot' && pivotConfig?.valueFields?.length) {
      const vals = pivotConfig.valueFields.map(v => `${v.aggregation}(${v.field})`).join(', ')
      const rowsDesc = pivotConfig.rowFields?.length ? `rows: ${pivotConfig.rowFields.join(', ')}` : ''
      const colsDesc = pivotConfig.columnFields?.length ? `cols: ${pivotConfig.columnFields.join(', ')}` : ''
      items.push({
        label: 'Client-side pivot aggregation',
        language: 'typescript',
        summary: [vals, rowsDesc, colsDesc].filter(Boolean).join(' · '),
        code: buildReactSnippet({ datasetName, viewMode: 'pivot', pivotConfig, filterFields }),
      })
    }
    else if (visualMode === 'chart' && chartConfig?.yAxis?.field) {
      const agg = chartConfig.yAxis.aggregation ?? 'sum'
      const xField = chartConfig.xAxis?.field
      const customCode = chartConfig.options?.customSpec?.code
      const customTransforms = (chartConfig.options?.customSpec?.layers ?? [])
        .map(l => l.transform)
        .filter((t): t is NonNullable<typeof t> => Boolean(t))
      const sortOrder = chartConfig.options?.sortOrder
      const hasClientShaping = Boolean(
        customCode
        || customTransforms.length > 0
        || chartConfig.facetField?.field
        || (filterFields && filterFields.length > 0)
        || (sortOrder && sortOrder !== 'data')
        || (xField && activeStep?.tool === 'configure_chart'),
      )
      if (hasClientShaping) {
        const parts = [
          xField ? `${agg}(${chartConfig.yAxis.field}) by ${xField}` : `${agg}(${chartConfig.yAxis.field})`,
          chartConfig.seriesField?.field ? `series: ${chartConfig.seriesField.field}` : '',
          chartConfig.facetField?.field ? `facets: ${chartConfig.facetField.field}` : '',
          customTransforms.length ? `transforms: ${customTransforms.join(', ')}` : '',
          sortOrder && sortOrder !== 'data' ? `sort: ${sortOrder}` : '',
          filterFields?.length ? `filters: ${filterFields.join(', ')}` : '',
        ].filter(Boolean)
        items.push({
          label: customCode ? 'Custom D3 script' : 'Chart aggregation & shaping',
          language: customCode ? 'javascript' : 'typescript',
          summary: parts.join(' · '),
          code: customCode || buildReactSnippet({ datasetName, viewMode: 'chart', chartConfig, filterFields }),
        })
      }
    }
    return items
  }, [activeStep?.tool, activeStep?.transforms, chartConfig, datasetName, filterFields, pivotConfig, visualMode, workup?.isComposed, workup?.stepSql])

  // Progressive priority overflow so toolbar controls never overlap or squish at any pane width.
  const leftBudget = (workup?.isComposed ? 128 : 0) + (revisionCount > 0 ? 54 : 0) + (remoteConnectors.length === 0 ? 90 : 32)
  const avail = headerWidth - leftBudget
  const showNameInput = avail >= 760
  const showFontCtrl = avail >= 620
  const showNewStepBtn = avail >= 520
  const showTrailBtn = avail >= 450 && queryStepCount > 0
  const showLeftExtrasInline = headerWidth >= 490
  const compactRunLabel = headerWidth < 500
  const hasOverflow = !collapsed && codeTab === 'sql' && (
    !showNameInput
    || !showFontCtrl
    || (Boolean(fromStepId) && !showNewStepBtn)
    || (queryStepCount > 0 && !showTrailBtn)
    || (!showLeftExtrasInline && (Boolean(workup?.isComposed) || revisionCount > 0))
  )

  return (
    <section className={`tp-ws-pane tp-ws-pane-sql ${collapsed ? 'is-collapsed' : ''}`} aria-label="SQL and Lineage inspector">
      <header ref={headerRef} className="tp-ws-pane-head" {...draggableHeaderProps}>
        <div className="tp-ws-pane-head-left">
          <span className="tp-ws-grip" title="Drag onto any pane edge (top, bottom, left, right)" aria-hidden="true">⋮⋮</span>
          <button
            type="button"
            className="tp-ws-collapse-btn"
            aria-expanded={!collapsed}
            onClick={onToggleCollapse}
          >
            <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
            <span>SQL</span>
          </button>

          <div className="tp-mcp-segmented" role="tablist" aria-label="Code pane mode">
            <button
              type="button"
              role="tab"
              aria-selected={codeTab === 'sql'}
              className={`tp-mcp-seg-btn ${codeTab === 'sql' ? 'active' : ''}`}
              onClick={() => {
                setCodeTab('sql')
                if (collapsed)
                  onExpand()
              }}
            >
              SQL
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={codeTab === 'fyi'}
              className={`tp-mcp-seg-btn ${codeTab === 'fyi' ? 'active' : ''}`}
              title="Proof of work: underlying rows, SQL aggregations, fingerprint hash, and JS/TS chart spec"
              onClick={() => {
                setCodeTab('fyi')
                if (collapsed)
                  onExpand()
              }}
            >
              Lineage
            </button>
          </div>

          {collapsed
            ? (
                <button
                  type="button"
                  className="tp-ws-sql-preview"
                  title="Click to expand and edit SQL"
                  onClick={() => { setCodeTab('sql'); onExpand() }}
                >
                  {previewLine}
                </button>
              )
            : codeTab === 'sql'
              ? (
                  <>
                    {workup?.isComposed && showLeftExtrasInline && (
                      <div className="tp-mcp-segmented" role="group" aria-label="SQL scope">
                        <button
                          type="button"
                          className={`tp-mcp-seg-btn ${sqlScope === 'full' && !inspectedStage ? 'active' : ''}`}
                          title="Complete end-to-end workup SQL from raw sources through DuckDB"
                          onClick={resetToFullWorkup}
                        >
                          Full CTE
                        </button>
                        <button
                          type="button"
                          className={`tp-mcp-seg-btn ${sqlScope === 'step' && !inspectedStage ? 'active' : ''}`}
                          title="Only this local DuckDB step (editable & runnable locally)"
                          onClick={() => { setInspectedStage(null); setSqlScope('step') }}
                        >
                          {stepScopeLabel}
                        </button>
                      </div>
                    )}
                    {remoteConnectors.length > 0
                      ? (
                          <div className="tp-mcp-theme-wrap tp-sql-connector-group">
                            <select
                              className="tp-sql-connector-select"
                              aria-label="SQL execution connector"
                              title={`Run SQL against ${activeConnector?.label ?? 'DuckDB'}`}
                              value={activeConnectorId}
                              onChange={e => setConnectorOverride(e.target.value)}
                            >
                              {connectors.map(c => (
                                <option key={c.id} value={c.id}>{c.label}</option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className={`tp-sql-connect-plus ${connectMenuOpen ? 'active' : ''}`}
                              title="Connect another warehouse (Snowflake, Postgres, BigQuery, Databricks…)"
                              aria-label="Connect another warehouse"
                              onClick={() => { setConnectMenuOpen(o => !o); setOverflowOpen(false); setRevisionsOpen(false) }}
                            >
                              +
                            </button>
                            {connectMenuOpen && (
                              <WarehouseConnectMenu
                                connectors={connectors}
                                detecting={detectingWarehouses}
                                agentLive={agentLive}
                                agentName={agentName}
                                onDetect={() => void handleDetectWarehouses()}
                                onPickWarehouse={handlePickWarehouse}
                              />
                            )}
                          </div>
                        )
                      : (
                          <div className="tp-mcp-theme-wrap tp-sql-connector-group">
                            <span
                              className={`tp-ws-pane-meta tp-ws-connector-pill ${isLocalFileMode ? 'is-local-file' : ''}`}
                              title={isLocalFileMode ? 'Local file mode — running against a local file snapshot in DuckDB' : warehouseLabel ? `${warehouseLabel} (no live connector active)` : 'Local DuckDB'}
                            >
                              {isLocalFileMode ? 'Local file' : warehouseLabel ?? 'DuckDB'}
                            </span>
                            <button
                              type="button"
                              className={`tp-sql-connect-btn ${connectMenuOpen ? 'active' : ''}`}
                              title="Connect Snowflake, Postgres, BigQuery, Databricks, ClickHouse, or MySQL"
                              onClick={() => { setConnectMenuOpen(o => !o); setOverflowOpen(false); setRevisionsOpen(false) }}
                            >
                              {headerWidth < 460 ? '+ DB' : '+ Connect'}
                            </button>
                            {connectMenuOpen && (
                              <WarehouseConnectMenu
                                connectors={connectors}
                                detecting={detectingWarehouses}
                                agentLive={agentLive}
                                agentName={agentName}
                                onDetect={() => void handleDetectWarehouses()}
                                onPickWarehouse={handlePickWarehouse}
                              />
                            )}
                          </div>
                        )}
                  </>
                )
              : (
                  <span className="tp-ws-pane-meta">Visual lineage · tables, CTEs, columns &amp; chart bindings</span>
                )}

          {revisionCount > 0 && showLeftExtrasInline && (
            <div className="tp-mcp-theme-wrap">
              <button
                type="button"
                className={`tp-ws-rev-pill ${revisionsOpen ? 'active' : ''}`}
                title={`Step edited ${stepEditedAt ? shortTime(stepEditedAt) : ''} · ${revisionCount} prior SQL revision${revisionCount === 1 ? '' : 's'} saved`}
                onClick={() => { setRevisionsOpen(open => !open); setConnectMenuOpen(false); setOverflowOpen(false) }}
              >
                {`v${revisionCount + 1} ▾`}
              </button>
              {revisionsOpen && stepRevisions && (
                <div className="tp-mcp-theme-popover tp-ws-rev-popover" role="menu" aria-label="Step revision history">
                  <div className="tp-ws-rev-head">Saved SQL revisions</div>
                  {[...stepRevisions].reverse().map((rev, revOffset) => {
                    const originalIdx = stepRevisions.length - 1 - revOffset
                    return (
                      <button
                        key={`${rev.at}-${originalIdx}`}
                        type="button"
                        role="menuitem"
                        className="tp-mcp-theme-option"
                        onClick={() => {
                          setRevisionsOpen(false)
                          void onRestoreRevision(originalIdx)
                        }}
                      >
                        <span className="tp-mcp-theme-opt-text">
                          <span className="tp-mcp-theme-opt-label">
                            {`v${originalIdx + 1} · ${shortTime(rev.at)}`}
                            {typeof rev.rows === 'number' ? ` (${rev.rows.toLocaleString()} rows)` : ''}
                          </span>
                          <span className="tp-mcp-theme-opt-desc">
                            {rev.note ?? (rev.sql ? sqlOneLine(rev.sql) : 'Restore version')}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="tp-ws-pane-head-right">
          {!collapsed && showFontCtrl && (
            <div className="tp-sql-font-ctrl" role="group" aria-label="SQL font size">
              <button
                type="button"
                className="tp-sql-font-btn"
                disabled={sqlFontSize <= SQL_FONT_MIN}
                title="Decrease SQL font size"
                aria-label="Decrease SQL font size"
                onClick={() => changeSqlFontSize(prev => prev - 1)}
              >
                A−
              </button>
              <button
                type="button"
                className="tp-sql-font-val"
                title="Click to reset SQL font size to 13px"
                aria-label={`SQL font size ${sqlFontSize} pixels, click to reset`}
                onClick={() => changeSqlFontSize(SQL_FONT_DEFAULT)}
              >
                {`${sqlFontSize}px`}
              </button>
              <button
                type="button"
                className="tp-sql-font-btn"
                disabled={sqlFontSize >= SQL_FONT_MAX}
                title="Increase SQL font size"
                aria-label="Increase SQL font size"
                onClick={() => changeSqlFontSize(prev => prev + 1)}
              >
                A+
              </button>
            </div>
          )}
          {collapsed
            ? (
                <>
                  <button
                    type="button"
                    className="tp-mcp-btn"
                    onClick={() => { setCodeTab('sql'); onExpand() }}
                  >
                    Edit SQL
                  </button>
                  <button type="button" className="tp-mcp-btn" onClick={() => { setCodeTab('sql'); onNewSql() }}>New</button>
                </>
              )
            : codeTab === 'sql'
              ? (
                  <>
                    {showTrailBtn && (
                      <button
                        type="button"
                        className={`tp-mcp-btn ${trailOpen ? 'active' : ''}`}
                        title="Toggle query lineage sidebar"
                        onClick={() => setTrailOpen(open => !open)}
                      >
                        {`Trail (${queryStepCount})`}
                      </button>
                    )}
                    {showNameInput && (
                      <input
                        className="tp-ws-sql-name"
                        placeholder="Result name…"
                        value={name}
                        aria-label="Result table name"
                        onChange={e => setName(e.target.value)}
                      />
                    )}
                    {fromStepId && showNewStepBtn && (
                      <button
                        type="button"
                        className="tp-mcp-btn"
                        disabled={running}
                        title="Run as a brand-new step without altering this step"
                        onClick={() => void runSql('new')}
                      >
                        New step
                      </button>
                    )}
                    <button
                      type="button"
                      className="tp-mcp-btn tp-mcp-btn-primary"
                      disabled={running}
                      title={fromStepId ? 'Update this step in place (previous SQL kept in revision history)' : 'Run SQL as a new step'}
                      onClick={() => void runSql(fromStepId ? 'update' : 'new')}
                    >
                      {running ? 'Running…' : compactRunLabel ? (fromStepId ? 'Save ⌘↵' : 'Run ⌘↵') : (fromStepId ? 'Save & Run ⌘↵' : 'Run ⌘↵')}
                    </button>
                    {hasOverflow && (
                      <div className="tp-mcp-theme-wrap">
                        <button
                          type="button"
                          className={`tp-mcp-btn tp-sql-overflow-btn ${overflowOpen ? 'active' : ''}`}
                          aria-haspopup="menu"
                          aria-expanded={overflowOpen}
                          title="More SQL actions"
                          aria-label="More SQL actions"
                          onClick={() => { setOverflowOpen(o => !o); setConnectMenuOpen(false); setRevisionsOpen(false) }}
                        >
                          ⋯
                        </button>
                        {overflowOpen && (
                          <div className="tp-mcp-theme-popover tp-sql-overflow-popover" role="menu" aria-label="More SQL controls">
                            {!showNameInput && (
                              <div className="tp-sql-overflow-row">
                                <input
                                  className="tp-ws-sql-name tp-ws-sql-name-full"
                                  placeholder="Result name…"
                                  value={name}
                                  aria-label="Result table name"
                                  onChange={e => setName(e.target.value)}
                                />
                              </div>
                            )}
                            {fromStepId && !showNewStepBtn && (
                              <button
                                type="button"
                                role="menuitem"
                                className="tp-mcp-theme-option"
                                disabled={running}
                                onClick={() => { setOverflowOpen(false); void runSql('new') }}
                              >
                                <span className="tp-mcp-theme-opt-label">Run as new step</span>
                              </button>
                            )}
                            {queryStepCount > 0 && !showTrailBtn && (
                              <button
                                type="button"
                                role="menuitem"
                                className={`tp-mcp-theme-option ${trailOpen ? 'active' : ''}`}
                                onClick={() => { setOverflowOpen(false); setTrailOpen(open => !open) }}
                              >
                                <span className="tp-mcp-theme-opt-label">{`${trailOpen ? 'Hide' : 'Show'} query lineage (${queryStepCount})`}</span>
                              </button>
                            )}
                            {workup?.isComposed && !showLeftExtrasInline && (
                              <button
                                type="button"
                                role="menuitem"
                                className="tp-mcp-theme-option"
                                onClick={() => { setOverflowOpen(false); setSqlScope(s => (s === 'full' ? 'step' : 'full')) }}
                              >
                                <span className="tp-mcp-theme-opt-label">{sqlScope === 'full' ? `Switch to ${stepScopeLabel}` : 'Switch to Full CTE'}</span>
                              </button>
                            )}
                            {revisionCount > 0 && !showLeftExtrasInline && stepRevisions && (
                              <button
                                type="button"
                                role="menuitem"
                                className="tp-mcp-theme-option"
                                onClick={() => { setOverflowOpen(false); void onRestoreRevision(stepRevisions.length - 1) }}
                              >
                                <span className="tp-mcp-theme-opt-label">{`Restore previous SQL (v${revisionCount})`}</span>
                              </button>
                            )}
                            {!showFontCtrl && (
                              <div className="tp-sql-overflow-row tp-sql-overflow-font">
                                <span className="tp-sql-overflow-lbl">Font size</span>
                                <div className="tp-sql-font-ctrl" role="group" aria-label="SQL font size">
                                  <button type="button" className="tp-sql-font-btn" disabled={sqlFontSize <= SQL_FONT_MIN} onClick={() => changeSqlFontSize(p => p - 1)}>A−</button>
                                  <button type="button" className="tp-sql-font-val" onClick={() => changeSqlFontSize(SQL_FONT_DEFAULT)}>{`${sqlFontSize}px`}</button>
                                  <button type="button" className="tp-sql-font-btn" disabled={sqlFontSize >= SQL_FONT_MAX} onClick={() => changeSqlFontSize(p => p + 1)}>A+</button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )
              : null}
        </div>
      </header>

      {/* Where the numbers came from, in its own lane: the chat and the chart stay clean. Lineage shows its own copy. */}
      {dataFilterTrace.length > 0 && (collapsed || codeTab === 'sql') && (
        <DataFilterTracePanel
          title="Sources & Filters"
          items={dataFilterTrace}
          defaultOpen={false}
          autoCollapseOnInspect={true}
          resetKey={`${activeStep?.id ?? syncKey}:${collapsed}`}
          sqlFontSize={sqlFontSize}
          activeTraceId={inspectedStage?.traceId ?? null}
          activeCodeTraceId={inspectedStage?.code ? (inspectedStage.traceId ?? null) : null}
          onInspectSql={inspectTraceItemSql}
          onInspectCode={inspectTraceItemCode}
          notify={notify}
        />
      )}

      {!collapsed && codeTab === 'sql' && (
        <div className="tp-ws-sql-body">
          {trailOpen && (
            <>
              <aside ref={tablesRef} className="tp-ws-sql-tables" style={{ width: `${tablesWidth}px`, flexBasis: `${tablesWidth}px` }} aria-label="Query lineage">
                <LineageDrawer
                  steps={allSteps}
                  activeStepId={activeStep?.id}
                  onSelectStep={id => onOpenStepById?.(id)}
                />
              </aside>
              <div
                className={`tp-ws-vresizer ${resizingTables ? 'is-dragging' : ''}`}
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize query lineage drawer"
                tabIndex={0}
                title="Drag to resize query lineage sidebar. Double-click to reset."
                onPointerDown={(e) => {
                  e.preventDefault()
                  setResizingTables(true)
                }}
                onDoubleClick={() => onResizeTablesWidth(220)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') {
                    e.preventDefault()
                    onResizeTablesWidth(tablesWidth - 20)
                  }
                  else if (e.key === 'ArrowRight') {
                    e.preventDefault()
                    onResizeTablesWidth(tablesWidth + 20)
                  }
                }}
              />
            </>
          )}
          <div className="tp-ws-sql-editor-col">
            {workup && workup.stages.length > 0 && (
              <div className="tp-sql-lineage-bar" aria-label="Connected SQL lineage progression">
                <div className="tp-sql-lineage-chain">
                  {workup.stages.length > 1 && (
                    <>
                      <button
                        type="button"
                        className={`tp-sql-lineage-pill is-full ${!inspectedStage && sqlScope === 'full' ? 'is-active' : ''}`}
                        title="Show complete end-to-end workup SQL from source through DuckDB"
                        onClick={resetToFullWorkup}
                      >
                        <span className="tp-sql-lineage-badge">ALL</span>
                        <span className="tp-sql-lineage-name">Full workup</span>
                      </button>
                      <span className="tp-sql-lineage-sep" aria-hidden="true">·</span>
                    </>
                  )}
                  {workup.stages.map((stage, idx) => {
                    const isActive = inspectedStage?.id === stage.id
                    return (
                      <React.Fragment key={stage.id}>
                        {idx > 0 && <span className="tp-sql-lineage-arrow" aria-hidden="true">→</span>}
                        <button
                          type="button"
                          className={`tp-sql-lineage-pill ${isActive ? 'is-active' : ''}`}
                          title={`${stage.badge} · ${stage.label}${stage.summary ? ` (${stage.summary})` : ''}${stage.dialect ? ` · ${stage.dialect}` : ''} — click to inspect this stage's SQL`}
                          onClick={() => inspectWorkupStage(stage)}
                        >
                          <span className="tp-sql-lineage-badge">{stage.badge}</span>
                          <span className="tp-sql-lineage-name">{stage.label}</span>
                        </button>
                      </React.Fragment>
                    )
                  })}
                </div>
                <div className="tp-sql-lineage-controls">
                  {activeStep?.fingerprint && (
                    <span
                      className="tp-lg-proof-pill"
                      title={`Deterministic SHA-256 over all ${activeStep.fingerprint.rows.toLocaleString('en-US')} rows`}
                    >
                      {`✓ #${activeStep.fingerprint.hash.slice(0, 8)}`}
                    </span>
                  )}
                  {inspectedStage && (
                    <button
                      type="button"
                      className="tp-run-link"
                      title="Return editor to the complete end-to-end SQL"
                      onClick={resetToFullWorkup}
                    >
                      Full SQL
                    </button>
                  )}
                  {inspectedStage?.stepId && inspectedStage.stepId !== activeStep?.id && onOpenStepById && (
                    <button
                      type="button"
                      className="tp-run-link"
                      title="Open this upstream step's rows and visual"
                      onClick={() => onOpenStepById(inspectedStage.stepId!)}
                    >
                      Open step ↗
                    </button>
                  )}
                  <button
                    type="button"
                    className={`tp-mcp-btn tp-sql-lineage-graph-btn ${connectedGraphOpen ? 'active' : ''}`}
                    aria-expanded={connectedGraphOpen}
                    title="Toggle interactive lineage graph connected live to the SQL editor below"
                    onClick={() => setConnectedGraphOpen(o => !o)}
                  >
                    {connectedGraphOpen ? 'Graph ▴' : 'Graph ▾'}
                  </button>
                </div>
              </div>
            )}
            {connectedGraphOpen && connectedLineage && (
              <div className="tp-sql-lineage-graph-split" aria-label="Connected lineage diagram">
                <LineageGraph
                  graph={connectedLineage.graph}
                  sqlFontSize={sqlFontSize}
                  compact={true}
                  activeNodeId={inspectedStage?.graphNodeId ?? null}
                  onInspectNode={inspectGraphNode}
                  onJumpToStep={onOpenStepById}
                  onOpenSql={openLineageSql}
                  notify={notify}
                />
              </div>
            )}
            {inspectedStage?.code && (
              <SpaciousStageCodeViewer
                badge={inspectedStage.badge}
                label={inspectedStage.label}
                code={inspectedStage.code}
                language={inspectedStage.language}
                fontSize={sqlFontSize}
                onClose={resetToFullWorkup}
                notify={notify}
              />
            )}
            {!inspectedStage?.code && hasUpstreamFileWorkup && (
              <div className="tp-sql-provenance-note" role="note">
                <div className="tp-sql-file-note-copy">
                  <span className="tp-sql-prov-badge">
                    {showingComposedFullCte ? 'CSV Workup' : 'Local DuckDB'}
                  </span>
                  <span>
                    {showingComposedFullCte
                      ? (
                          <>
                            Showing upstream SQL workup that produced
                            {' '}
                            <code>{workup?.localFileName}</code>
                            .
                          </>
                        )
                      : (
                          <>
                            Querying local CSV snapshot
                            {' '}
                            <code>{workup?.localFileName}</code>
                            {' directly in DuckDB.'}
                          </>
                        )}
                  </span>
                </div>
                <div className="tp-sql-file-note-actions">
                  {showingComposedFullCte
                    ? (
                        <button
                          type="button"
                          className="tp-mcp-btn"
                          onClick={() => { setInspectedStage(null); setSqlScope('step') }}
                        >
                          Query CSV locally
                        </button>
                      )
                    : (
                        <button
                          type="button"
                          className="tp-mcp-btn"
                          onClick={resetToFullWorkup}
                        >
                          Show upstream workup SQL
                        </button>
                      )}
                </div>
              </div>
            )}
            {!inspectedStage?.code && isLocalFileMode && (
              <div className="tp-sql-file-note" role="note">
                <div className="tp-sql-file-note-copy">
                  <span className="tp-sql-local-badge">
                    {workup?.isLocalFileOnly ? 'Local file mode' : 'Inline snapshot'}
                  </span>
                  <span>
                    {workup?.isLocalFileOnly
                      ? (
                          <>
                            Running in local DuckDB on
                            {' '}
                            <code>{workup.localFileName ?? 'file'}</code>
                            {' — not live warehouse data.'}
                          </>
                        )
                      : 'Running on inline rows in DuckDB — not live warehouse data.'}
                  </span>
                </div>
                <div className="tp-sql-file-note-actions">
                  {remoteConnectors.length === 0
                    ? (
                        <>
                          <button
                            type="button"
                            className="tp-mcp-btn"
                            disabled={detectingWarehouses}
                            onClick={() => void handleDetectWarehouses()}
                          >
                            {detectingWarehouses ? 'Detecting…' : 'Detect warehouses'}
                          </button>
                          <button
                            type="button"
                            className="tp-mcp-btn tp-mcp-btn-primary"
                            onClick={() => setConnectMenuOpen(true)}
                          >
                            Connect warehouse
                          </button>
                        </>
                      )
                    : (
                        <button
                          type="button"
                          className="tp-mcp-btn"
                          onClick={() => {
                            const primary = remoteConnectors[0]
                            const prompt = `Re-run this analysis live against ${primary.label} using a self-contained CTE with full database.schema.table names instead of the local file.`
                            void onAskAgent?.(prompt, prompt)
                          }}
                        >
                          {`Re-run live in ${remoteConnectors[0].label}`}
                        </button>
                      )}
                </div>
              </div>
            )}
            <div className="tp-ws-sql-editor" ref={sqlHostRef} style={inspectedStage?.code ? { display: 'none' } : undefined} />
            {!inspectedStage?.code && (
              <TransformAccordions items={postSqlTransforms} sqlFontSize={sqlFontSize} notify={notify} />
            )}
            {error && <div className="tp-studio-error" role="alert">{error}</div>}
          </div>
        </div>
      )}

      {!collapsed && codeTab === 'fyi' && (
        <LineageProofPanel
          step={activeStep}
          allSteps={allSteps}
          datasetName={datasetName}
          rowCount={rowCount}
          columnCount={columnCount}
          viewMode={visualMode}
          chartConfig={chartConfig}
          pivotConfig={pivotConfig}
          filterFields={filterFields}
          sqlFontSize={sqlFontSize}
          onJumpToStep={onOpenStepById}
          onOpenSql={openLineageSql}
          onOpenCode={inspectTraceItemCode}
          notify={notify}
        />
      )}
    </section>
  )
}
