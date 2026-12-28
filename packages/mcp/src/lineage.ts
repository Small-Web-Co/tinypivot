import type { ChartConfig, DataGridViewMode, PivotConfig } from '@smallwebco/tinypivot-core'
import type { RowFilter } from './store.js'
import type { AgentTraceCategory, AgentTraceItem, TraceStep } from './studio-protocol.js'
import { extractCodeWorkup, formatCodeForDisplay } from './code-trace.js'

/**
 * Pure, browser-safe proof-of-work lineage analyzer shared by Studio IDE, Notebook view,
 * and offline HTML report exports.
 *
 * Traces how a rendered chart or pivot was produced:
 *   Underlying Sources (tables/files + columns used)
 *     -> CTE stages (WITH ... AS (...), dependencies, filters & derived columns)
 *     -> Output Data Frame (rows x cols + content fingerprint hash)
 *     -> Client-side Chart / Pivot (mapped X, Y, Series / Row / Column / Value fields)
 */

export interface SqlLineageInfo {
  sources: string[]
  joins: string[]
  whereClause?: string
  groupBy: string[]
  aggregations: string[]
}

export interface LineageNode {
  stage: 'source' | 'sql' | 'dataframe' | 'visual' | 'proof'
  label: string
  summary: string
  details: string[]
  /** When this node points to an earlier step in the same isolated session, allows jumping to its underlying rows. */
  stepId?: string
}

export interface LineageGraphColumn {
  name: string
  /** Optional role tag (e.g. `X`, `Y`, `SERIES`, `AGG`, `FILTER`, `JOIN`, `ROW`, `COL`, `VAL`). */
  role?: string
}

export interface LineageGraphNode {
  id: string
  kind: 'source' | 'cte' | 'dataframe' | 'visual'
  /** 0-based left-to-right column index in the layered DAG. */
  layer: number
  badge: string
  title: string
  subtitle?: string
  /** Full qualified name or source path for tooltips and display. */
  fullName?: string
  columns: LineageGraphColumn[]
  meta: string[]
  /** SQL snippet attached directly to this lineage step / CTE / query node. */
  sql?: string
  /** Complete self-contained SQL query to load when opening this node in the SQL editor. */
  fullSql?: string
  /** Dialect label for this node's attached SQL (e.g. `Snowflake SQL`, `DuckDB SQL`). */
  dialect?: string
  /** Non-SQL code attached to an upstream agent script / transform node (e.g. Python / shell pipeline). */
  code?: string
  language?: string
  /** Optional earlier session step id so clicking can also jump to its underlying rows. */
  stepId?: string
}

export type LineageStep = TraceStep & {
  editableSql?: string
  formattedSql?: string
  sqlTool?: string
}

export interface LineageGraphEdge {
  from: string
  to: string
  label?: string
}

export interface LineageGraph {
  nodes: LineageGraphNode[]
  edges: LineageGraphEdge[]
}

export interface StepLineage {
  nodes: LineageNode[]
  /** Structured table/CTE/column DAG for the visual Lineage graph view. */
  graph: LineageGraph
  /** Concise 1-line breadcrumb summary for headers/cells. */
  oneLine: string
  /** Upstream steps in the same isolated session that supplied underlying rows to this step. */
  upstreamSteps: TraceStep[]
  sqlInfo: SqlLineageInfo
}

interface ParsedCte {
  name: string
  sql: string
  sources: string[]
  joins: string[]
  whereClause?: string
  groupBy: string[]
  outputs: string[]
  referencedByTable: Map<string, string[]>
  unqualifiedCols: string[]
}

const AGG_CORE = '(?:SUM|AVG|COUNT|MIN|MAX|MEDIAN|STDDEV|QUANTILE_CONT|APPROX_COUNT_DISTINCT|STRING_AGG|ARRAY_AGG)\\s*\\([^()]*(?:\\([^()]*\\)[^()]*)*\\)'
const AGG_FN_RE = new RegExp(`\\b(?:ROUND\\s*\\(\\s*${AGG_CORE}\\s*(?:,\\s*\\d+)?\\s*\\)|${AGG_CORE})(?:\\s+AS\\s+["\`\\w]+)?`, 'gi')
const FROM_JOIN_RE = /\b(FROM|JOIN)\s+(?:'([^']+)'|"([^"]+)"|([A-Z_][\w.$-]*))(?:\s+(?:AS\s+)?(?!(?:WHERE|JOIN|INNER|LEFT|RIGHT|FULL|OUTER|CROSS|ON|USING|GROUP|ORDER|HAVING|LIMIT|UNION|QUALIFY|WINDOW|SET|VALUES|SELECT|FROM)\b)([A-Z_]\w*))?/gi
const CTE_NAME_RE = /\b(?:WITH|,)\s*(?:RECURSIVE\s+)?["`]?([A-Z_][\w$]*)["`]?\s+AS\s*\(/gi

const SORT_LABELS: Record<string, string> = {
  'value-desc': 'desc by value',
  'value-asc': 'asc by value',
  'label-asc': 'A–Z / chronological',
  'data': 'SQL row order',
}

const TOOL_DIALECT_LABELS: Record<string, string> = {
  query_snowflake: 'Snowflake SQL',
  query_bigquery: 'BigQuery SQL',
  query_databricks: 'Databricks SQL',
  query_clickhouse: 'ClickHouse SQL',
  query_mysql: 'MySQL SQL',
  query_postgres: 'PostgreSQL SQL',
  query: 'DuckDB SQL',
}

const TOOL_BADGES: Record<string, string> = {
  query_snowflake: 'SNOWFLAKE',
  query_bigquery: 'BIGQUERY',
  query_databricks: 'DATABRICKS',
  query_clickhouse: 'CLICKHOUSE',
  query_mysql: 'MYSQL',
  query_postgres: 'POSTGRES',
}

function dialectLabelForStep(step?: LineageStep): string | undefined {
  const tool = step?.sqlTool ?? step?.tool
  return tool ? (TOOL_DIALECT_LABELS[tool] ?? (step?.sql ? 'SQL' : undefined)) : undefined
}

function stepSqlText(step?: LineageStep): string {
  return (step?.formattedSql ?? step?.sql ?? step?.editableSql ?? '').trim()
}

/**
 * When viewing a `configure_chart` or `configure_pivot` step that carries no SQL of its own,
 * resolve the latest earlier step for the same dataset that produced it (query, warehouse pull,
 * or file load with provenance SQL), normalizing any `{ code: "..." }` trace payloads.
 */
function resolveOriginStep(step: LineageStep | undefined, allSteps: LineageStep[]): LineageStep | undefined {
  if (!step)
    return undefined
  if (step.sql?.trim() || step.file || step.source || step.agentTrace?.length || step.tool === 'load_data')
    return normalizeStepProvenance(step)
  if (!step.datasetId)
    return normalizeStepProvenance(step)
  const stepIdx = allSteps.findIndex(s => s.id === step.id)
  const earlier = stepIdx >= 0 ? allSteps.slice(0, stepIdx) : allSteps
  const origin = [...earlier].reverse().find(s =>
    s.datasetId === step.datasetId
    && (Boolean(s.sql?.trim()) || Boolean(s.file) || Boolean(s.source) || Boolean(s.agentTrace?.length) || s.tool === 'load_data'),
  )
  return normalizeStepProvenance(origin ?? step)
}

const SQL_KEYWORDS = new Set([
  'select',
  'distinct',
  'from',
  'where',
  'join',
  'inner',
  'left',
  'right',
  'full',
  'outer',
  'cross',
  'on',
  'using',
  'group',
  'by',
  'order',
  'having',
  'limit',
  'offset',
  'as',
  'and',
  'or',
  'not',
  'in',
  'is',
  'null',
  'true',
  'false',
  'case',
  'when',
  'then',
  'else',
  'end',
  'between',
  'like',
  'ilike',
  'asc',
  'desc',
  'nulls',
  'first',
  'last',
  'union',
  'all',
  'except',
  'intersect',
  'with',
  'recursive',
  'over',
  'partition',
  'rows',
  'range',
  'unbounded',
  'preceding',
  'following',
  'current',
  'row',
  'qualify',
  'window',
  'cast',
  'try_cast',
  'exists',
  'any',
  'some',
  'filter',
  'within',
  'interval',
  'date',
  'timestamp',
  'time',
  'int',
  'integer',
  'bigint',
  'float',
  'double',
  'decimal',
  'numeric',
  'varchar',
  'text',
  'string',
  'boolean',
  'bool',
  'day',
  'days',
  'month',
  'months',
  'year',
  'years',
  'week',
  'weeks',
  'hour',
  'hours',
  'minute',
  'minutes',
  'second',
  'seconds',
  'quarter',
  'extract',
  'epoch',
])

const ALIAS_BLOCKLIST = new Set([
  'where',
  'join',
  'inner',
  'left',
  'right',
  'full',
  'outer',
  'cross',
  'on',
  'using',
  'group',
  'order',
  'having',
  'limit',
  'union',
  'qualify',
  'window',
  'set',
  'values',
  'select',
  'from',
])

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
}

function stripStringLiterals(sql: string): string {
  return sql.replace(/'(?:''|[^'])*'/g, ' ')
}

function cleanClause(raw: string, maxLen = 140): string {
  const oneLine = raw.replace(/\s+/g, ' ').trim()
  return oneLine.length > maxLen ? `${oneLine.slice(0, maxLen - 1)}…` : oneLine
}

function shortTableName(ref: string): { title: string, subtitle?: string } {
  if (ref.includes('/') || ref.includes('\\')) {
    const file = ref.replace(/^.*[/\\]/, '')
    const dir = ref.slice(0, Math.max(0, ref.length - file.length)).replace(/[/\\]+$/, '')
    return { title: file, subtitle: dir ? dir.split(/[/\\]/).slice(-2).join('/') : undefined }
  }
  const parts = ref.split('.')
  if (parts.length > 1) {
    return { title: parts[parts.length - 1], subtitle: parts.slice(0, -1).join('.') }
  }
  return { title: ref }
}

/** Finds the matching closing `)` for the `(` at `openIdx`, respecting quoted strings. */
function findMatchingParen(sql: string, openIdx: number): number {
  let depth = 0
  let inSingle = false
  let inDouble = false
  for (let i = openIdx; i < sql.length; i++) {
    const ch = sql[i]
    if (inSingle) {
      if (ch === '\'' && sql[i + 1] === '\'')
        i++
      else if (ch === '\'')
        inSingle = false
      continue
    }
    if (inDouble) {
      if (ch === '"' && sql[i + 1] === '"')
        i++
      else if (ch === '"')
        inDouble = false
      continue
    }
    if (ch === '\'') {
      inSingle = true
    }
    else if (ch === '"') {
      inDouble = true
    }
    else if (ch === '(') {
      depth++
    }
    else if (ch === ')') {
      depth--
      if (depth === 0)
        return i
    }
  }
  return -1
}

/** Splits `text` on top-level commas (outside parens and quotes). */
function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let inSingle = false
  let inDouble = false
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inSingle) {
      if (ch === '\'' && text[i + 1] === '\'')
        i++
      else if (ch === '\'')
        inSingle = false
      continue
    }
    if (inDouble) {
      if (ch === '"' && text[i + 1] === '"')
        i++
      else if (ch === '"')
        inDouble = false
      continue
    }
    if (ch === '\'') {
      inSingle = true
    }
    else if (ch === '"') {
      inDouble = true
    }
    else if (ch === '(') {
      depth++
    }
    else if (ch === ')') {
      depth = Math.max(0, depth - 1)
    }
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = text.slice(start).trim()
  if (tail)
    parts.push(tail)
  return parts
}

/** Finds the top-level SELECT ... FROM projection list in a single query block. */
function extractSelectOutputs(querySql: string): string[] {
  const selectMatch = /\bSELECT\s+(?:DISTINCT\s+)?/i.exec(querySql)
  if (!selectMatch)
    return []
  const start = selectMatch.index + selectMatch[0].length
  let depth = 0
  let inSingle = false
  let inDouble = false
  let end = querySql.length
  for (let i = start; i < querySql.length; i++) {
    const ch = querySql[i]
    if (inSingle) {
      if (ch === '\'' && querySql[i + 1] === '\'')
        i++
      else if (ch === '\'')
        inSingle = false
      continue
    }
    if (inDouble) {
      if (ch === '"' && querySql[i + 1] === '"')
        i++
      else if (ch === '"')
        inDouble = false
      continue
    }
    if (ch === '\'') {
      inSingle = true
    }
    else if (ch === '"') {
      inDouble = true
    }
    else if (ch === '(') {
      depth++
    }
    else if (ch === ')') {
      depth = Math.max(0, depth - 1)
    }
    else if (depth === 0 && /\bFROM\b/i.test(querySql.slice(i, i + 6)) && (i === start || /\W/.test(querySql[i - 1]))) {
      end = i
      break
    }
  }
  const items = splitTopLevelCommas(querySql.slice(start, end))
  const outputs: string[] = []
  for (const item of items) {
    const col = extractOutputName(item)
    if (col && !outputs.includes(col))
      outputs.push(col)
  }
  return outputs
}

function extractOutputName(expr: string): string | null {
  const trimmed = expr.trim()
  if (!trimmed || trimmed === '*' || trimmed.endsWith('.*'))
    return null
  // Explicit `AS alias`
  const asMatch = /\bAS\s+(?:"([^"]+)"|`([^`]+)`|([A-Z_]\w*))$/i.exec(trimmed)
  if (asMatch)
    return asMatch[1] ?? asMatch[2] ?? asMatch[3] ?? null
  // Implicit trailing alias after expression/paren: `to_char(period_start,'YYYY-MM') m`
  const bareAliasMatch = /[\s)]+(?:"([^"]+)"|`([^`]+)`|([A-Z_]\w*))$/i.exec(trimmed)
  if (bareAliasMatch) {
    const candidate = bareAliasMatch[1] ?? bareAliasMatch[2] ?? bareAliasMatch[3] ?? ''
    if (candidate && !SQL_KEYWORDS.has(candidate.toLowerCase()))
      return candidate
  }
  // Plain column or table.column
  const colMatch = /^(?:[\w"$`]+\.)?(?:"([^"]+)"|`([^`]+)`|([A-Z_]\w*))$/i.exec(trimmed)
  if (colMatch)
    return colMatch[1] ?? colMatch[2] ?? colMatch[3] ?? null
  return null
}

function parseQueryBlockRefs(blockSql: string): {
  sources: string[]
  joins: string[]
  aliases: Map<string, string>
  whereClause?: string
  groupBy: string[]
  outputs: string[]
  referencedByTable: Map<string, string[]>
  unqualifiedCols: string[]
} {
  const sources: string[] = []
  const joins: string[] = []
  const aliases = new Map<string, string>()
  const seenSources = new Set<string>()
  const tableTokens = new Set<string>()

  for (const m of blockSql.matchAll(FROM_JOIN_RE)) {
    const kw = (m[1] ?? '').toUpperCase()
    const rawName = (m[2] ?? m[3] ?? m[4] ?? '').trim()
    const maybeAlias = (m[5] ?? '').trim()
    if (!rawName)
      continue
    const lower = rawName.toLowerCase()
    if (kw === 'JOIN' && !joins.includes(rawName))
      joins.push(rawName)
    if (!seenSources.has(lower)) {
      seenSources.add(lower)
      sources.push(rawName)
    }
    tableTokens.add(lower)
    for (const part of rawName.split('.'))
      tableTokens.add(part.toLowerCase())
    aliases.set(lower, rawName)
    aliases.set(shortTableName(rawName).title.toLowerCase(), rawName)
    if (maybeAlias && !ALIAS_BLOCKLIST.has(maybeAlias.toLowerCase())) {
      aliases.set(maybeAlias.toLowerCase(), rawName)
      tableTokens.add(maybeAlias.toLowerCase())
    }
  }

  const whereMatch = /\bWHERE\s+([\s\S]+?)(?=\b(?:GROUP\s+BY|HAVING|ORDER\s+BY|LIMIT|QUALIFY|UNION|WINDOW)\b|;|$)/i.exec(blockSql)
  const whereClause = whereMatch?.[1] ? cleanClause(whereMatch[1]) : undefined

  const groupMatch = /\bGROUP\s+BY\s+([\s\S]+?)(?=\b(?:HAVING|ORDER\s+BY|LIMIT|QUALIFY|UNION|WINDOW)\b|;|$)/i.exec(blockSql)
  const groupBy = groupMatch?.[1]
    ? groupMatch[1].split(',').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
    : []

  const outputs = extractSelectOutputs(blockSql)
  const { referencedByTable, unqualifiedCols } = extractColumnRefs(blockSql, aliases, tableTokens)

  return { sources, joins, aliases, whereClause, groupBy, outputs, referencedByTable, unqualifiedCols }
}

function extractColumnRefs(
  blockSql: string,
  aliases: Map<string, string>,
  tableTokens: Set<string>,
): { referencedByTable: Map<string, string[]>, unqualifiedCols: string[] } {
  const noStrings = stripStringLiterals(blockSql)
  // Strip `FROM <ref>` and `JOIN <ref>` targets so table names aren't mistaken for columns.
  const withoutTables = noStrings
    .replace(/\b(?:FROM|JOIN)\s+(?:'[^']*'|"[^"]*"|[A-Z_][\w.$-]*)(?:\s+(?:AS\s+)?[A-Z_]\w*)?/gi, ' ')
    .replace(/\bAS\s+(?:"[^"]+"|`[^`]+`|[A-Z_]\w*)/gi, ' ')

  const referencedByTable = new Map<string, string[]>()
  const unqualifiedCols: string[] = []

  // 1) Qualified references: `alias.col`
  const qualifiedRe = /\b([A-Z_]\w*)\.([A-Z_]\w*)\b/gi
  const withoutQualified = withoutTables.replace(qualifiedRe, (full, prefix: string, col: string) => {
    const target = aliases.get(prefix.toLowerCase())
    if (!target || SQL_KEYWORDS.has(col.toLowerCase()))
      return full
    const list = referencedByTable.get(target) ?? []
    if (!list.includes(col))
      list.push(col)
    referencedByTable.set(target, list)
    return ' '
  })

  // 2) Unqualified identifiers not followed by `(` (function calls)
  const identRe = /\b([A-Z_]\w*)\b(?!\s*\()/gi
  // Strip implicit trailing aliases after closing parens: `to_char(period_start, 'YYYY-MM') m`
  const withoutImplicitAliases = withoutQualified.replace(/\)\s+([A-Z_]\w*)(?=\s*(?:,|\bFROM\b))/gi, ') ')
  for (const m of withoutImplicitAliases.matchAll(identRe)) {
    const name = m[1]
    const lower = name.toLowerCase()
    if (SQL_KEYWORDS.has(lower) || tableTokens.has(lower))
      continue
    if (!unqualifiedCols.includes(name))
      unqualifiedCols.push(name)
  }

  return { referencedByTable, unqualifiedCols }
}

