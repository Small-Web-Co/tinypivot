import type { ChartConfig, DataGridViewMode, PivotConfig } from '@smallwebco/tinypivot-core'
import type { TraceStep } from './studio-protocol.js'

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
  /** Full qualified name or source path for tooltips. */
  fullName?: string
  columns: LineageGraphColumn[]
  meta: string[]
  /** Optional SQL snippet for CTE or query nodes. */
  sql?: string
  /** Optional earlier session step id so clicking the node jumps straight to its rows. */
  stepId?: string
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

function findUpstreamSteps(step: TraceStep, allSteps: TraceStep[], sources: string[]): TraceStep[] {
  if (sources.length === 0)
    return []
  const stepIdx = allSteps.findIndex(s => s.id === step.id)
  const earlier = stepIdx >= 0 ? allSteps.slice(0, stepIdx) : allSteps
  const matched: TraceStep[] = []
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

function buildLineageGraph(params: {
  step?: TraceStep
  sql: string
  sqlInfo: SqlLineageInfo
  upstreamSteps: TraceStep[]
  datasetName: string
  rowCount: number
  colCount: number
  viewMode: DataGridViewMode
  chartConfig?: Partial<ChartConfig>
  pivotConfig?: Partial<PivotConfig>
  filterFields?: string[]
}): LineageGraph {
  const { step, sql, sqlInfo, upstreamSteps, datasetName, rowCount, colCount, viewMode, chartConfig, pivotConfig, filterFields } = params
  const nodes: LineageGraphNode[] = []
  const edges: LineageGraphEdge[] = []

  const cleaned = sql.trim() ? stripSqlComments(sql) : ''
  const { ctes, mainSql } = cleaned ? splitCtesAndMain(cleaned) : { ctes: [], mainSql: '' }
  const mainRefs = mainSql ? parseQueryBlockRefs(mainSql) : parseQueryBlockRefs('')

  const nodeIdByRef = new Map<string, string>()

  // Layer 0: Source tables / files / upstream session steps
  if (sqlInfo.sources.length > 0) {
    for (const src of sqlInfo.sources) {
      const id = `src:${src.toLowerCase()}`
      const upstream = upstreamSteps.find(s =>
        s.datasetId?.toLowerCase() === src.toLowerCase()
        || (s.file && normalizeTableRef(s.file) === normalizeTableRef(src)),
      )
      const { title, subtitle } = shortTableName(src)
      const cols = collectSourceColumns(src, ctes, mainRefs)
      const fallbackCols = cols.length > 0 ? cols : (upstream?.columns ?? []).slice(0, 10).map(name => ({ name }))
      const isFile = /\.(?:csv|tsv|json|jsonl|parquet|xlsx|xls)$/i.test(src) || src.includes('/')
      nodes.push({
        id,
        kind: 'source',
        layer: 0,
        badge: upstream ? 'UPSTREAM' : isFile ? 'FILE' : 'TABLE',
        title: upstream?.datasetName ?? title,
        subtitle,
        fullName: src,
        columns: fallbackCols,
        meta: [
          ...(upstream?.rows !== undefined ? [`${upstream.rows.toLocaleString('en-US')} rows`] : []),
          ...(upstream?.fingerprint ? [`#${upstream.fingerprint.hash.slice(0, 8)}`] : []),
        ],
        stepId: upstream?.id,
      })
      nodeIdByRef.set(src.toLowerCase(), id)
    }
  }
  else {
    const filePath = step?.source?.file ?? step?.file
    const id = 'src:primary'
    const { title, subtitle } = filePath ? shortTableName(filePath) : { title: step?.tool === 'load_data' ? 'Inline agent data' : datasetName, subtitle: undefined }
    const whereCols = (step?.where ?? []).map(w => ({ name: w.field, role: 'FILTER' }))
    const fallbackCols = whereCols.length > 0 ? whereCols : (step?.columns ?? []).slice(0, 10).map(name => ({ name }))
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
        ...(step?.where?.length ? [`${step.where.length} pre-filter${step.where.length === 1 ? '' : 's'}`] : []),
      ],
    })
    nodeIdByRef.set('primary', id)
  }

  // Layers 1..N: CTE stages (topological depth based on dependencies)
  const layerByNode = new Map<string, number>()
  for (const n of nodes)
    layerByNode.set(n.id, 0)

  let maxCteLayer = 0
  for (const cte of ctes) {
    const cteId = `cte:${cte.name.toLowerCase()}`
    let depth = 1
    const upstreamIds: Array<{ id: string, joined: boolean }> = []
    for (const src of cte.sources) {
      const targetId = nodeIdByRef.get(src.toLowerCase())
      if (!targetId)
        continue
      const parentLayer = layerByNode.get(targetId) ?? 0
      depth = Math.max(depth, parentLayer + 1)
      upstreamIds.push({ id: targetId, joined: cte.joins.some(j => j.toLowerCase() === src.toLowerCase()) })
    }
    maxCteLayer = Math.max(maxCteLayer, depth)
    layerByNode.set(cteId, depth)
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
      layer: depth,
      badge: 'CTE',
      title: cte.name,
      columns: cteCols,
      meta: cteMeta,
      sql: cte.sql,
    })

    for (const up of upstreamIds) {
      edges.push({ from: up.id, to: cteId, ...(up.joined ? { label: 'JOIN' } : {}) })
    }
  }

  // Output Data Frame node
  const dfLayer = maxCteLayer + 1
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
    layer: dfLayer,
    badge: sql.trim() ? 'QUERY RESULT' : 'DATA FRAME',
    title: datasetName,
    columns: dfCols,
    meta: dfMeta,
    sql: mainSql || undefined,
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
  nodes.push({
    id: visId,
    kind: 'visual',
    layer: dfLayer + 1,
    badge: visual.badge,
    title: visual.title,
    columns: visual.columns,
    meta: visual.meta,
  })
  edges.push({ from: dfId, to: visId })

  return { nodes, edges }
}

/** Builds a complete, easy-to-read proof-of-work lineage chain and visual DAG for one Studio step. */
export function buildStepLineage(
  step: TraceStep | undefined,
  allSteps: TraceStep[],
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
  const sql = step?.sql ?? ''
  const sqlInfo = extractSqlLineage(sql)
  const upstreamSteps = step ? findUpstreamSteps(step, allSteps, sqlInfo.sources) : []
  const nodes: LineageNode[] = []

  const rowCount = options.rowCount ?? step?.rows ?? 0
  const colCount = options.columnCount ?? step?.columns?.length ?? 0
  const datasetName = options.datasetName ?? step?.datasetName ?? 'Dataset'
  const viewMode = options.viewMode ?? step?.viewMode ?? 'chart'
  const chartConfig = options.chartConfig ?? step?.chartConfig
  const pivotConfig = options.pivotConfig ?? step?.pivotConfig

  // 1) Source / Underlying Rows node
  if (step?.file || step?.source) {
    const fileName = (step.source?.file ?? step.file ?? '').replace(/^.*[/\\]/, '')
    const details: string[] = []
    if (step.source)
      details.push(`${formatBytes(step.source.bytes)} · modified ${new Date(step.source.modifiedAt).toLocaleString()}`)
    if (step.where?.length)
      details.push(`Pre-filtered: ${step.where.map(w => `${w.field} IN (${w.equals.join(', ')})`).join(' AND ')}`)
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
    step,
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