/** Parses `WITH cte1 AS (...), cte2 AS (...) mainSelect` into ordered CTE blocks + the final query. */
function splitCtesAndMain(cleanedSql: string): { ctes: ParsedCte[], mainSql: string } {
  const trimmed = cleanedSql.trim()
  const withMatch = /^WITH\s+(?:RECURSIVE\s+)?/i.exec(trimmed)
  if (!withMatch)
    return { ctes: [], mainSql: trimmed }

  const ctes: ParsedCte[] = []
  let pos = withMatch[0].length

  while (pos < trimmed.length) {
    const rest = trimmed.slice(pos)
    const header = /^\s*["`]?([A-Z_][\w$]*)["`]?\s*(?:\([^)]*\))?\s+AS\s*\(/i.exec(rest)
    if (!header)
      break
    const cteName = header[1]
    const openIdx = pos + header[0].length - 1
    const closeIdx = findMatchingParen(trimmed, openIdx)
    if (closeIdx < 0)
      break
    const innerSql = trimmed.slice(openIdx + 1, closeIdx).trim()
    const refs = parseQueryBlockRefs(innerSql)
    ctes.push({
      name: cteName,
      sql: innerSql,
      sources: refs.sources,
      joins: refs.joins,
      whereClause: refs.whereClause,
      groupBy: refs.groupBy,
      outputs: refs.outputs,
      referencedByTable: refs.referencedByTable,
      unqualifiedCols: refs.unqualifiedCols,
    })
    pos = closeIdx + 1
    const comma = /^\s*,/.exec(trimmed.slice(pos))
    if (comma) {
      pos += comma[0].length
      continue
    }
    break
  }

  return { ctes, mainSql: trimmed.slice(pos).trim() }
}

/** Extracts source tables/files, joins, WHERE filters, GROUP BY keys, and SQL aggregations. */
export function extractSqlLineage(sql?: string): SqlLineageInfo {
  if (!sql?.trim())
    return { sources: [], joins: [], groupBy: [], aggregations: [] }

  const cleaned = stripSqlComments(sql)

  // Ignore CTE names defined in WITH ... AS (...) so only real upstream tables/files appear as sources.
  const cteNames = new Set<string>(splitCtesAndMain(cleaned).ctes.map(c => c.name.toLowerCase()))
  for (const m of cleaned.matchAll(CTE_NAME_RE)) {
    if (m[1])
      cteNames.add(m[1].toLowerCase())
  }

  const sources: string[] = []
  const joins: string[] = []
  const seenSources = new Set<string>()
  for (const m of cleaned.matchAll(FROM_JOIN_RE)) {
    const kw = (m[1] ?? '').toUpperCase()
    const rawName = (m[2] ?? m[3] ?? m[4] ?? '').trim()
    if (!rawName || cteNames.has(rawName.toLowerCase()))
      continue
    if (kw === 'JOIN' && !joins.includes(rawName))
      joins.push(rawName)
    if (!seenSources.has(rawName.toLowerCase())) {
      seenSources.add(rawName.toLowerCase())
      sources.push(rawName)
    }
  }

  // Extract WHERE clause up to GROUP BY / HAVING / ORDER BY / LIMIT / QUALIFY / UNION / ;
  const whereMatch = /\bWHERE\s+([\s\S]+?)(?=\b(?:GROUP\s+BY|HAVING|ORDER\s+BY|LIMIT|QUALIFY|UNION|WINDOW)\b|;|$)/i.exec(cleaned)
  const whereClause = whereMatch?.[1] ? cleanClause(whereMatch[1]) : undefined

  // Extract GROUP BY columns
  const groupMatch = /\bGROUP\s+BY\s+([\s\S]+?)(?=\b(?:HAVING|ORDER\s+BY|LIMIT|QUALIFY|UNION|WINDOW)\b|;|$)/i.exec(cleaned)
  const groupBy = groupMatch?.[1]
    ? groupMatch[1].split(',').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean)
    : []

  // Extract SQL aggregate expressions (deduplicated)
  const aggregations: string[] = []
  const seenAggs = new Set<string>()
  for (const m of cleaned.matchAll(AGG_FN_RE)) {
    const expr = cleanClause(m[0], 80)
    const key = expr.toLowerCase()
    if (!seenAggs.has(key)) {
      seenAggs.add(key)
      aggregations.push(expr)
    }
  }

  return { sources, joins, whereClause, groupBy, aggregations }
}

function normalizeTableRef(ref: string): string {
  const base = ref.replace(/^.*[/\\]/, '').toLowerCase()
  return base.replace(/\.(?:csv|tsv|json|jsonl|parquet|xlsx|xls)$/i, '')
}

function findUpstreamSteps(step: LineageStep, allSteps: LineageStep[], sources: string[]): LineageStep[] {
  if (sources.length === 0)
    return []
  const stepIdx = allSteps.findIndex(s => s.id === step.id)
  const earlier = stepIdx >= 0 ? allSteps.slice(0, stepIdx) : allSteps
  const matched: LineageStep[] = []
  const seenIds = new Set<string>()

  for (const src of sources) {
    const normSrc = normalizeTableRef(src)
    // Pick the most recent earlier step matching datasetId, source file path, or slugged name.
    const candidate = [...earlier].reverse().find((s) => {
      if (s.id === step.id || !s.datasetId || s.tool === 'reply' || s.tool === 'note' || s.tool === 'profile')
        return false
      if (s.datasetId.toLowerCase() === src.toLowerCase())
        return true
      if (s.file && normalizeTableRef(s.file) === normSrc)
        return true
      if (s.datasetName && s.datasetName.toLowerCase().replace(/[^a-z0-9]+/g, '_') === normSrc)
        return true
      return false
    })
    if (candidate && !seenIds.has(candidate.id)) {
      seenIds.add(candidate.id)
      matched.push(candidate)
    }
  }
  return matched
}

function formatBytes(bytes: number): string {
  if (bytes < 1024)
    return `${bytes} B`
  return bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function collectSourceColumns(
  sourceName: string,
  ctes: ParsedCte[],
  mainRefs: ReturnType<typeof parseQueryBlockRefs>,
): LineageGraphColumn[] {
  const cols: string[] = []
  const add = (col: string) => {
    if (col && !cols.includes(col))
      cols.push(col)
  }
  const blocks = [...ctes, mainRefs]
  for (const block of blocks) {
    if (!block.sources.some(s => s.toLowerCase() === sourceName.toLowerCase()))
      continue
    for (const col of block.referencedByTable.get(sourceName) ?? [])
      add(col)
    if (block.sources.length === 1) {
      for (const col of block.unqualifiedCols)
        add(col)
    }
  }
  return cols.slice(0, 12).map(name => ({ name }))
}

function buildVisualColumns(
  viewMode: DataGridViewMode,
  chartConfig?: Partial<ChartConfig>,
  pivotConfig?: Partial<PivotConfig>,
  filterFields?: string[],
): { badge: string, title: string, columns: LineageGraphColumn[], meta: string[] } {
  const columns: LineageGraphColumn[] = []
  const add = (name: string | undefined, role: string) => {
    if (name && !columns.some(c => c.name === name && c.role === role))
      columns.push({ name, role })
  }

  if (viewMode === 'pivot' && pivotConfig) {
    for (const f of pivotConfig.rowFields ?? [])
      add(f, 'ROW')
    for (const f of pivotConfig.columnFields ?? [])
      add(f, 'COL')
    for (const v of pivotConfig.valueFields ?? [])
      add(v.field, v.aggregation.toUpperCase())
    for (const f of filterFields ?? [])
      add(f, 'FILTER')
    return {
      badge: 'PIVOT',
      title: 'Pivot Table',
      columns,
      meta: [
        ...(pivotConfig.rowFields?.length ? [`Rows: ${pivotConfig.rowFields.join(' → ')}`] : []),
        ...(pivotConfig.columnFields?.length ? [`Cols: ${pivotConfig.columnFields.join(' → ')}`] : []),
      ],
    }
  }

  if (viewMode === 'chart' && chartConfig) {
    const typeLabel = (chartConfig.type ?? 'bar').toUpperCase()
    add(chartConfig.xAxis?.field, 'X')
    if (chartConfig.yAxis?.field)
      add(chartConfig.yAxis.field, (chartConfig.yAxis.aggregation ?? 'sum').toUpperCase())
    add(chartConfig.seriesField?.field, 'SERIES')
    add(chartConfig.targetField?.field, 'TARGET')
    for (const f of filterFields ?? [])
      add(f, 'FILTER')
    const sortKey = chartConfig.options?.sortOrder ?? 'value-desc'
    return {
      badge: `${typeLabel} CHART`,
      title: chartConfig.options?.title || `${chartConfig.type ?? 'bar'} chart`,
      columns,
      meta: [`Sort: ${SORT_LABELS[sortKey] ?? sortKey}`],
    }
  }

  return {
    badge: 'DATA GRID',
    title: 'Raw Table View',
    columns: [],
    meta: ['No client aggregation'],
  }
}

/** Assigns 0-based left-to-right topological layers from DAG edges (cycle-safe). */
function assignTopologicalLayers(nodes: LineageGraphNode[], edges: LineageGraphEdge[]): void {
  const parentsById = new Map<string, string[]>()
  for (const edge of edges) {
    const list = parentsById.get(edge.to) ?? []
    list.push(edge.from)
    parentsById.set(edge.to, list)
  }
  const memo = new Map<string, number>()
  const visiting = new Set<string>()
  const depthOf = (id: string): number => {
    const cached = memo.get(id)
    if (cached !== undefined)
      return cached
    if (visiting.has(id))
      return 0
    visiting.add(id)
    const parents = parentsById.get(id) ?? []
    let maxParent = -1
    for (const parentId of parents)
      maxParent = Math.max(maxParent, depthOf(parentId))
    visiting.delete(id)
    const depth = maxParent + 1
    memo.set(id, depth)
    return depth
  }
  for (const node of nodes)
    node.layer = depthOf(node.id)
}

function addUpstreamSources(params: {
  upstream: LineageStep
  upstreamNodeId: string
  allSteps: LineageStep[]
  nodes: LineageGraphNode[]
  edges: LineageGraphEdge[]
  seenNodeIds: Set<string>
  visitedStepIds: Set<string>
  depth: number
}): void {
  const { upstream, upstreamNodeId, allSteps, nodes, edges, seenNodeIds, visitedStepIds, depth } = params
  if (depth >= 3 || visitedStepIds.has(upstream.id))
    return
  visitedStepIds.add(upstream.id)

  const upstreamSql = stepSqlText(upstream)
  if (!upstreamSql)
    return
  const upInfo = extractSqlLineage(upstreamSql)
  if (upInfo.sources.length === 0)
    return

  const upCleaned = stripSqlComments(upstreamSql)
  const { ctes: upCtes, mainSql: upMainSql } = splitCtesAndMain(upCleaned)
  const upMainRefs = upMainSql ? parseQueryBlockRefs(upMainSql) : parseQueryBlockRefs('')
  const upMatches = findUpstreamSteps(upstream, allSteps, upInfo.sources)

  for (const rawSrc of upInfo.sources) {
    const rawId = `src:${rawSrc.toLowerCase()}`
    const nestedStep = upMatches.find(s =>
      s.datasetId?.toLowerCase() === rawSrc.toLowerCase()
      || (s.file && normalizeTableRef(s.file) === normalizeTableRef(rawSrc)),
    )
    if (!seenNodeIds.has(rawId)) {
      seenNodeIds.add(rawId)
      const { title, subtitle } = shortTableName(rawSrc)
      const cols = collectSourceColumns(rawSrc, upCtes, upMainRefs)
      const fallbackCols = cols.length > 0 ? cols : (nestedStep?.columns ?? []).slice(0, 10).map(name => ({ name }))
      const isFile = /\.(?:csv|tsv|json|jsonl|parquet|xlsx|xls)$/i.test(rawSrc) || rawSrc.includes('/')
      const nestedSql = nestedStep ? stepSqlText(nestedStep) : ''
      nodes.push({
        id: rawId,
        kind: 'source',
        layer: 0,
        badge: nestedStep ? (TOOL_BADGES[nestedStep.sqlTool ?? nestedStep.tool] ?? 'UPSTREAM') : isFile ? 'FILE' : 'TABLE',
        title: nestedStep?.datasetName ?? title,
        subtitle,
        fullName: rawSrc,
        columns: fallbackCols,
        meta: [
          ...(nestedStep?.rows !== undefined ? [`${nestedStep.rows.toLocaleString('en-US')} rows`] : []),
          ...(nestedStep?.fingerprint ? [`#${nestedStep.fingerprint.hash.slice(0, 8)}`] : []),
        ],
        ...(nestedSql ? { sql: nestedSql, fullSql: nestedSql, dialect: dialectLabelForStep(nestedStep) } : {}),
        stepId: nestedStep?.id,
      })
    }
    const joined = upInfo.joins.some(j => j.toLowerCase() === rawSrc.toLowerCase())
    edges.push({ from: rawId, to: upstreamNodeId, ...(joined ? { label: 'JOIN' } : {}) })
    if (nestedStep) {
      addUpstreamSources({
        upstream: nestedStep,
        upstreamNodeId: rawId,
        allSteps,
        nodes,
        edges,
        seenNodeIds,
        visitedStepIds,
        depth: depth + 1,
      })
    }
  }
}

function buildLineageGraph(params: {
  step?: LineageStep
  allSteps: LineageStep[]
  sql: string
  sqlInfo: SqlLineageInfo
  upstreamSteps: LineageStep[]
  datasetName: string
  rowCount: number
  colCount: number
  viewMode: DataGridViewMode
  chartConfig?: Partial<ChartConfig>
  pivotConfig?: Partial<PivotConfig>
  filterFields?: string[]
}): LineageGraph {
  const { step, allSteps, sql, sqlInfo, upstreamSteps, datasetName, rowCount, colCount, viewMode, chartConfig, pivotConfig, filterFields } = params
  const nodes: LineageGraphNode[] = []
  const edges: LineageGraphEdge[] = []
  const seenNodeIds = new Set<string>()
  const stepDialect = dialectLabelForStep(step)

  const cleaned = sql.trim() ? stripSqlComments(sql) : ''
  const { ctes, mainSql } = cleaned ? splitCtesAndMain(cleaned) : { ctes: [], mainSql: '' }
  const mainRefs = mainSql ? parseQueryBlockRefs(mainSql) : parseQueryBlockRefs('')

  const nodeIdByRef = new Map<string, string>()

  // Source tables / files / upstream session steps (with recursive upstream SQL expansion)
  if (sqlInfo.sources.length > 0) {
    const visitedStepIds = new Set<string>(step ? [step.id] : [])
    for (const src of sqlInfo.sources) {
      const id = `src:${src.toLowerCase()}`
      const upstream = upstreamSteps.find(s =>
        s.datasetId?.toLowerCase() === src.toLowerCase()
        || (s.file && normalizeTableRef(s.file) === normalizeTableRef(src)),
      )
      const selfFilePath = !upstream && step && src.toLowerCase() === step.datasetId?.toLowerCase()
        ? (step.source?.file ?? step.file)
        : undefined
      const effectiveRef = selfFilePath ?? src
      const { title, subtitle } = shortTableName(effectiveRef)
      const cols = collectSourceColumns(src, ctes, mainRefs)
      const fallbackCols = cols.length > 0
        ? cols
        : ((upstream ?? (selfFilePath ? step : undefined))?.columns ?? []).slice(0, 10).map(name => ({ name }))
      const isFile = Boolean(selfFilePath) || /\.(?:csv|tsv|json|jsonl|parquet|xlsx|xls)$/i.test(effectiveRef) || effectiveRef.includes('/')
      const upstreamFile = upstream?.source?.file ?? upstream?.file ?? selfFilePath
      const upstreamWhere = upstream?.where ?? (selfFilePath ? step?.where : undefined)
      const upstreamSql = (upstream ? stepSqlText(upstream) : '') || (upstreamFile ? buildDuckDbFileReadSql(upstreamFile, upstreamWhere) : isFile ? buildDuckDbFileReadSql(effectiveRef) : '')
      const upstreamDialect = upstream ? (dialectLabelForStep(upstream) ?? (upstreamFile ? 'DuckDB SQL' : undefined)) : isFile ? 'DuckDB SQL' : undefined
      const upstreamBadge = upstream
        ? (TOOL_BADGES[upstream.sqlTool ?? upstream.tool] ?? (upstreamFile ? 'FILE → DUCKDB' : 'UPSTREAM'))
        : selfFilePath ? 'FILE → DUCKDB' : isFile ? 'FILE' : 'TABLE'
      seenNodeIds.add(id)
      nodes.push({
        id,
        kind: 'source',
        layer: 0,
        badge: upstreamBadge,
        title: upstream?.datasetName ?? title,
        subtitle: upstream && !subtitle ? (upstream.file ? shortTableName(upstream.file).subtitle : undefined) : subtitle,
        fullName: effectiveRef,
        columns: fallbackCols,
        meta: [
          ...(upstream?.rows !== undefined ? [`${upstream.rows.toLocaleString('en-US')} rows`] : []),
          ...(upstream?.fingerprint ? [`#${upstream.fingerprint.hash.slice(0, 8)}`] : []),
        ],
        ...(upstreamSql ? { sql: upstreamSql, fullSql: upstreamSql, dialect: upstreamDialect } : {}),
        stepId: upstream?.id,
      })
      nodeIdByRef.set(src.toLowerCase(), id)

      if (upstream && stepSqlText(upstream)) {
        addUpstreamSources({
          upstream,
          upstreamNodeId: id,
          allSteps,
          nodes,
          edges,
          seenNodeIds,
          visitedStepIds,
          depth: 0,
        })
      }
    }
  }
  else {
    const filePath = step?.source?.file ?? step?.file
    const id = 'src:primary'
    const { title, subtitle } = filePath ? shortTableName(filePath) : { title: step?.tool === 'load_data' ? 'Inline agent data' : datasetName, subtitle: undefined }
    const whereCols = (step?.where ?? []).map(w => ({ name: w.field, role: 'FILTER' }))
    const fallbackCols = whereCols.length > 0 ? whereCols : (step?.columns ?? []).slice(0, 10).map(name => ({ name }))
    const sourceSql = sql.trim() || (filePath ? buildDuckDbFileReadSql(filePath, step?.where) : '')
    seenNodeIds.add(id)
    nodes.push({
      id,
      kind: 'source',
      layer: 0,
      badge: filePath ? 'FILE' : 'SOURCE',
      title,
      subtitle,
      fullName: filePath ?? datasetName,
      columns: fallbackCols,
      meta: [
        ...(step?.source ? [formatBytes(step.source.bytes)] : []),
        ...(step?.where?.length ? step.where.map(w => `${w.field} IN (${w.equals.join(', ')})`).slice(0, 2) : []),
      ],
      ...(sourceSql ? { sql: sourceSql, fullSql: sourceSql, dialect: stepDialect ?? 'DuckDB SQL' } : {}),
    })
    nodeIdByRef.set('primary', id)

    // Expand upstream file-development steps from `step.agentTrace` (e.g. Python/shell filter & export)
    const devSteps = (step?.agentTrace ?? []).filter(t => !t.sql && (t.category === 'export' || t.category === 'filter' || t.category === 'transform'))
    for (const dev of devSteps.slice(-3)) {
      const devId = `trace:${dev.id}`
      const parentIds: string[] = []
      for (const rawSrc of dev.sources ?? []) {
        if (filePath && normalizeTableRef(rawSrc) === normalizeTableRef(filePath))
          continue
        const rawSrcId = `src:trace:${rawSrc.toLowerCase()}`
        if (!seenNodeIds.has(rawSrcId)) {
          seenNodeIds.add(rawSrcId)
          const parsed = shortTableName(rawSrc)
          nodes.push({
            id: rawSrcId,
            kind: 'source',
            layer: 0,
            badge: 'RAW SOURCE',
            title: parsed.title,
            subtitle: parsed.subtitle,
            fullName: rawSrc,
            columns: [],
            meta: [],
            ...(/\.(?:csv|tsv|parquet|pq|json|jsonl)$/i.test(rawSrc)
              ? { sql: buildDuckDbFileReadSql(rawSrc), fullSql: buildDuckDbFileReadSql(rawSrc), dialect: 'DuckDB SQL' }
              : {}),
          })
        }
        parentIds.push(rawSrcId)
      }
      nodes.push({
        id: devId,
        kind: 'cte',
        layer: 0,
        badge: dev.badge,
        title: dev.title,
        columns: [],
        meta: [...(dev.filters ?? []).slice(0, 3), ...(dev.outcome ? [dev.outcome] : [])],
        ...(dev.code ? { code: dev.code, language: dev.language } : {}),
      })
      for (const pid of parentIds)
        edges.push({ from: pid, to: devId })
      edges.push({ from: devId, to: id })
    }
  }

  // CTE stages
  for (const cte of ctes) {
    const cteId = `cte:${cte.name.toLowerCase()}`
    const upstreamIds: Array<{ id: string, joined: boolean }> = []
    for (const src of cte.sources) {
      const targetId = nodeIdByRef.get(src.toLowerCase())
      if (targetId)
        upstreamIds.push({ id: targetId, joined: cte.joins.some(j => j.toLowerCase() === src.toLowerCase()) })
    }
    nodeIdByRef.set(cte.name.toLowerCase(), cteId)

    const cteCols: LineageGraphColumn[] = (cte.outputs.length > 0 ? cte.outputs : cte.unqualifiedCols)
      .slice(0, 10)
      .map(name => ({ name }))
    const cteMeta: string[] = []
    if (cte.whereClause)
      cteMeta.push(`WHERE ${cleanClause(cte.whereClause, 68)}`)
    if (cte.groupBy.length > 0)
      cteMeta.push(`GROUP BY ${cte.groupBy.join(', ')}`)

    nodes.push({
      id: cteId,
      kind: 'cte',
      layer: 0,
      badge: 'CTE',
      title: cte.name,
      columns: cteCols,
      meta: cteMeta,
      sql: cte.sql,
      fullSql: sql.trim() || cte.sql,
      dialect: stepDialect,
    })

    for (const up of upstreamIds) {
      edges.push({ from: up.id, to: cteId, ...(up.joined ? { label: 'JOIN' } : {}) })
    }
  }

  // Output Data Frame node
  const dfId = 'df:output'
  const dfColNames = step?.columns?.length
    ? step.columns
    : mainRefs.outputs.length > 0
      ? mainRefs.outputs
      : []
  const dfCols: LineageGraphColumn[] = dfColNames.slice(0, 12).map(name => ({ name }))
  const dfMeta: string[] = [
    `${rowCount.toLocaleString('en-US')} row${rowCount === 1 ? '' : 's'}${colCount ? ` × ${colCount} cols` : ''}`,
  ]
  if (mainRefs.groupBy.length > 0)
    dfMeta.push(`GROUP BY ${mainRefs.groupBy.join(', ')}`)
  else if (sqlInfo.groupBy.length > 0 && ctes.length === 0)
    dfMeta.push(`GROUP BY ${sqlInfo.groupBy.join(', ')}`)
  if (sqlInfo.aggregations.length > 0)
    dfMeta.push(`${sqlInfo.aggregations.length} agg${sqlInfo.aggregations.length === 1 ? '' : 's'}`)
  if (step?.fingerprint)
    dfMeta.push(`#${step.fingerprint.hash.slice(0, 8)}`)

  nodes.push({
    id: dfId,
    kind: 'dataframe',
    layer: 0,
    badge: sql.trim() ? 'QUERY RESULT' : 'DATA FRAME',
    title: datasetName,
    columns: dfCols,
    meta: dfMeta,
    sql: (ctes.length > 0 ? mainSql : sql.trim()) || mainSql || undefined,
    fullSql: sql.trim() || undefined,
    dialect: stepDialect,
  })

  // Connect final query's inputs -> Data Frame
  const mainInputs = mainRefs.sources.length > 0
    ? mainRefs.sources.map(s => ({ id: nodeIdByRef.get(s.toLowerCase()), joined: mainRefs.joins.some(j => j.toLowerCase() === s.toLowerCase()) }))
    : Array.from(nodeIdByRef.values()).slice(-1).map(id => ({ id, joined: false }))

  const connectedToDf = new Set<string>()
  for (const input of mainInputs) {
    if (input.id && !connectedToDf.has(input.id)) {
      connectedToDf.add(input.id)
      edges.push({ from: input.id, to: dfId, ...(input.joined ? { label: 'JOIN' } : {}) })
    }
  }
  if (connectedToDf.size === 0 && nodes.length > 1) {
    const fallbackParent = nodes[nodes.length - 2]
    edges.push({ from: fallbackParent.id, to: dfId })
  }

  // Visual (Chart / Pivot / Grid) node
  const visId = 'vis:output'
  const visual = buildVisualColumns(viewMode, chartConfig, pivotConfig, filterFields)
  const visSourceAlias = step?.datasetId || datasetName.replace(/\W+/g, '_') || 'result_rows'
  const visRollup = buildVisualRollupSql(visSourceAlias, { viewMode, chartConfig, pivotConfig })
  nodes.push({
    id: visId,
    kind: 'visual',
    layer: 0,
    badge: visual.badge,
    title: visual.title,
    columns: visual.columns,
    meta: visual.meta,
    ...(visRollup ? { sql: visRollup.sql, fullSql: visRollup.sql, dialect: 'DuckDB SQL' } : {}),
  })
  edges.push({ from: dfId, to: visId })

  assignTopologicalLayers(nodes, edges)
  nodes.sort((a, b) => a.layer - b.layer)
  return { nodes, edges }
}

/** Builds a complete, easy-to-read proof-of-work lineage chain and visual DAG for one Studio step. */
export function buildStepLineage(
  step: LineageStep | undefined,
  allSteps: LineageStep[],
  options: {
    datasetName?: string
    rowCount?: number
    columnCount?: number
    viewMode?: DataGridViewMode
    chartConfig?: Partial<ChartConfig>
    pivotConfig?: Partial<PivotConfig>
    filterFields?: string[]
  } = {},
): StepLineage {
  const originStep = resolveOriginStep(step, allSteps)
  const sql = stepSqlText(originStep)
  const sqlInfo = extractSqlLineage(sql)
  const upstreamSteps = originStep ? findUpstreamSteps(originStep, allSteps, sqlInfo.sources) : []
  const nodes: LineageNode[] = []

  const rowCount = options.rowCount ?? step?.rows ?? originStep?.rows ?? 0
  const colCount = options.columnCount ?? step?.columns?.length ?? originStep?.columns?.length ?? 0
  const datasetName = options.datasetName ?? step?.datasetName ?? originStep?.datasetName ?? 'Dataset'
  const viewMode = options.viewMode ?? step?.viewMode ?? originStep?.viewMode ?? 'chart'
  const chartConfig = options.chartConfig ?? step?.chartConfig ?? originStep?.chartConfig
  const pivotConfig = options.pivotConfig ?? step?.pivotConfig ?? originStep?.pivotConfig

  // 1) Source / Underlying Rows node
  if ((originStep?.file || originStep?.source) && !sql) {
    const fileName = (originStep.source?.file ?? originStep.file ?? '').replace(/^.*[/\\]/, '')
    const details: string[] = []
    if (originStep.source)
      details.push(`${formatBytes(originStep.source.bytes)} · modified ${new Date(originStep.source.modifiedAt).toLocaleString()}`)
    if (originStep.where?.length)
      details.push(`Pre-filtered: ${originStep.where.map(w => `${w.field} IN (${w.equals.join(', ')})`).join(' AND ')}`)
    nodes.push({
      stage: 'source',
      label: 'Source File',
      summary: fileName || 'Local file',
      details,
    })
  }
  else if (upstreamSteps.length > 0) {
    const primary = upstreamSteps[0]
    const totalUpstreamRows = upstreamSteps.reduce((sum, s) => sum + (s.rows ?? 0), 0)
    const details = upstreamSteps.map(s =>
      `${s.datasetName ?? s.datasetId} (${(s.rows ?? 0).toLocaleString('en-US')} underlying rows${s.fingerprint ? ` · #${s.fingerprint.hash.slice(0, 8)}` : ''})`,
    )
    nodes.push({
      stage: 'source',
      label: 'Underlying Rows',
      summary: upstreamSteps.length === 1
        ? `${primary.datasetName ?? primary.datasetId} (${(primary.rows ?? 0).toLocaleString('en-US')} rows)`
        : `${upstreamSteps.length} upstream tables (${totalUpstreamRows.toLocaleString('en-US')} rows)`,
      details,
      stepId: primary.id,
    })
  }
  else if (sqlInfo.sources.length > 0) {
    nodes.push({
      stage: 'source',
      label: 'Source Table',
      summary: sqlInfo.sources.join(', '),
      details: sqlInfo.joins.length > 0 ? [`Joined: ${sqlInfo.joins.join(', ')}`] : [],
    })
  }
  else {
    nodes.push({
      stage: 'source',
      label: 'Source',
      summary: step?.tool === 'load_data' ? 'Inline agent data' : datasetName,
      details: [],
    })
  }

  // 2) SQL Transformation & Aggregation node
  if (sql.trim()) {
    const details: string[] = []
    if (sqlInfo.whereClause)
      details.push(`Filter: WHERE ${sqlInfo.whereClause}`)
    if (sqlInfo.groupBy.length > 0)
      details.push(`Group by: ${sqlInfo.groupBy.join(', ')}`)
    if (sqlInfo.aggregations.length > 0)
      details.push(`Aggregations: ${sqlInfo.aggregations.join(', ')}`)
    if (step?.editedAt)
      details.push(`User-edited SQL (v${(step.revisions?.length ?? 0) + 1})`)

    const summaryParts: string[] = []
    if (sqlInfo.groupBy.length > 0)
      summaryParts.push(`GROUP BY ${sqlInfo.groupBy.join(', ')}`)
    if (sqlInfo.aggregations.length > 0)
      summaryParts.push(sqlInfo.aggregations.slice(0, 2).join(', ') + (sqlInfo.aggregations.length > 2 ? ` +${sqlInfo.aggregations.length - 2}` : ''))
    if (summaryParts.length === 0)
      summaryParts.push(sqlInfo.whereClause ? 'Filtered SELECT' : 'DuckDB SELECT')

    nodes.push({
      stage: 'sql',
      label: 'SQL Transform',
      summary: summaryParts.join(' · '),
      details,
    })
  }

  // 3) Output Data Frame node
  const upstreamRows = upstreamSteps.length === 1 ? upstreamSteps[0].rows : undefined
  const rowRatio = typeof upstreamRows === 'number' && upstreamRows > 0 && upstreamRows !== rowCount
    ? `${upstreamRows.toLocaleString('en-US')} → ${rowCount.toLocaleString('en-US')} rows`
    : `${rowCount.toLocaleString('en-US')} row${rowCount === 1 ? '' : 's'}${colCount ? ` × ${colCount} cols` : ''}`
  const dfDetails: string[] = []
  if (step?.fingerprint)
    dfDetails.push(`Fingerprint: #${step.fingerprint.hash.slice(0, 12)} (${step.fingerprint.rows.toLocaleString('en-US')} rows)`)
  if (options.filterFields?.length)
    dfDetails.push(`Dashboard filters: ${options.filterFields.join(', ')}`)
  nodes.push({
    stage: 'dataframe',
    label: 'Data Frame',
    summary: rowRatio,
    details: dfDetails,
  })

  // 4) Client-side Chart / Pivot Aggregation node
  if (viewMode === 'pivot' && pivotConfig) {
    const aggText = pivotConfig.valueFields?.map(v => `${v.aggregation}(${v.field})`).join(', ') || 'values'
    const dims = [...(pivotConfig.rowFields ?? []), ...(pivotConfig.columnFields ?? [])]
    nodes.push({
      stage: 'visual',
      label: 'Pivot (JS/TS)',
      summary: `${aggText}${dims.length ? ` by ${dims.join(' × ')}` : ''}`,
      details: [
        ...(pivotConfig.rowFields?.length ? [`Rows: ${pivotConfig.rowFields.join(' → ')}`] : []),
        ...(pivotConfig.columnFields?.length ? [`Columns: ${pivotConfig.columnFields.join(' → ')}`] : []),
      ],
    })
  }
  else if (viewMode === 'chart' && chartConfig) {
    const yAgg = chartConfig.yAxis?.field ? `${chartConfig.yAxis.aggregation ?? 'sum'}(${chartConfig.yAxis.field})` : ''
    const xDim = chartConfig.xAxis?.field ?? ''
    const sortKey = chartConfig.options?.sortOrder ?? 'value-desc'
    const details = [
      ...(chartConfig.seriesField?.field ? [`Series split: ${chartConfig.seriesField.field}`] : []),
      `Sort: ${SORT_LABELS[sortKey] ?? sortKey}`,
    ]
    nodes.push({
      stage: 'visual',
      label: 'Chart (JS/TS)',
      summary: `${chartConfig.type ?? 'bar'}: ${yAgg || 'values'}${xDim ? ` by ${xDim}` : ''}`,
      details,
    })
  }
  else {
    nodes.push({
      stage: 'visual',
      label: 'View',
      summary: 'Raw data grid (no client aggregation)',
      details: [],
    })
  }

  // 5) Proof of Work badge node
  if (step?.fingerprint) {
    nodes.push({
      stage: 'proof',
      label: 'Proof Hash',
      summary: `#${step.fingerprint.hash.slice(0, 8)}`,
      details: [`Deterministic SHA-256 over all ${step.fingerprint.rows.toLocaleString('en-US')} rows (order-independent)`],
    })
  }

  const graph = buildLineageGraph({
    step: originStep ? { ...originStep, fingerprint: step?.fingerprint ?? originStep.fingerprint } : step,
    allSteps,
    sql,
    sqlInfo,
    upstreamSteps,
    datasetName,
    rowCount,
    colCount,
    viewMode,
    chartConfig,
    pivotConfig,
    filterFields: options.filterFields,
  })

  const oneLine = nodes
    .filter(n => n.stage !== 'proof')
    .map(n => n.summary)
    .join(' → ') + (step?.fingerprint ? ` · #${step.fingerprint.hash.slice(0, 8)}` : '')

  return { nodes, graph, oneLine, upstreamSteps, sqlInfo }
}

export interface WorkupVisualContext {
  viewMode?: DataGridViewMode
  chartConfig?: Partial<ChartConfig>
  pivotConfig?: Partial<PivotConfig>
}

export interface WorkupStage {
  id: string
  label: string
  badge: string
  dialect?: string
  summary?: string
  sql: string
  code?: string
  language?: string
  stepId?: string
}

export interface FullWorkupSql {
  /** Complete end-to-end CTE chaining upstream warehouse/file/SQL steps into the final chart cut. */
  fullSql: string
  /** This step's own SQL (editable & runnable locally in DuckDB). */
  stepSql: string
  /** Ordered progression of stages (Source -> Upstream CTEs -> DuckDB Transform -> Visual Rollup) powering the connected Lineage+SQL view. */
  stages: WorkupStage[]
  /** True when `fullSql` was composed across multiple stages (upstream steps, file source, or visual rollup). */
  isComposed: boolean
  /** True when the step came from `load_file` with no upstream warehouse SQL attached. */
  isLocalFileOnly: boolean
  /** True when the step came from `load_data` (inline rows) with no upstream warehouse SQL attached. */
  isInlineDataOnly: boolean
  /** Basename of the local file when `isLocalFileOnly` is true (or when backed by a local file snapshot). */
  localFileName?: string
  /** Human-readable SQL dialect label (e.g. `Snowflake SQL`, `BigQuery SQL`, `DuckDB SQL`). */
  dialectLabel?: string
  /** SQLFluff dialect id (e.g. `snowflake`, `bigquery`, `duckdb`). */
  dialectId: string
}

const DIALECT_ID_BY_TOOL: Record<string, string> = {
  query_snowflake: 'snowflake',
  query_bigquery: 'bigquery',
  query_databricks: 'databricks',
  query_clickhouse: 'clickhouse',
  query_mysql: 'mysql',
  query_postgres: 'postgres',
}

function dialectIdFromLabel(label?: string): { id: string, label: string } | undefined {
  if (!label)
    return undefined
  const lower = label.toLowerCase()
  if (lower.includes('snowflake'))
    return { id: 'snowflake', label: 'Snowflake SQL' }
  if (lower.includes('bigquery'))
    return { id: 'bigquery', label: 'BigQuery SQL' }
  if (lower.includes('postgres'))
    return { id: 'postgres', label: 'PostgreSQL SQL' }
  if (lower.includes('databricks'))
    return { id: 'databricks', label: 'Databricks SQL' }
  if (lower.includes('clickhouse'))
    return { id: 'clickhouse', label: 'ClickHouse SQL' }
  if (lower.includes('mysql'))
    return { id: 'mysql', label: 'MySQL SQL' }
  if (lower.includes('duckdb'))
    return { id: 'duckdb', label: 'DuckDB SQL' }
  return undefined
}

function detectDialect(sql: string, tool?: string, traceDialect?: string): { id: string, label?: string } {
  if (tool && DIALECT_ID_BY_TOOL[tool])
    return { id: DIALECT_ID_BY_TOOL[tool], label: TOOL_DIALECT_LABELS[tool] }
  const fromTrace = dialectIdFromLabel(traceDialect)
  if (fromTrace)
    return fromTrace
  if (/\b(?:IFF|TO_TIMESTAMP_NTZ|NVL|TRY_TO_NUMBER|DATEADD|DATEDIFF)\s*\(/i.test(sql))
    return { id: 'snowflake', label: 'Snowflake SQL' }
  if (!readsLocalFile(sql) && /::(?:int|integer|bigint|numeric|text|varchar|date|timestamp|float|boolean)\b/i.test(sql))
    return { id: 'postgres', label: 'PostgreSQL SQL' }
  if (/`[\w-]+\.[\w-]+\.[\w-]+`/.test(sql))
    return { id: 'bigquery', label: 'BigQuery SQL' }
  if (/\bTO_CHAR\s*\(/i.test(sql) || /\b(?:FROM|JOIN)\s+[A-Z_][\w$]*\.[A-Z_][\w$]*\.[A-Z_][\w$]*/i.test(sql))
    return { id: 'snowflake', label: /\bIFF\s*\(/i.test(sql) || /\bTO_CHAR\s*\(/i.test(sql) ? 'Snowflake SQL' : 'Warehouse SQL' }
  return { id: 'duckdb', label: tool === 'load_file' || tool === 'load_data' ? 'DuckDB SQL' : undefined }
}

function stripTrailingSemicolon(sql: string): string {
  return sql.trim().replace(/;+\s*$/, '')
}

function safeCteIdentifier(name: string): string {
  return /^[a-z_]\w*$/i.test(name) ? name : `"${name.replace(/"/g, '""')}"`
}

function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, '\'\'')}'`
}

function formatRowFiltersSql(where?: RowFilter[]): string {
  if (!where?.length)
    return ''
  return where
    .map(f => `CAST(${safeCteIdentifier(f.field)} AS VARCHAR) IN (${f.equals.map(v => sqlStringLiteral(String(v))).join(', ')})`)
    .join(' AND ')
}

function formatRowFiltersDisplay(where?: RowFilter[]): string[] {
  if (!where?.length)
    return []
  return where.map(f => (f.equals.length === 1
    ? `${f.field} = ${sqlStringLiteral(String(f.equals[0]))}`
    : `${f.field} IN (${f.equals.map(v => sqlStringLiteral(String(v))).join(', ')})`))
}

/** Build the real DuckDB reader SELECT for a local file path (including any `where` pre-filters). */
export function buildDuckDbFileReadSql(filePath: string, where?: RowFilter[]): string {
  const lit = sqlStringLiteral(filePath)
  const lower = filePath.toLowerCase()
  const whereExpr = formatRowFiltersSql(where)
  const whereTail = whereExpr ? `\nWHERE ${whereExpr}` : ''
  if (lower.endsWith('.parquet') || lower.endsWith('.pq'))
    return `SELECT *\nFROM read_parquet(${lit})${whereTail}`
  if (lower.endsWith('.json') || lower.endsWith('.jsonl') || lower.endsWith('.ndjson'))
    return `SELECT *\nFROM read_json_auto(${lit})${whereTail}`
  if (lower.endsWith('.csv') || lower.endsWith('.tsv'))
    return `SELECT *\nFROM read_csv_auto(${lit})${whereTail}`
  return `SELECT *\nFROM ${lit}${whereTail}`
}

function duckDbAggSql(aggregation: string | undefined, field: string): string {
  const col = safeCteIdentifier(field)
  switch (aggregation ?? 'sum') {
    case 'avg':
      return `AVG(${col})`
    case 'count':
      return `COUNT(${col})`
    case 'countDistinct':
      return `COUNT(DISTINCT ${col})`
    case 'min':
      return `MIN(${col})`
    case 'max':
      return `MAX(${col})`
    case 'median':
      return `MEDIAN(${col})`
    case 'stdDev':
      return `STDDEV_SAMP(${col})`
    default:
      return `SUM(${col})`
  }
}

/** Synthesize the equivalent DuckDB SQL aggregation step for the active Chart or Pivot view. */
function buildVisualRollupSql(
  sourceAlias: string,
  visual: WorkupVisualContext | undefined,
): { sql: string, label: string, badge: string, summary: string } | null {
  if (!visual)
    return null
  const fromRef = safeCteIdentifier(sourceAlias)

  if (visual.viewMode === 'pivot' && visual.pivotConfig?.valueFields?.length) {
    const dims = [...(visual.pivotConfig.rowFields ?? []), ...(visual.pivotConfig.columnFields ?? [])]
      .filter((f, idx, arr) => Boolean(f) && arr.indexOf(f) === idx)
    const vals = visual.pivotConfig.valueFields
    const selectParts = [
      ...dims.map(d => safeCteIdentifier(d)),
      ...vals.map((v) => {
        const alias = safeCteIdentifier(vals.length === 1 ? v.field : `${v.field}_${v.aggregation}`)
        return `${duckDbAggSql(v.aggregation, v.field)} AS ${alias}`
      }),
    ]
    const groupClause = dims.length > 0 ? `\nGROUP BY ${dims.map(safeCteIdentifier).join(', ')}` : ''
    const orderClause = dims.length > 0 ? `\nORDER BY ${dims.map(safeCteIdentifier).join(', ')}` : ''
    const summary = `${vals.map(v => `${v.aggregation}(${v.field})`).join(', ')}${dims.length ? ` by ${dims.join(', ')}` : ''}`
    return {
      label: 'Pivot Rollup',
      badge: 'PIVOT',
      summary,
      sql: `SELECT\n  ${selectParts.join(',\n  ')}\nFROM ${fromRef}${groupClause}${orderClause}`,
    }
  }

  const chart = visual.chartConfig
  if (visual.viewMode === 'chart' && chart?.yAxis?.field) {
    const xField = chart.xAxis?.field
    const seriesField = chart.seriesField?.field
    const facetField = chart.facetField?.field
    const dims = [xField, seriesField, facetField].filter((f, idx, arr): f is string => Boolean(f) && arr.indexOf(f) === idx)
    const yField = chart.yAxis.field
    const agg = chart.yAxis.aggregation ?? 'sum'
    const yAlias = safeCteIdentifier(yField)
    const isScatter = chart.type === 'scatter' || chart.type === 'bubble'
    if (isScatter) {
      const cols = [...dims, yField, chart.sizeField?.field].filter((f, idx, arr): f is string => Boolean(f) && arr.indexOf(f) === idx)
      return {
        label: `${(chart.type ?? 'scatter').toUpperCase()} Plot`,
        badge: 'CHART',
        summary: cols.join(', '),
        sql: `SELECT\n  ${cols.map(safeCteIdentifier).join(',\n  ')}\nFROM ${fromRef}`,
      }
    }
    const selectParts = [
      ...dims.map(d => safeCteIdentifier(d)),
      `${duckDbAggSql(agg, yField)} AS ${yAlias}`,
    ]
    const groupClause = dims.length > 0 ? `\nGROUP BY ${dims.map(safeCteIdentifier).join(', ')}` : ''
    const sortOrder = chart.options?.sortOrder
    const orderClause = sortOrder === 'value-asc'
      ? `\nORDER BY ${yAlias} ASC`
      : sortOrder === 'label-asc' && dims[0]
        ? `\nORDER BY ${safeCteIdentifier(dims[0])} ASC`
        : sortOrder === 'data'
          ? ''
          : `\nORDER BY ${yAlias} DESC`
    const summary = `${chart.type ?? 'bar'} · ${agg}(${yField})${dims.length ? ` by ${dims.join(', ')}` : ''}`
    return {
      label: 'Chart Rollup',
      badge: `${(chart.type ?? 'bar').toUpperCase()} CHART`,
      summary,
      sql: `SELECT\n  ${selectParts.join(',\n  ')}\nFROM ${fromRef}${groupClause}${orderClause}`,
    }
  }

  return null
}

interface ComposedCteBlock {
  name: string
  sql: string
  comment?: string
  stage?: WorkupStage
}

function collectUpstreamCtes(
  step: LineageStep,
  allSteps: LineageStep[],
  cteBlocks: ComposedCteBlock[],
  seenCteNames: Set<string>,
  visitedStepIds: Set<string>,
  foundTools: string[],
  depth: number,
): void {
  if (depth >= 4 || visitedStepIds.has(step.id))
    return
  visitedStepIds.add(step.id)

  const sql = stepSqlText(step)
  if (!sql)
    return
  const info = extractSqlLineage(sql)
  const upstreams = findUpstreamSteps(step, allSteps, info.sources)

  for (const upstream of upstreams) {
    const upSql = upstream.sql?.trim()
    const upFile = upstream.source?.file ?? upstream.file
    const upTool = upstream.sqlTool ?? upstream.tool
    const aliasName = upstream.datasetId || upstream.datasetName?.replace(/\W+/g, '_') || `step_${cteBlocks.length + 1}`
    const aliasKey = aliasName.toLowerCase()

    if (!upSql) {
      // Include file-backed upstream steps via DuckDB read_csv_auto / read_parquet / read_json_auto
      // so the workup SQL always shows the full progression from source file into DuckDB.
      if (upFile && !seenCteNames.has(aliasKey)) {
        seenCteNames.add(aliasKey)
        const fileSql = buildDuckDbFileReadSql(upFile, upstream.where)
        const stepLabel = upstream.datasetName ?? aliasName
        const baseFile = upFile.replace(/^.*[/\\]/, '')
        cteBlocks.push({
          name: aliasName,
          sql: fileSql,
          comment: `-- DuckDB source · ${stepLabel} · file: ${upFile}`,
          stage: {
            id: `stage-src-${upstream.id}`,
            label: baseFile,
            badge: 'FILE → DUCKDB',
            dialect: 'DuckDB SQL',
            summary: typeof upstream.rows === 'number' ? `${upstream.rows.toLocaleString('en-US')} rows` : undefined,
            sql: fileSql,
            stepId: upstream.id,
          },
        })
      }
      continue
    }

    if (upTool)
      foundTools.push(upTool)

    // Recurse first so deeper dependencies come earlier in the WITH list.
    collectUpstreamCtes(upstream, allSteps, cteBlocks, seenCteNames, visitedStepIds, foundTools, depth + 1)

    const upSources = extractSqlLineage(upSql).sources
    const stepDialect = dialectLabelForStep(upstream) ?? 'SQL'
    const stepLabel = upstream.datasetName ?? upstream.datasetId ?? 'Upstream step'
    const sourceTag = upSources.length > 0 ? ` · source: ${upSources.join(', ')}` : ''
    const stepComment = `-- ${stepDialect} · ${stepLabel}${sourceTag}`

    const { ctes, mainSql } = splitCtesAndMain(stripSqlComments(upSql))
    ctes.forEach((cte, idx) => {
      const key = cte.name.toLowerCase()
      if (!seenCteNames.has(key)) {
        seenCteNames.add(key)
        const cteSql = stripTrailingSemicolon(cte.sql)
        cteBlocks.push({
          name: cte.name,
          sql: cteSql,
          ...(idx === 0 ? { comment: stepComment } : {}),
          stage: {
            id: `stage-cte-${upstream.id}-${cte.name}`,
            label: cte.name,
            badge: idx === 0 && upTool && TOOL_BADGES[upTool] ? TOOL_BADGES[upTool] : 'CTE',
            dialect: stepDialect,
            sql: cteSql,
            stepId: upstream.id,
          },
        })
      }
    })
    const body = stripTrailingSemicolon(mainSql || upSql)
    if (body && !seenCteNames.has(aliasKey)) {
      seenCteNames.add(aliasKey)
      cteBlocks.push({
        name: aliasName,
        sql: body,
        ...(ctes.length === 0 ? { comment: stepComment } : {}),
        stage: {
          id: `stage-step-${upstream.id}`,
          label: stepLabel,
          badge: upTool && TOOL_BADGES[upTool] ? TOOL_BADGES[upTool] : 'DUCKDB',
          dialect: stepDialect,
          summary: typeof upstream.rows === 'number' ? `${upstream.rows.toLocaleString('en-US')} rows` : undefined,
          sql: stripTrailingSemicolon(upSql),
          stepId: upstream.id,
        },
      })
    }
  }
}

/** Splits top-level SQL `WHERE` / `HAVING` / `QUALIFY` predicates (preserving `BETWEEN x AND y`). */
export function summarizeSqlWherePredicates(sql: string): string[] {
  if (!sql?.trim())
    return []
  const cleaned = stripSqlComments(sql)
  const predicates: string[] = []
  const clauseRe = /\b(?:WHERE|HAVING|QUALIFY)\b([\s\S]*?)(?=\b(?:GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT|QUALIFY|UNION|WINDOW)\b|\)\s*(?:,\s*["`\w]+\s+AS\s*\(|SELECT\b)|;|$)/gi

  for (const match of cleaned.matchAll(clauseRe)) {
    const clause = match[1]?.trim()
    if (!clause)
      continue
    for (const pred of splitTopLevelAnd(clause)) {
      if (pred && !predicates.some(existing => existing.toLowerCase() === pred.toLowerCase()))
        predicates.push(pred)
    }
  }
  return predicates.slice(0, 8)
}

function splitTopLevelAnd(clause: string): string[] {
  const out: string[] = []
  let depth = 0
  let inSingle = false
  let inDouble = false
  let inBetween = false
  let start = 0

  for (let i = 0; i < clause.length; i++) {
    const ch = clause[i]
    if (inSingle) {
      if (ch === '\'' && clause[i + 1] === '\'')
        i++
      else if (ch === '\'')
        inSingle = false
      continue
    }
    if (inDouble) {
      if (ch === '"' && clause[i + 1] === '"')
        i++
      else if (ch === '"')
        inDouble = false
      continue
    }
    if (ch === '\'') {
      inSingle = true
      continue
    }
    if (ch === '"') {
      inDouble = true
      continue
    }
    if (ch === '(') {
      depth++
      continue
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (depth !== 0)
      continue
    if (i > 0 && !/[\s()]/.test(clause[i - 1]))
      continue
    if (/^BETWEEN(?=[\s(])/i.test(clause.slice(i, i + 8))) {
      inBetween = true
      i += 6
      continue
    }
    if (/^AND(?=[\s(])/i.test(clause.slice(i, i + 4))) {
      if (inBetween) {
        inBetween = false
        i += 2
        continue
      }
      const chunk = compactPredicate(clause.slice(start, i))
      if (chunk)
        out.push(chunk)
      start = i + 3
      i += 2
    }
  }
  const tail = compactPredicate(clause.slice(start))
  if (tail)
    out.push(tail)
  return out
}

function compactPredicate(raw: string): string {
  const flat = raw.replace(/\s+/g, ' ').trim()
  if (!flat)
    return ''
  const shortened = flat.replace(/\b(NOT\s+)?IN\s*\(([^()]{48,})\)/gi, (full, notKw: string | undefined, inner: string) => {
    const count = inner.split(',').filter(s => s.trim().length > 0).length
    return count > 3 ? `${notKw ?? ''}IN (${count} values)` : full
  })
  return cleanClause(shortened, 96)
}

function normalizeSqlSignature(sql?: string): string {
  return (sql ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([(),])\s*/g, '$1')
    .replace(/;+\s*$/, '')
    .trim()
    .toLowerCase()
}

function unwrapCopyQueryInLineage(rawSql: string): { sql: string, outputFile?: string } {
  const m = /^\s*\\?copy\s*\(\s*([\s\S]+?)\s*\)\s*TO\s+(?:'([^']+)'|"([^"]+)"|(\S+))/i.exec(rawSql.trim())
  if (!m)
    return { sql: rawSql.trim() }
  return {
    sql: m[1].trim().replace(/;+\s*$/, ''),
    outputFile: (m[2] ?? m[3] ?? m[4])?.trim(),
  }
}

/** `FROM 'orders.csv'` is DuckDB, whose casts look just like Postgres's. */
export function readsLocalFile(sql: string): boolean {
  return /\b(?:FROM|JOIN)\s+'[^']+\.(?:csv|tsv|parquet|json|jsonl|ndjson)'/i.test(sql)
}

function inferDialectBadgeInLineage(hint: string, sql: string): { badge: string, dialect: string } {
  const lower = hint.toLowerCase()
  if (lower.includes('snowflake') || /\b(?:snowsql|snow\s+sql)\b/i.test(hint) || /\b(?:IFF|TO_TIMESTAMP_NTZ|TRY_TO_NUMBER)\s*\(/i.test(sql))
    return { badge: 'SNOWFLAKE', dialect: 'Snowflake SQL' }
  if (lower.includes('bigquery') || /\bbq\s+query\b/i.test(hint) || /`[\w-]+\.[\w-]+\.[\w-]+`/.test(sql))
    return { badge: 'BIGQUERY', dialect: 'BigQuery SQL' }
  if (lower.includes('postgres') || /\bpsql\b/i.test(hint) || (!readsLocalFile(sql) && /::(?:int|integer|bigint|numeric|text|varchar|date|timestamp)\b/i.test(sql)))
    return { badge: 'POSTGRES', dialect: 'PostgreSQL SQL' }
  if (lower.includes('databricks'))
    return { badge: 'DATABRICKS', dialect: 'Databricks SQL' }
  if (lower.includes('clickhouse'))
    return { badge: 'CLICKHOUSE', dialect: 'ClickHouse SQL' }
  if (lower.includes('mysql'))
    return { badge: 'MYSQL', dialect: 'MySQL SQL' }
  if (lower.includes('duckdb') || readsLocalFile(sql) || /\bread_(?:csv|parquet|json)(?:_auto)?\s*\(/i.test(sql))
    return { badge: 'DUCKDB', dialect: 'DuckDB SQL' }
  if (/\b(?:FROM|JOIN)\s+[A-Z_][\w$]*\.[A-Z_][\w$]*\.[A-Z_][\w$]*/i.test(sql))
    return { badge: 'WAREHOUSE SQL', dialect: 'Warehouse SQL' }
  return { badge: 'SQL', dialect: 'SQL' }
}

function summarizeNormalizedSqlTitle(sql: string, sources: string[], outputFile?: string, isInspect?: boolean): string {
  const srcText = sources.slice(0, 2).map(shortTraceSourceLabel).join(' × ')
  if (isInspect)
    return srcText ? `Inspected schema for ${srcText}` : 'Inspected database schema'
  if (outputFile)
    return srcText ? `Exported ${srcText} → ${shortTraceSourceLabel(outputFile)}` : `Exported query result → ${shortTraceSourceLabel(outputFile)}`
  if (/^\s*SELECT\s+DISTINCT\b/i.test(sql))
    return srcText ? `Checked distinct values in ${srcText}` : 'Checked distinct column values'
  const info = extractSqlLineage(sql)
  if (info.groupBy.length > 0)
    return srcText ? `Aggregated ${srcText} by ${info.groupBy.slice(0, 3).join(', ')}` : `Aggregated by ${info.groupBy.slice(0, 3).join(', ')}`
  return srcText ? `Queried ${srcText}` : cleanClause(sql, 76)
}

/**
 * Normalizes agent trace items in both browser and server contexts:
 * - Unwraps legacy `{ "code": "..." }` JSON payloads
 * - Extracts embedded SQL queries from `codemode` JS/TS, Python, or Shell wrappers into `item.sql`
 * - Formats `item.code` cleanly so raw escaped JSON never appears in Studio.
 */
export function normalizeAgentTraceItems(items: AgentTraceItem[] | undefined): AgentTraceItem[] {
  if (!items?.length)
    return []

  const existingSqlSigs = new Set(
    items
      .map(i => (i.sql ? normalizeSqlSignature(i.sql) : ''))
      .filter(Boolean),
  )

  const normalized: AgentTraceItem[] = []
  for (const item of items) {
    if (!item.code) {
      normalized.push(item)
      continue
    }
    if (item.sql) {
      const cleanFormatted = formatCodeForDisplay(item.code, item.language === 'json' ? undefined : item.language)
      normalized.push(cleanFormatted === item.code ? item : { ...item, code: cleanFormatted })
      continue
    }

    const workup = extractCodeWorkup(item.code, {
      toolHint: item.tool,
      languageHint: item.language === 'json' ? undefined : item.language,
      fallbackOutputFile: item.outputFile,
    })
    if (!workup) {
      normalized.push(item)
      continue
    }

    const unemittedQueries = workup.sqlQueries.filter((q) => {
      const { sql: cleanSql } = unwrapCopyQueryInLineage(q.sql)
      return !existingSqlSigs.has(normalizeSqlSignature(cleanSql))
    })

    const finalOut = workup.writeFiles.at(-1) ?? item.outputFile
    if (unemittedQueries.length > 0) {
      unemittedQueries.forEach((q, qIdx) => {
        const isLast = qIdx === unemittedQueries.length - 1
        const { sql: cleanSql, outputFile: copyOut } = unwrapCopyQueryInLineage(q.sql)
        existingSqlSigs.add(normalizeSqlSignature(cleanSql))
        const outFile = copyOut ?? (!workup.hasPostSqlTransform && isLast ? (q.outputFile ?? finalOut) : q.outputFile)
        const isInspect = /^(?:\\d\w*|DESCRIBE\b|DESC\b|SHOW\b|PRAGMA\b)/i.test(cleanSql)
        const lineage = extractSqlLineage(cleanSql)
        const filters = summarizeSqlWherePredicates(cleanSql)
        const { badge: baseBadge, dialect } = inferDialectBadgeInLineage(`${q.toolHint} ${item.tool}`, cleanSql)
        const category: AgentTraceCategory = isInspect
          ? 'inspect'
          : outFile
            ? 'export'
            : filters.length > 0 && !lineage.groupBy.length
              ? 'filter'
              : 'query'
        const attachCode = isLast && !workup.hasPostSqlTransform && workup.hasNonSqlDataLogic && workup.language !== 'sql'
        normalized.push({
          id: `${item.id}-sql-${qIdx}`,
          category,
          badge: outFile ? `${baseBadge} → CSV` : isInspect ? `${baseBadge} SCHEMA` : baseBadge,
          tool: q.toolHint || item.tool,
          title: summarizeNormalizedSqlTitle(cleanSql, lineage.sources, outFile, isInspect),
          ...(lineage.sources.length > 0 ? { sources: lineage.sources } : {}),
          ...(filters.length > 0 ? { filters } : {}),
          ...(outFile ? { outputFile: outFile } : {}),
          sql: cleanSql,
          dialect,
          ...(attachCode ? { code: workup.formattedCode, language: workup.language } : {}),
          ...(isLast && item.outcome ? { outcome: item.outcome } : {}),
        })
      })

      if (workup.hasPostSqlTransform) {
        const langTag = workup.language === 'python' ? 'PYTHON' : workup.language === 'typescript' ? 'TS' : 'JS'
        const langName = workup.language === 'python' ? 'Python' : workup.language === 'typescript' ? 'TypeScript' : 'JavaScript'
        normalized.push({
          id: `${item.id}-post`,
          category: finalOut ? 'export' : workup.filters.length > 0 ? 'filter' : 'transform',
          badge: finalOut ? `${langTag} → CSV` : workup.filters.length > 0 ? `${langTag} FILTER` : langTag,
          tool: item.tool,
          title: finalOut
            ? `Filtered & exported in ${langName} → ${shortTraceSourceLabel(finalOut)}`
            : `Post-SQL filtering & shaping in ${langName}`,
          ...(workup.readFiles.length > 0 ? { sources: workup.readFiles } : {}),
          ...(workup.filters.length > 0 ? { filters: workup.filters } : {}),
          ...(finalOut ? { outputFile: finalOut } : {}),
          code: workup.formattedCode,
          language: workup.language,
          ...(item.outcome ? { outcome: item.outcome } : {}),
        })
      }
      continue
    }

    if (workup.wasJsonWrapped) {
      const langTag = workup.language === 'python' ? 'PYTHON' : workup.language === 'bash' ? 'SHELL' : workup.language === 'typescript' ? 'TS' : 'JS'
      const mergedSources = workup.readFiles.length > 0 ? workup.readFiles : item.sources
      const mergedFilters = workup.filters.length > 0 ? workup.filters : item.filters
      normalized.push({
        ...item,
        badge: finalOut ? `${langTag} → CSV` : mergedFilters?.length ? `${langTag} FILTER` : langTag,
        ...(mergedSources?.length ? { sources: mergedSources } : {}),
        ...(mergedFilters?.length ? { filters: mergedFilters } : {}),
        ...(finalOut ? { outputFile: finalOut } : {}),
        code: workup.formattedCode,
        language: workup.language,
      })
      continue
    }

    normalized.push({
      ...item,
      code: workup.formattedCode,
    })
  }
  return normalized
}

/** Selects the primary analytical SQL query from normalized agent trace items when `step.sql` was empty. */
export function recoverProducingSqlFromTrace(
  items: AgentTraceItem[] | undefined,
  targetFile?: string,
  columns?: string[],
): string | undefined {
  if (!items?.length)
    return undefined
  const analyticalRe = /^\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*(?:WITH\b[\s\S]+\bSELECT\b|SELECT\b[\s\S]+\bFROM\b)/i
  const candidates = items.filter(i => Boolean(i.sql && analyticalRe.test(i.sql)))
  if (candidates.length === 0)
    return undefined

  const targetBase = targetFile ? shortTraceSourceLabel(targetFile).toLowerCase() : ''
  const colSet = new Set((columns ?? []).map(c => c.toLowerCase()))
  let best: { sql: string, score: number } | undefined

  candidates.forEach((item, idx) => {
    const sql = item.sql!
    let score = idx * 2
    const outBase = item.outputFile ? shortTraceSourceLabel(item.outputFile).toLowerCase() : ''
    if (targetBase && outBase === targetBase)
      score += 800
    if (/^\s*WITH\b/i.test(sql))
      score += 45
    if (/\bGROUP\s+BY\b/i.test(sql))
      score += 25
    if (/\bJOIN\b/i.test(sql))
      score += 20
    if (/^\s*SELECT\s+(?:DISTINCT\b|COUNT\s*\(\*\)\s+FROM\b)/i.test(sql) && colSet.size > 1)
      score -= 40
    const sqlLower = sql.toLowerCase()
    for (const col of colSet) {
      if (col.length >= 2 && sqlLower.includes(col))
        score += 18
    }
    if (!best || score >= best.score)
      best = { sql, score }
  })

  return best?.sql
}

/** Upgrades a step's `agentTrace` and promotes recovered producing SQL onto file/data steps lacking `sql`. */
export function normalizeStepProvenance<T extends LineageStep>(step: T | undefined): T | undefined {
  if (!step || !step.agentTrace?.length)
    return step
  const normalizedTrace = normalizeAgentTraceItems(step.agentTrace)
  const hasOwnSql = Boolean(step.sql?.trim())
  const recoveredSql = !hasOwnSql
    ? recoverProducingSqlFromTrace(normalizedTrace, step.source?.file ?? step.file, step.columns)
    : undefined

  if (recoveredSql) {
    return {
      ...step,
      agentTrace: normalizedTrace,
      sql: recoveredSql,
      editableSql: recoveredSql,
      formattedSql: undefined,
    }
  }
  return {
    ...step,
    agentTrace: normalizedTrace,
  }
}

function stageFromTraceItem(item: AgentTraceItem, stepId?: string): WorkupStage {
  const summaryParts = [
    ...(item.filters?.length ? [item.filters.slice(0, 2).join(' · ')] : []),
    ...(item.outcome ? [item.outcome] : []),
  ]
  return {
    id: `stage-trace-${item.id}`,
    label: item.title.length > 42 ? `${item.title.slice(0, 41)}…` : item.title,
    badge: item.badge,
    dialect: item.dialect ?? (item.sql ? 'SQL' : undefined),
    summary: summaryParts.join(' · ') || undefined,
    sql: item.sql ?? '',
    ...(item.code ? { code: item.code, language: item.language } : {}),
    stepId,
  }
}

function formatAgentTraceWorkupHeader(trace: AgentTraceItem[] | undefined, targetLabel?: string): string {
  if (!trace?.length)
    return ''
  const lines = [`-- Agent Workup & Filtering Trace${targetLabel ? ` for ${targetLabel}` : ''}:`]
  trace.forEach((item, idx) => {
    lines.push(`--   ${idx + 1}. [${item.badge}] ${item.title}${item.outcome ? ` (${item.outcome})` : ''}`)
    if (item.sources?.length)
      lines.push(`--      Sources: ${item.sources.join(', ')}`)
    if (item.filters?.length)
      lines.push(`--      Filters: ${item.filters.join(' · ')}`)
  })
  return lines.join('\n')
}

function shortTraceSourceLabel(src: string): string {
  const unquoted = src.replace(/^['"]|['"]$/g, '')
  if (unquoted.includes('/') || unquoted.includes('\\'))
    return unquoted.replace(/^.*[/\\]/, '')
  return unquoted
}

export interface TraceOverviewSummary {
  sources: Array<{ label: string, full: string }>
  filters: string[]
}

/** Extracts deduplicated source tables/files and filter predicates across an agent trace list. */
export function summarizeTraceOverview(items: AgentTraceItem[]): TraceOverviewSummary {
  const seenSources = new Set<string>()
  const sources: Array<{ label: string, full: string }> = []
  const seenFilters = new Set<string>()
  const filters: string[] = []

  for (const item of items) {
    for (const raw of item.sources ?? []) {
      const label = shortTraceSourceLabel(raw)
      const key = label.toLowerCase()
      if (label && !seenSources.has(key)) {
        seenSources.add(key)
        sources.push({ label, full: raw })
      }
    }
    for (const pred of item.filters ?? []) {
      const key = pred.toLowerCase()
      if (pred && !seenFilters.has(key)) {
        seenFilters.add(key)
        filters.push(pred)
      }
    }
  }
  return { sources, filters }
}

/**
 * Collects a unified, chronological, scannable list of ALL steps related to data sources and
 * filtering across both external agent trace calls (SQL CLIs, MCP DBs, Python/shell pipelines)
 * and TinyPivot's own session steps (`profile`, `load_file`, `query`, `analyze`, chart filters).
 */
export function collectDataAndFilterTrace(
  step: LineageStep | undefined,
  allSteps: LineageStep[],
  options: {
    viewMode?: DataGridViewMode
    chartConfig?: Partial<ChartConfig>
    pivotConfig?: Partial<PivotConfig>
    filterFields?: string[]
  } = {},
): AgentTraceItem[] {
  const origin = resolveOriginStep(step, allSteps)
  if (!origin && allSteps.length === 0)
    return []

  const items: AgentTraceItem[] = []
  const seenSigs = new Set<string>()
  const push = (item: AgentTraceItem) => {
    const sig = `${item.category}|${normalizeSqlSignature(item.sql || item.code || item.title)}`
    if (seenSigs.has(sig))
      return
    seenSigs.add(sig)
    items.push(item)
  }

  // 1) Earlier session steps in the same question / upstream lineage (including `profile` & intermediate queries)
  const targetIdx = step ? allSteps.findIndex(s => s.id === step.id) : allSteps.length - 1
  const sliceEnd = targetIdx >= 0 ? targetIdx + 1 : allSteps.length
  const windowSteps = allSteps.slice(0, sliceEnd)

  // Find start of current question turn (or include upstream steps referenced across turns)
  let turnStart = 0
  for (let i = windowSteps.length - 1; i >= 0; i--) {
    const s = windowSteps[i]
    if (s.actor === 'user' && s.tool === 'note') {
      turnStart = i + 1
      break
    }
    if (i < windowSteps.length - 1 && s.ask && origin?.ask && s.ask !== origin.ask) {
      turnStart = i + 1
      break
    }
  }

  const originSqlText = origin?.sql?.trim() ?? ''
  const upstreamIds = new Set(
    origin && originSqlText
      ? findUpstreamSteps(origin, allSteps, extractSqlLineage(originSqlText).sources).map(u => u.id)
      : [],
  )

  windowSteps.forEach((s, idx) => {
    if (s.tool === 'reply' || s.tool === 'note')
      return
    const inCurrentTurn = idx >= turnStart
    if (!inCurrentTurn && !upstreamIds.has(s.id) && s.id !== origin?.id)
      return

    for (const traceItem of normalizeAgentTraceItems(s.agentTrace))
      push(traceItem)

    if (s.id === origin?.id || s.id === step?.id)
      return

    if (s.tool === 'profile') {
      if (
        s.datasetName === 'Sample SaaS Sales (2026)'
        || (s.datasetId && origin?.datasetId && s.datasetId !== origin.datasetId && !upstreamIds.has(s.id) && !s.file)
      ) {
        return
      }
      push({
        id: `tp-profile-${s.id}`,
        category: 'inspect',
        badge: 'PROFILE',
        tool: 'profile',
        title: s.why || `Profiled ${s.datasetName ?? s.datasetId ?? 'dataset'}`,
        ...(s.file ? { sources: [s.file] } : s.datasetName ? { sources: [s.datasetName] } : {}),
        ...(typeof s.rows === 'number' ? { outcome: `${s.rows.toLocaleString('en-US')} rows` } : {}),
      })
      return
    }

    if (s.tool === 'configure_chart' || s.tool === 'configure_pivot')
      return

    const sSql = s.sql?.trim()
    const sFile = s.source?.file ?? s.file
    if (sSql) {
      const info = extractSqlLineage(sSql)
      const filters = summarizeSqlWherePredicates(sSql)
      const toolKey = s.sqlTool ?? s.tool
      push({
        id: `tp-step-${s.id}`,
        category: filters.length > 0 && !info.groupBy.length ? 'filter' : 'query',
        badge: TOOL_BADGES[toolKey] ?? 'DUCKDB',
        tool: toolKey,
        title: s.why || s.datasetName || 'Intermediate SQL query',
        ...(info.sources.length > 0 ? { sources: info.sources } : {}),
        ...(filters.length > 0 ? { filters } : {}),
        sql: sSql,
        dialect: dialectLabelForStep(s) ?? 'DuckDB SQL',
        ...(typeof s.rows === 'number' ? { outcome: `${s.rows.toLocaleString('en-US')} rows` } : {}),
      })
    }
    else if (sFile) {
      const preFilters = formatRowFiltersDisplay(s.where)
      push({
        id: `tp-file-${s.id}`,
        category: preFilters.length > 0 ? 'filter' : 'source',
        badge: 'FILE → DUCKDB',
        tool: s.tool,
        title: s.why || `Loaded ${sFile.replace(/^.*[/\\]/, '')}`,
        sources: [sFile],
        ...(preFilters.length > 0 ? { filters: preFilters } : {}),
        sql: buildDuckDbFileReadSql(sFile, s.where),
        dialect: 'DuckDB SQL',
        ...(typeof s.rows === 'number' ? { outcome: `${s.rows.toLocaleString('en-US')} rows` } : {}),
      })
    }
  })

  // 2) Active origin step's harvested external trace + own SQL / file ingestion & filters
  if (origin) {
    for (const traceItem of origin.agentTrace ?? [])
      push(traceItem)

    const ownSql = origin.sql?.trim()
    const ownFile = origin.source?.file ?? origin.file
    if (ownSql) {
      const ownSig = normalizeSqlSignature(ownSql)
      const matchingTrace = items.find(i => i.sql && normalizeSqlSignature(i.sql) === ownSig)
      if (matchingTrace) {
        if (!matchingTrace.outcome && typeof origin.rows === 'number' && !ownFile)
          matchingTrace.outcome = `${origin.rows.toLocaleString('en-US')} rows`
      }
      else {
        const info = extractSqlLineage(ownSql)
        const filters = summarizeSqlWherePredicates(ownSql)
        const toolKey = origin.sqlTool ?? origin.tool
        const dialect = detectDialect(ownSql, toolKey)
        push({
          id: `tp-origin-sql-${origin.id}`,
          category: ownFile ? 'export' : filters.length > 0 && !info.groupBy.length ? 'filter' : 'query',
          badge: TOOL_BADGES[toolKey] ?? (dialect.id === 'duckdb' ? 'DUCKDB' : dialect.id.toUpperCase()),
          tool: toolKey,
          title: origin.why || origin.datasetName || 'Workup SQL query',
          ...(info.sources.length > 0 ? { sources: info.sources } : {}),
          ...(filters.length > 0 ? { filters } : {}),
          ...(ownFile ? { outputFile: ownFile } : {}),
          sql: ownSql,
          dialect: dialect.label ?? 'DuckDB SQL',
          ...(typeof origin.rows === 'number' ? { outcome: `${origin.rows.toLocaleString('en-US')} rows` } : {}),
        })
      }
    }

    if (ownFile) {
      const preFilters = formatRowFiltersDisplay(origin.where)
      const baseName = ownFile.replace(/^.*[/\\]/, '')
      push({
        id: `tp-origin-file-${origin.id}`,
        category: preFilters.length > 0 ? 'filter' : 'source',
        badge: 'FILE → DUCKDB',
        tool: origin.tool,
        title: preFilters.length > 0
          ? `Loaded & filtered ${baseName} in DuckDB`
          : `Loaded local snapshot ${baseName} into DuckDB`,
        sources: [ownFile],
        ...(preFilters.length > 0 ? { filters: preFilters } : {}),
        sql: buildDuckDbFileReadSql(ownFile, origin.where),
        dialect: 'DuckDB SQL',
        ...(typeof origin.rows === 'number' ? { outcome: `${origin.rows.toLocaleString('en-US')} rows` } : {}),
      })
    }

    for (const [tIdx, tr] of (step?.transforms ?? origin.transforms ?? []).entries()) {
      push({
        id: `tp-transform-${origin.id}-${tIdx}`,
        category: 'transform',
        badge: (tr.language ?? 'TRANSFORM').toUpperCase(),
        tool: step?.tool ?? origin.tool,
        title: tr.label,
        ...(tr.summary && tr.summary !== tr.label ? { filters: [tr.summary] } : {}),
        ...(tr.code ? { code: tr.code, language: tr.language } : {}),
      })
    }
  }

  // 3) Active visual rollup & dashboard filter fields
  const viewMode = options.viewMode ?? step?.viewMode ?? origin?.viewMode
  const chartConfig = options.chartConfig ?? step?.chartConfig ?? origin?.chartConfig
  const pivotConfig = options.pivotConfig ?? step?.pivotConfig ?? origin?.pivotConfig
  const filterFields = options.filterFields
  const alias = origin?.datasetId || origin?.datasetName?.replace(/\W+/g, '_') || 'result_rows'
  const rollup = buildVisualRollupSql(alias, { viewMode, chartConfig, pivotConfig })

  if (rollup || (filterFields && filterFields.length > 0)) {
    push({
      id: `tp-visual-${step?.id ?? origin?.id ?? 'active'}`,
      category: filterFields?.length ? 'filter' : 'transform',
      badge: rollup?.badge ?? 'VIEW FILTER',
      tool: step?.tool ?? origin?.tool ?? 'view',
      title: rollup ? `${rollup.label}: ${rollup.summary}` : 'Interactive dashboard filters',
      ...(filterFields?.length ? { filters: [`Interactive filter${filterFields.length === 1 ? '' : 's'}: ${filterFields.join(', ')}`] } : {}),
      ...(rollup ? { sql: rollup.sql, dialect: 'DuckDB SQL' } : {}),
    })
  }

  return items
}

/**
 * Resolves the full raw-data workup CTE for a Studio step:
 * - Inherits originating SQL onto `configure_chart` / `configure_pivot` steps
 * - Composes multi-step chains (e.g. Snowflake/Postgres/BigQuery raw pull -> CSV or DuckDB -> Chart/Pivot,
 *   or Python/shell upstream development -> CSV -> DuckDB -> Chart/Pivot) into one readable end-to-end workup
 * - Flags plain `load_file` / `load_data` steps that have no upstream warehouse SQL attached.
 */
export function composeFullWorkupSql(
  step: LineageStep | undefined,
  allSteps: LineageStep[],
  visual?: WorkupVisualContext,
): FullWorkupSql {
  const origin = resolveOriginStep(step, allSteps)
  const rawStepSql = stepSqlText(origin)
  const hasRealSql = Boolean(origin?.sql?.trim())
  const isLocalFileOnly = Boolean(origin && !hasRealSql && (origin.file || origin.source?.file))
  const isInlineDataOnly = Boolean(origin && !hasRealSql && !isLocalFileOnly && origin.tool === 'load_data')
  const filePath = origin?.source?.file ?? origin?.file
  const localFileName = filePath ? filePath.replace(/^.*[/\\]/, '') : undefined

  const effectiveVisual: WorkupVisualContext | undefined = visual ?? (step
    ? { viewMode: step.viewMode, chartConfig: step.chartConfig, pivotConfig: step.pivotConfig }
    : undefined)

  if (!origin || (!rawStepSql && !filePath)) {
    return {
      fullSql: rawStepSql,
      stepSql: rawStepSql,
      stages: [],
      isComposed: false,
      isLocalFileOnly,
      isInlineDataOnly,
      localFileName,
      dialectId: 'duckdb',
    }
  }

  // Local file or inline snapshot with no upstream SQL: synthesize upstream trace provenance + DuckDB source + visual rollup.
  if (!hasRealSql && (isLocalFileOnly || isInlineDataOnly)) {
    const aliasName = origin.datasetId || origin.datasetName?.replace(/\W+/g, '_') || 'source_data'
    const sourceSql = filePath
      ? buildDuckDbFileReadSql(filePath, origin.where)
      : (rawStepSql || `SELECT *\nFROM ${safeCteIdentifier(aliasName)}`)
    const sourceLabel = localFileName ?? origin.datasetName ?? aliasName
    const traceHeader = formatAgentTraceWorkupHeader(origin.agentTrace, localFileName ?? origin.datasetName)
    const traceStages = (origin.agentTrace ?? []).map(item => stageFromTraceItem(item, origin.id))
    const stepNum = traceStages.length + 1
    const filterTag = origin.where?.length ? ` · pre-filter: ${formatRowFiltersDisplay(origin.where).join(' AND ')}` : ''
    const sourceComment = filePath
      ? `-- ${stepNum}. Source · DuckDB ingestion from ${filePath}${filterTag}`
      : `-- ${stepNum}. Source · In-memory rows loaded into DuckDB (${origin.datasetName ?? aliasName})`
    const rollup = buildVisualRollupSql(aliasName, effectiveVisual)
    const stages: WorkupStage[] = [
      ...traceStages,
      {
        id: `stage-src-${origin.id}`,
        label: sourceLabel,
        badge: filePath ? 'FILE → DUCKDB' : 'DUCKDB VIEW',
        dialect: 'DuckDB SQL',
        summary: [
          ...(origin.where?.length ? formatRowFiltersDisplay(origin.where) : []),
          ...(typeof origin.rows === 'number' ? [`${origin.rows.toLocaleString('en-US')} rows`] : []),
        ].join(' · ') || undefined,
        sql: sourceSql,
        stepId: origin.id,
      },
    ]

    const headerPrefix = traceHeader ? `${traceHeader}\n\n` : ''
    if (rollup) {
      stages.push({
        id: `stage-visual-${step?.id ?? origin.id}`,
        label: rollup.label,
        badge: rollup.badge,
        dialect: 'DuckDB SQL',
        summary: rollup.summary,
        sql: rollup.sql,
      })
      const fullSql = `${headerPrefix}${sourceComment}\nWITH ${safeCteIdentifier(aliasName)} AS (\n${sourceSql.split('\n').map(l => `  ${l}`).join('\n')}\n)\n-- ${stepNum + 1}. ${rollup.label} · ${rollup.summary}\n${rollup.sql}`
      return {
        fullSql,
        stepSql: sourceSql,
        stages,
        isComposed: true,
        isLocalFileOnly,
        isInlineDataOnly,
        localFileName,
        dialectLabel: 'DuckDB SQL',
        dialectId: 'duckdb',
      }
    }

    const hasUpstreamOrFilter = traceStages.length > 0 || Boolean(origin.where?.length)
    return {
      fullSql: `${headerPrefix}${sourceComment}\n${sourceSql}`,
      stepSql: sourceSql,
      stages,
      isComposed: hasUpstreamOrFilter,
      isLocalFileOnly,
      isInlineDataOnly,
      localFileName,
      dialectLabel: 'DuckDB SQL',
      dialectId: 'duckdb',
    }
  }

  const cteBlocks: ComposedCteBlock[] = []
  const seenCteNames = new Set<string>()
  const foundTools: string[] = []
  collectUpstreamCtes(origin, allSteps, cteBlocks, seenCteNames, new Set<string>(), foundTools, 0)

  const originTool = origin.sqlTool ?? origin.tool
  const warehouseTool = [originTool, ...foundTools].find(t => t && DIALECT_ID_BY_TOOL[t])
  const { ctes: ownCtes, mainSql: ownMain } = splitCtesAndMain(stripSqlComments(rawStepSql))
  const ownSqlSig = normalizeSqlSignature(origin.sql ?? rawStepSql)
  const traceList = origin.agentTrace ?? []
  const matchingIdx = traceList.findIndex(t => Boolean(t.sql && normalizeSqlSignature(t.sql) === ownSqlSig))
  const matchingTraceItem = matchingIdx >= 0 ? traceList[matchingIdx] : undefined
  const beforeTraceItems = matchingIdx >= 0
    ? traceList.slice(0, matchingIdx).filter(t => !t.sql || normalizeSqlSignature(t.sql) !== ownSqlSig)
    : traceList.filter(t => !t.sql || normalizeSqlSignature(t.sql) !== ownSqlSig)
  const afterTraceItems = matchingIdx >= 0
    ? traceList.slice(matchingIdx + 1).filter(t => !t.sql || normalizeSqlSignature(t.sql) !== ownSqlSig)
    : []
  const priorTraceItems = [...beforeTraceItems, ...afterTraceItems]
  const beforeTraceStages = beforeTraceItems.map(item => stageFromTraceItem(item, origin.id))
  const afterTraceStages = afterTraceItems.map(item => stageFromTraceItem(item, origin.id))

  const detectedDialect = detectDialect(rawStepSql, warehouseTool ?? originTool, matchingTraceItem?.dialect)
  const originDialect = dialectLabelForStep(origin) ?? detectedDialect.label ?? 'DuckDB SQL'
  const localStepSql = filePath ? buildDuckDbFileReadSql(filePath, origin.where) : rawStepSql

  const resultAlias = origin.datasetId || origin.datasetName?.replace(/\W+/g, '_') || 'query_result'
  const originVisualRollup = buildVisualRollupSql(resultAlias, effectiveVisual)

  if (cteBlocks.length === 0) {
    const fileHandoffStage: WorkupStage[] = filePath
      ? [{
          id: `stage-file-${origin.id}`,
          label: localFileName ?? 'CSV Snapshot',
          badge: 'FILE → DUCKDB',
          dialect: 'DuckDB SQL',
          summary: [
            ...(origin.where?.length ? formatRowFiltersDisplay(origin.where) : []),
            ...(typeof origin.rows === 'number' ? [`${origin.rows.toLocaleString('en-US')} rows`] : []),
          ].join(' · ') || undefined,
          sql: localStepSql,
          stepId: origin.id,
        }]
      : []

    const mainBadge = originTool && TOOL_BADGES[originTool]
      ? TOOL_BADGES[originTool]
      : matchingTraceItem?.badge ?? (detectedDialect.id !== 'duckdb' ? detectedDialect.id.toUpperCase() : 'DUCKDB')

    const stages: WorkupStage[] = [
      ...beforeTraceStages,
      ...ownCtes.map(cte => ({
        id: `stage-cte-${origin.id}-${cte.name}`,
        label: cte.name,
        badge: 'CTE',
        dialect: detectedDialect.label ?? originDialect,
        sql: stripTrailingSemicolon(cte.sql),
        stepId: origin.id,
      })),
      {
        id: `stage-final-${origin.id}`,
        label: origin.datasetName ?? origin.datasetId ?? 'Output Query',
        badge: mainBadge,
        dialect: detectedDialect.label ?? originDialect,
        summary: typeof origin.rows === 'number' ? `${origin.rows.toLocaleString('en-US')} rows` : undefined,
        sql: stripTrailingSemicolon(ownMain || rawStepSql),
        stepId: origin.id,
      },
      ...afterTraceStages,
      ...fileHandoffStage,
      ...(originVisualRollup
        ? [{
            id: `stage-visual-${step?.id ?? origin.id}`,
            label: originVisualRollup.label,
            badge: originVisualRollup.badge,
            dialect: 'DuckDB SQL',
            summary: originVisualRollup.summary,
            sql: originVisualRollup.sql,
          }]
        : []),
    ]

    // When a local CSV export came from an unaggregated raw query (or has `load_file` `where` pre-filters)
    // and `visual` context was supplied, compose the full upstream-export -> filter/chart-rollup CTE!
    const needsPostExportCte = Boolean(
      filePath
      && (Boolean(origin.where?.length) || (Boolean(visual) && Boolean(originVisualRollup) && !/\bGROUP\s+BY\b/i.test(ownMain || rawStepSql))),
    )
    let composedFull = rawStepSql
    if (needsPostExportCte) {
      const exportBody = stripTrailingSemicolon(ownMain || rawStepSql)
      const exportAlias = origin.where?.length && originVisualRollup ? `${resultAlias}_raw` : resultAlias
      const blocks: Array<{ name: string, sql: string, comment?: string }> = [
        ...ownCtes.map(c => ({ name: c.name, sql: stripTrailingSemicolon(c.sql) })),
        {
          name: exportAlias,
          sql: exportBody,
          comment: `-- Upstream ${detectedDialect.label ?? 'SQL'} export -> ${localFileName}`,
        },
      ]
      if (origin.where?.length && originVisualRollup) {
        blocks.push({
          name: resultAlias,
          sql: `SELECT *\nFROM ${safeCteIdentifier(exportAlias)}\nWHERE ${formatRowFiltersSql(origin.where)}`,
          comment: `-- Local file pre-filter on ${localFileName}`,
        })
      }
      const withSql = blocks
        .map((b, i) => `${b.comment ? `${b.comment}\n` : ''}${i === 0 ? 'WITH ' : ''}${safeCteIdentifier(b.name)} AS (\n${b.sql.split('\n').map(l => `  ${l}`).join('\n')}\n)`)
        .join(',\n')
      const finalTail = originVisualRollup
        ? `-- ${originVisualRollup.label} · ${originVisualRollup.summary}\n${originVisualRollup.sql}`
        : `-- Local file pre-filter on ${localFileName}\nSELECT *\nFROM ${safeCteIdentifier(exportAlias)}\nWHERE ${formatRowFiltersSql(origin.where)}`
      composedFull = `${withSql}\n${finalTail}`
    }

    const traceHeader = filePath && priorTraceItems.length > 0
      ? `${formatAgentTraceWorkupHeader(priorTraceItems, localFileName)}\n\n`
      : ''

    return {
      fullSql: `${traceHeader}${composedFull}`,
      stepSql: localStepSql,
      stages,
      isComposed: Boolean(filePath || needsPostExportCte || priorTraceItems.length > 0),
      isLocalFileOnly,
      isInlineDataOnly,
      localFileName,
      dialectLabel: detectedDialect.label,
      dialectId: detectedDialect.id,
    }
  }

  for (const cte of ownCtes) {
    const key = cte.name.toLowerCase()
    if (!seenCteNames.has(key)) {
      seenCteNames.add(key)
      const cteSql = stripTrailingSemicolon(cte.sql)
      cteBlocks.push({
        name: cte.name,
        sql: cteSql,
        stage: {
          id: `stage-cte-${origin.id}-${cte.name}`,
          label: cte.name,
          badge: 'CTE',
          dialect: originDialect,
          sql: cteSql,
          stepId: origin.id,
        },
      })
    }
  }
  const finalSelect = stripTrailingSemicolon(ownMain || rawStepSql)
  const withList = cteBlocks
    .map((b, idx) => {
      const header = b.comment ? `${b.comment}\n` : ''
      const prefix = idx === 0 ? 'WITH ' : ''
      return `${header}${prefix}${safeCteIdentifier(b.name)} AS (\n${b.sql.split('\n').map(l => `  ${l}`).join('\n')}\n)`
    })
    .join(',\n')
  const finalComment = `-- Final view · ${origin.datasetName ?? origin.datasetId ?? 'Output'}`
  const fullSql = `${withList}\n${finalComment}\n${finalSelect}`
  const dialect = detectDialect(fullSql, warehouseTool ?? originTool, matchingTraceItem?.dialect)

  const stages: WorkupStage[] = [
    ...beforeTraceStages,
    ...cteBlocks.map(b => b.stage).filter((s): s is WorkupStage => Boolean(s)),
    {
      id: `stage-final-${origin.id}`,
      label: origin.datasetName ?? origin.datasetId ?? 'Final View',
      badge: originTool && TOOL_BADGES[originTool] ? TOOL_BADGES[originTool] : 'DUCKDB',
      dialect: originDialect,
      summary: typeof origin.rows === 'number' ? `${origin.rows.toLocaleString('en-US')} rows` : undefined,
      sql: finalSelect,
      stepId: origin.id,
    },
    ...afterTraceStages,
    ...(originVisualRollup
      ? [{
          id: `stage-visual-${step?.id ?? origin.id}`,
          label: originVisualRollup.label,
          badge: originVisualRollup.badge,
          dialect: 'DuckDB SQL',
          summary: originVisualRollup.summary,
          sql: originVisualRollup.sql,
        }]
      : []),
  ]

  return {
    fullSql,
    stepSql: localStepSql,
    stages,
    isComposed: true,
    isLocalFileOnly: false,
    isInlineDataOnly: false,
    localFileName,
    dialectLabel: dialect.label,
    dialectId: dialect.id,
  }
}
