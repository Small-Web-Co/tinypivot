import type { AgentTraceCategory, AgentTraceItem } from './studio-protocol.js'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { extractCodeWorkup, formatCodeForDisplay } from './code-trace.js'
import { extractSqlLineage, readsLocalFile } from './lineage.js'

/**
 * Harvests upstream data-source, SQL query, file-export, and filtering steps from the active
 * AI agent's conversation trace (Claude Code, OpenCode, pi, Codex, Cursor, Antigravity) and
 * sibling scratchpad scripts so TinyPivot Studio shows the full end-to-end workup behind local
 * CSV/Parquet/JSON files and inline datasets — even when the agent omitted `sql` or `transform`.
 */

export interface RawAgentToolCall {
  id?: string
  name?: string
  tool?: string
  input?: Record<string, unknown> | string
  output?: string
  isError?: boolean
  turnIndex?: number
}

export interface ExtractAgentTraceOptions {
  targetFile?: string
  datasetColumns?: string[]
  readFile?: (filePath: string) => string | undefined
  cwd?: string
}

export interface HarvestedAgentWorkup {
  items: AgentTraceItem[]
  producingSql?: {
    sql: string
    dialect?: string
    tool: string
    sources: string[]
  }
}

const DATA_EXT_RE = /\.(?:csv|tsv|parquet|pq|jsonl|json|ndjson|xlsx|xls)(?:['"\s)|;]|$)/i
const DATA_FILE_TOKEN_RE = /['"]([^'"\n]+\.(?:csv|tsv|parquet|pq|jsonl|json|ndjson|xlsx|xls))['"]|((?:\/|\.\.?\/|~\/)[\w./-]+\.(?:csv|tsv|parquet|pq|jsonl|json|ndjson|xlsx|xls))\b|\b([\w.-]+\.(?:csv|tsv|parquet|pq|jsonl|json|ndjson|xlsx|xls))\b/gi
const SQL_LOOKS_VALID_RE = /^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:WITH\b[\s\S]+\bSELECT\b|SELECT\b[\s\S]+|DESCRIBE\b|DESC\b|SHOW\b|EXPLAIN\b|PRAGMA\b|COPY\b|\\d\w*\b)/i
const ANALYTICAL_SQL_RE = /^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:WITH\b[\s\S]+\bSELECT\b|SELECT\b)/i

const HARNESS_NOISE_TOOLS = new Set([
  'toolsearch',
  'todowrite',
  'todoread',
  'askuserquestion',
  'ask_question',
  'enterplanmode',
  'exitplanmode',
  'taskcreate',
  'taskupdate',
  'tasklist',
  'taskget',
  'send_message',
  'manage_task',
  'manage_subagents',
  'schedule',
])

const TINYPIVOT_OWN_TOOLS = new Set([
  'open_tinypivot',
  'load_file',
  'load_data',
  'configure_pivot',
  'configure_chart',
  'query',
  'query_snowflake',
  'query_bigquery',
  'query_databricks',
  'query_clickhouse',
  'query_mysql',
  'query_postgres',
  'connect_warehouse',
  'profile',
  'analyze',
  'history',
  'list_datasets',
  'clear_datasets',
  'set_visual_theme',
  'studio_reply',
  'fetch_dataset_rows',
  'set_session_model',
  'record_local_action',
  'get_datasets_state',
])

const AUTH_OR_ENV_NOISE_RE = /\b(?:1password|connections\.toml|mcp-auth\.json|auth\.json|find-generic-password|keychain|with-secrets\s+--check|pg_isready|whoami)\b|(?:^|[;&|]\s*)(?:which|env|printenv)\b/i
const DEV_NOISE_CMD_RE = /^\s*(?:git\s+(?:status|diff|log|branch|checkout|add|commit|push)|(?:pnpm|npm|yarn|bun)\s+(?:install|test|run|lint|build|type-check)|eslint\b|vitest\b|tsc\b)/i
const ERROR_OUTPUT_RE = /^\s*(?:ERROR:|FATAL:|Traceback \(most recent call last\):|psql:\s*error:|zsh:\s*command not found|bash:\s*[^:\n]+:\s*command not found)/i

const MAX_TAIL_BYTES = 4 * 1024 * 1024
const MAX_SCRIPT_BYTES = 192 * 1024
const RECENT_TRANSCRIPT_WINDOW_MS = 60 * 60 * 1000

/** Redacts passwords, tokens, and connection-string secrets before storing or displaying trace snippets. */
export function redactTraceSecrets(text: string): string {
  return text
    .replace(/((?:postgres|postgresql|mysql|clickhouse|snowflake|https?):\/\/[^:/\s]+:)([^@\s]+)(@)/gi, '$1<redacted>$3')
    .replace(/\b((?:PGPASSWORD|MYSQL_PWD|SNOWFLAKE_PASSWORD|DATABRICKS_TOKEN|API_KEY|SECRET|PASSWORD|TOKEN|BEARER)\s*=\s*)(?:'[^']*'|"[^"]*"|\S+)/gi, '$1<redacted>')
    .replace(/(--(?:password|token|api-key|secret)(?:=|\s+))(?:'[^']*'|"[^"]*"|\S+)/gi, '$1<redacted>')
    .replace(/\b(Bearer\s+)[\w.-]{12,}/gi, '$1<redacted>')
    .replace(/\bTP-MCP[PT]-[\w-]+/g, 'TP-MCP-<redacted>')
}

function shortBase(filePath: string): string {
  return filePath.replace(/^.*[/\\]/, '')
}

function cleanOneLine(text: string, maxLen = 110): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > maxLen ? `${flat.slice(0, maxLen - 1)}…` : flat
}

function normalizeToolName(raw: string): string {
  return raw.trim().replace(/^mcp__(?:plugin_[\w-]+_)?/, '')
}

function isTinyPivotOwnTool(name: string): boolean {
  const lower = name.trim().toLowerCase()
  if (lower.includes('tinypivot'))
    return true
  return TINYPIVOT_OWN_TOOLS.has(lower)
}

function isFailedToolOutput(call: RawAgentToolCall): boolean {
  if (call.isError)
    return true
  const out = call.output?.trim()
  if (!out)
    return false
  if (ERROR_OUTPUT_RE.test(out))
    return true
  if (/^Exit code [1-9]\d*/m.test(out) && !/\b\d+\s+rows?\b/i.test(out))
    return true
  return false
}

function parseInputObject(input: RawAgentToolCall['input']): Record<string, unknown> {
  if (!input)
    return {}
  if (typeof input === 'object' && !Array.isArray(input))
    return input
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        return parsed as Record<string, unknown>
    }
    catch {}
  }
  return {}
}

/** Splits a SQL WHERE/HAVING clause on top-level `AND` without breaking `BETWEEN x AND y` or parentheses. */
export function splitWherePredicates(clause: string): string[] {
  const predicates: string[] = []
  let depth = 0
  let inSingle = false
  let inDouble = false
  let awaitingBetweenAnd = false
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

    const prevBoundary = i === 0 || /[\s()]/.test(clause[i - 1])
    if (!prevBoundary)
      continue

    if (/^BETWEEN(?=[\s(])/i.test(clause.slice(i, i + 8))) {
      awaitingBetweenAnd = true
      i += 6
      continue
    }
    if (/^AND(?=[\s(])/i.test(clause.slice(i, i + 4))) {
      if (awaitingBetweenAnd) {
        awaitingBetweenAnd = false
        i += 2
        continue
      }
      const part = condenseInList(clause.slice(start, i))
      if (part)
        predicates.push(part)
      start = i + 3
      i += 2
    }
  }

  const tail = condenseInList(clause.slice(start))
  if (tail)
    predicates.push(tail)
  return predicates
}

function condenseInList(raw: string): string {
  const flat = raw.replace(/\s+/g, ' ').trim()
  if (!flat)
    return ''
  const condensed = flat.replace(/\b(NOT\s+)?IN\s*\(([^()]{48,})\)/gi, (full, notKw: string | undefined, inner: string) => {
    const count = inner.split(',').filter(s => s.trim().length > 0).length
    return count > 3 ? `${notKw ?? ''}IN (${count} values)` : full
  })
  return cleanOneLine(condensed, 100)
}

/** Extracts distinct, scannable WHERE / HAVING / QUALIFY filter predicates across all CTEs and outer SELECTs. */
export function extractSqlFilterPredicates(sql: string): string[] {
  const cleaned = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
  const results: string[] = []
  const clauseRe = /\b(?:WHERE|HAVING|QUALIFY)\b([\s\S]*?)(?=\b(?:GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT|QUALIFY|UNION|WINDOW)\b|\)\s*(?:,\s*["`\w]+\s+AS\s*\(|SELECT\b)|;|$)/gi

  for (const match of cleaned.matchAll(clauseRe)) {
    const rawClause = match[1]?.trim()
    if (!rawClause)
      continue
    for (const pred of splitWherePredicates(rawClause)) {
      if (pred && !results.some(existing => existing.toLowerCase() === pred.toLowerCase()))
        results.push(pred)
    }
  }
  return results.slice(0, 8)
}

/** Unwraps `COPY (<SELECT>) TO 'file.csv'` or `\copy (<SELECT>) TO 'file.csv'` into clean SQL + output file. */
export function unwrapCopySql(rawSql: string): { sql: string, outputFile?: string } {
  const trimmed = rawSql.trim()
  const copyParenRe = /^\\?copy\s*\(([\s\S]+)\)\s+TO\s+['"]([^'"]+)['"][\s\S]*$/i
  const m = copyParenRe.exec(trimmed)
  if (m)
    return { sql: m[1].trim(), outputFile: m[2].trim() }

  // Multi-statement DuckDB pattern: `CREATE [TEMP] TABLE|VIEW x AS <SELECT>; COPY x TO 'file.csv'`
  const createAndCopyRe = /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?(?:TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?\w+["`]?\s+AS\s+([\s\S]+?);\s*\\?COPY\s+["`]?\w+["`]?\s+TO\s+['"]([^'"]+)['"][\s\S]*$/i
  const cm = createAndCopyRe.exec(trimmed)
  if (cm)
    return { sql: cm[1].trim(), outputFile: cm[2].trim() }

  return { sql: trimmed.replace(/;+\s*$/, '') }
}

function inferDialectFromContext(hint: string, sql: string): { badge: string, dialect: string } {
  const lower = hint.toLowerCase()
  if (lower.includes('snowflake') || lower.includes('snowsql') || /\bsnow\s+sql\b/.test(lower) || /\b(?:IFF|TO_TIMESTAMP_NTZ|NVL|DATEADD)\s*\(/i.test(sql))
    return { badge: 'SNOWFLAKE', dialect: 'Snowflake SQL' }
  if (lower.includes('bigquery') || /\bbq\s+query\b/.test(lower) || /`[\w-]+\.[\w-]+\.[\w-]+`/.test(sql))
    return { badge: 'BIGQUERY', dialect: 'BigQuery SQL' }
  if (lower.includes('postgres') || lower.includes('psql') || lower.includes('supabase') || (!readsLocalFile(sql) && /::(?:int|numeric|text|date|timestamp)\b/i.test(sql)))
    return { badge: 'POSTGRES', dialect: 'PostgreSQL SQL' }
  if (lower.includes('databricks') || lower.includes('spark'))
    return { badge: 'DATABRICKS', dialect: 'Databricks SQL' }
  if (lower.includes('clickhouse'))
    return { badge: 'CLICKHOUSE', dialect: 'ClickHouse SQL' }
  if (lower.includes('mysql'))
    return { badge: 'MYSQL', dialect: 'MySQL SQL' }
  if (lower.includes('sqlite'))
    return { badge: 'SQLITE', dialect: 'DuckDB SQL' }
  if (lower.includes('duckdb') || readsLocalFile(sql) || /\bread_(?:csv|parquet|json)(?:_auto)?\s*\(/i.test(sql))
    return { badge: 'DUCKDB', dialect: 'DuckDB SQL' }
  if (lower.includes('warehouse') || lower.includes('catalog') || /\b(?:FROM|JOIN)\s+[A-Z_][\w$]*\.[A-Z_][\w$]*\.[A-Z_][\w$]*/i.test(sql))
    return { badge: 'WAREHOUSE SQL', dialect: 'Snowflake SQL' }
  return { badge: 'SQL QUERY', dialect: 'SQL' }
}

function extractOutcomeSummary(output?: string): string | undefined {
  if (!output?.trim())
    return undefined
  const rowCountMatch = /\b(\d[\d,]*)\s+rows?\b/i.exec(output)
  if (rowCountMatch)
    return `${Number(rowCountMatch[1].replace(/,/g, '')).toLocaleString('en-US')} rows`
  const copyRowsMatch = /\bCOPY\s+(\d[\d,]*)\b/i.exec(output)
  if (copyRowsMatch)
    return `${Number(copyRowsMatch[1].replace(/,/g, '')).toLocaleString('en-US')} rows`
  const parenRowsMatch = /\((\d+)\s+rows?\)/i.exec(output)
  if (parenRowsMatch)
    return `${Number(parenRowsMatch[1]).toLocaleString('en-US')} rows`
  const dateRangeMatch = /\b(20\d{2}-\d{2}-\d{2})\b[^\n|]{1,12}\b(20\d{2}-\d{2}-\d{2})\b/.exec(output)
  if (dateRangeMatch && dateRangeMatch[1] !== dateRangeMatch[2])
    return `${dateRangeMatch[1]} → ${dateRangeMatch[2]}`
  return undefined
}

function summarizeSqlTitle(sql: string, sources: string[], outputFile?: string, isInspect = false): string {
  const shortSources = sources.slice(0, 2).map(s => shortBase(s).split('.').slice(-2).join('.'))
  const srcText = shortSources.length > 0
    ? `${shortSources.join(' × ')}${sources.length > 2 ? ` +${sources.length - 2}` : ''}`
    : ''
  if (isInspect)
    return srcText ? `Inspected schema / values of ${srcText}` : `Inspected database schema (${cleanOneLine(sql, 56)})`
  if (outputFile)
    return srcText ? `Exported ${srcText} → ${shortBase(outputFile)}` : `Exported query result → ${shortBase(outputFile)}`
  if (/^\s*SELECT\s+DISTINCT\b/i.test(sql))
    return srcText ? `Checked distinct values in ${srcText}` : 'Checked distinct column values'
  if (/^\s*SELECT\s+COUNT\s*\(/i.test(sql) && !/\bGROUP\s+BY\b/i.test(sql))
    return srcText ? `Checked row count & bounds in ${srcText}` : 'Checked row count & bounds'
  const lineage = extractSqlLineage(sql)
  if (lineage.groupBy.length > 0)
    return srcText ? `Aggregated ${srcText} by ${lineage.groupBy.slice(0, 3).join(', ')}` : `Aggregated by ${lineage.groupBy.slice(0, 3).join(', ')}`
  return srcText ? `Queried ${srcText}` : cleanOneLine(sql, 76)
}

function extractDataFilesFromText(text: string): string[] {
  const found: string[] = []
  for (const m of text.matchAll(DATA_FILE_TOKEN_RE)) {
    const candidate = (m[1] ?? m[2] ?? m[3] ?? '').trim()
    if (!candidate || candidate.includes('*') || candidate.startsWith('http'))
      continue
    if (!found.some(f => f.toLowerCase() === candidate.toLowerCase()))
      found.push(candidate)
  }
  return found
}

function extractRedirectedOutputFile(cmd: string): string | undefined {
  const redir = /(?:>|(?:-o|--output(?:-file)?)\s*=?\s*|output_file\s*=\s*|\.output\s+)(?:'([^']+\.(?:csv|tsv|parquet|jsonl|json))'|"([^"]+\.(?:csv|tsv|parquet|jsonl|json))"|([\w./~-]+\.(?:csv|tsv|parquet|jsonl|json))\b)/i.exec(cmd)
  return (redir?.[1] ?? redir?.[2] ?? redir?.[3])?.trim()
}

function buildSqlTraceItem(params: {
  id: string
  tool: string
  hint: string
  rawSql: string
  fallbackOutputFile?: string
  output?: string
}): AgentTraceItem | null {
  const { sql: unwrapped, outputFile: copyOut } = unwrapCopySql(params.rawSql)
  const cleanSql = redactTraceSecrets(unwrapped.trim())
  if (!cleanSql || !SQL_LOOKS_VALID_RE.test(cleanSql))
    return null
  // Skip bare `\l` database list probes with no table target
  if (/^\\l\+?\s*$/.test(cleanSql))
    return null

  const outputFile = copyOut ?? params.fallbackOutputFile
  const isInspect = /^(?:\\d\w*|DESCRIBE\b|DESC\b|SHOW\b|PRAGMA\b)/i.test(cleanSql)
    || /\b(?:INFORMATION_SCHEMA|sqlite_master|pg_catalog)\b/i.test(cleanSql)
  const lineage = extractSqlLineage(cleanSql)
  const inspectTable = /^\\d\w*\s+([\w."]+)/.exec(cleanSql)?.[1]?.replace(/"/g, '')
  const sources = lineage.sources.length > 0
    ? lineage.sources
    : (inspectTable ? [inspectTable] : [])
  const filters = extractSqlFilterPredicates(cleanSql)
  const { badge: baseBadge, dialect } = inferDialectFromContext(params.hint, cleanSql)
  const category: AgentTraceCategory = isInspect
    ? 'inspect'
    : outputFile
      ? 'export'
      : filters.length > 0 && !lineage.groupBy.length
        ? 'filter'
        : 'query'
  const badge = outputFile ? `${baseBadge} → CSV` : isInspect ? `${baseBadge} SCHEMA` : baseBadge

  return {
    id: params.id,
    category,
    badge,
    tool: params.tool,
    title: summarizeSqlTitle(cleanSql, sources, outputFile, isInspect),
    ...(sources.length > 0 ? { sources } : {}),
    ...(filters.length > 0 ? { filters } : {}),
    ...(outputFile ? { outputFile } : {}),
    ...(!isInspect || !cleanSql.startsWith('\\') ? { sql: cleanSql, dialect } : { code: cleanSql, language: 'sql' }),
    ...(extractOutcomeSummary(params.output) ? { outcome: extractOutcomeSummary(params.output) } : {}),
  }
}

function analyzeWrappedCodeMcpCall(
  input: Record<string, unknown>,
  rawToolName: string,
  toolShort: string,
  outputFile: string | undefined,
  output: string | undefined,
  index: number,
): AgentTraceItem[] | null {
  const hasCodeKey = ['code', 'script', 'source_code', 'python', 'python_code', 'js', 'javascript', 'typescript', 'ts', 'command', 'cmd']
    .some(k => typeof input[k] === 'string' && String(input[k]).trim().length > 0)
  if (!hasCodeKey)
    return null

  const workup = extractCodeWorkup(input, { toolHint: rawToolName, fallbackOutputFile: outputFile })
  if (!workup)
    return null

  if (workup.language === 'python') {
    return analyzePythonScript(workup.formattedCode, `trace-mcp-py-${index}`, toolShort, outputFile, output)
  }

  const finalOut = workup.writeFiles.at(-1) ?? outputFile
  const cleanCode = redactTraceSecrets(workup.formattedCode).slice(0, 8000)

  if (workup.sqlQueries.length > 0) {
    const items = workup.sqlQueries
      .map((q, qIdx) => {
        const isLast = qIdx === workup.sqlQueries.length - 1
        const item = buildSqlTraceItem({
          id: `trace-mcp-code-${index}-${qIdx}`,
          tool: normalizeToolName(q.toolHint || rawToolName),
          hint: `${q.toolHint} ${rawToolName}`,
          rawSql: q.sql,
          fallbackOutputFile: !workup.hasPostSqlTransform && isLast ? (q.outputFile ?? finalOut) : q.outputFile,
          output: isLast ? output : undefined,
        })
        if (item && isLast && !workup.hasPostSqlTransform && workup.hasNonSqlDataLogic && workup.language !== 'sql') {
          item.code = cleanCode
          item.language = workup.language
        }
        return item
      })
      .filter((item): item is AgentTraceItem => Boolean(item))

    if (workup.hasPostSqlTransform) {
      const langUpper = workup.language === 'typescript' ? 'TS' : 'JS'
      items.push({
        id: `trace-mcp-code-${index}-post`,
        category: finalOut ? 'export' : workup.filters.length > 0 ? 'filter' : 'transform',
        badge: finalOut ? `${langUpper} → CSV` : workup.filters.length > 0 ? `${langUpper} FILTER` : langUpper,
        tool: toolShort,
        title: finalOut
          ? `Filtered & exported in ${workup.language === 'typescript' ? 'TypeScript' : 'JavaScript'} → ${shortBase(finalOut)}`
          : `Post-SQL filtering & shaping in ${workup.language === 'typescript' ? 'TypeScript' : 'JavaScript'}`,
        ...(workup.readFiles.length > 0 ? { sources: workup.readFiles } : {}),
        ...(workup.filters.length > 0 ? { filters: workup.filters } : {}),
        ...(finalOut ? { outputFile: finalOut } : {}),
        code: cleanCode,
        language: workup.language,
        ...(extractOutcomeSummary(output) ? { outcome: extractOutcomeSummary(output) } : {}),
      })
    }
    return items
  }

  const touchesData = workup.readFiles.length > 0
    || workup.writeFiles.length > 0
    || workup.filters.length > 0
    || Boolean(finalOut)
  if (!touchesData)
    return []

  const langBadge = workup.language === 'bash' ? 'SHELL' : workup.language === 'typescript' ? 'TS' : 'JS'
  const srcShort = workup.readFiles.slice(0, 2).map(shortBase).join(', ')
  const title = finalOut
    ? (srcShort ? `Filtered ${srcShort} → ${shortBase(finalOut)}` : `Developed ${shortBase(finalOut)} in ${workup.language === 'bash' ? 'shell' : 'JavaScript'}`)
    : (srcShort ? `Filtered ${srcShort}` : `Data transformation via ${toolShort}`)

  return [{
    id: `trace-mcp-code-${index}`,
    category: finalOut ? 'export' : workup.filters.length > 0 ? 'filter' : 'transform',
    badge: finalOut ? `${langBadge} → CSV` : workup.filters.length > 0 ? `${langBadge} FILTER` : langBadge,
    tool: toolShort,
    title,
    ...(workup.readFiles.length > 0 ? { sources: workup.readFiles } : {}),
    ...(workup.filters.length > 0 ? { filters: workup.filters } : {}),
    ...(finalOut ? { outputFile: finalOut } : {}),
    code: cleanCode,
    language: workup.language,
    ...(extractOutcomeSummary(output) ? { outcome: extractOutcomeSummary(output) } : {}),
  }]
}

function analyzeMcpToolCall(call: RawAgentToolCall, index: number): AgentTraceItem[] {
  const input = parseInputObject(call.input)
  const rawToolName = call.name ?? call.tool ?? 'tool'
  const toolShort = normalizeToolName(rawToolName)
  const sqlCandidates: string[] = []

  for (const key of ['sql', 'statement', 'sql_query', 'query']) {
    const val = input[key]
    if (typeof val === 'string' && SQL_LOOKS_VALID_RE.test(val))
      sqlCandidates.push(val)
  }
  if (Array.isArray(input.queries)) {
    for (const q of input.queries) {
      if (typeof q === 'string' && SQL_LOOKS_VALID_RE.test(q))
        sqlCandidates.push(q)
    }
  }

  const outPathCandidates = ['output_path', 'output_file', 'file_path', 'filePath', 'destination', 'save_to']
    .map(k => (typeof input[k] === 'string' ? String(input[k]).trim() : ''))
    .filter(p => DATA_EXT_RE.test(p))
  const outputFromResult = call.output ? extractDataFilesFromText(call.output).find(f => f.includes('/')) : undefined
  const outputFile = outPathCandidates[0] || outputFromResult

  if (sqlCandidates.length > 0) {
    return sqlCandidates
      .map((rawSql, qIdx) => buildSqlTraceItem({
        id: `trace-mcp-${index}-${qIdx}`,
        tool: toolShort,
        hint: rawToolName,
        rawSql,
        fallbackOutputFile: qIdx === sqlCandidates.length - 1 ? outputFile : undefined,
        output: call.output,
      }))
      .filter((item): item is AgentTraceItem => Boolean(item))
  }

  // Unwrap `{ code: "..." }` / `codemode` / code-interpreter MCP calls (extracting SQL + formatted script)
  const codeItems = analyzeWrappedCodeMcpCall(input, rawToolName, toolShort, outputFile, call.output, index)
  if (codeItems !== null)
    return codeItems

  // Non-SQL external data MCP call (e.g. table/catalog fetch or filtered dataset export)
  const tableArg = ['table', 'table_name', 'dataset', 'source', 'view']
    .map(k => (typeof input[k] === 'string' ? String(input[k]).trim() : ''))
    .find(Boolean)
  if (!tableArg && !outputFile)
    return []

  const filterVal = input.filter ?? input.filters ?? input.where
  const filters = filterVal
    ? [cleanOneLine(typeof filterVal === 'string' ? filterVal : JSON.stringify(filterVal), 96)]
    : []

  return [{
    id: `trace-mcp-${index}`,
    category: outputFile ? 'export' : filters.length > 0 ? 'filter' : 'source',
    badge: outputFile ? 'MCP → CSV' : 'MCP DATA',
    tool: toolShort,
    title: outputFile
      ? `Exported ${tableArg || 'dataset'} via ${toolShort} → ${shortBase(outputFile)}`
      : `Loaded ${tableArg} via ${toolShort}`,
    ...(tableArg ? { sources: [tableArg] } : {}),
    ...(filters.length > 0 ? { filters } : {}),
    ...(outputFile ? { outputFile } : {}),
    code: redactTraceSecrets(JSON.stringify(input, null, 2)).slice(0, 4000),
    language: 'json',
    ...(extractOutcomeSummary(call.output) ? { outcome: extractOutcomeSummary(call.output) } : {}),
  }]
}

function unquoteShellArg(lit: string): string {
  if (lit.startsWith('\'') && lit.endsWith('\''))
    return lit.slice(1, -1)
  if (lit.startsWith('"') && lit.endsWith('"'))
    return lit.slice(1, -1).replace(/\\(["$`\\])/g, '$1')
  return lit
}

function extractHeredoc(cmd: string): string | undefined {
  const m = /<<-?\s*['"]?([A-Z_]\w*)['"]?\s*\n([\s\S]*?)\n\s*\1(?:\s|$)/i.exec(cmd)
  return m?.[2]?.trim()
}

function extractReferencedFile(cmd: string, extRe: RegExp, opts: ExtractAgentTraceOptions): { path: string, content?: string } | undefined {
  for (const m of cmd.matchAll(/['"]([^'"\n]+)['"]|((?:\/|\.\.?\/|~\/)?[\w./-]+)/g)) {
    const token = (m[1] ?? m[2] ?? '').trim()
    if (!token || !extRe.test(token))
      continue
    const resolved = token.startsWith('~/')
      ? path.join(os.homedir(), token.slice(2))
      : (opts.cwd && !path.isAbsolute(token) ? path.resolve(opts.cwd, token) : token)
    const content = opts.readFile?.(resolved) ?? (resolved !== token ? opts.readFile?.(token) : undefined)
    return { path: token, content }
  }
  return undefined
}

function extractSqlFromCliCommand(cmd: string, opts: ExtractAgentTraceOptions): string[] {
  const queries: string[] = []

  // 1) Explicit flags: -c "...", -q "...", -e "...", --query="..."
  const flagRe = /(?:^|\s)(?:-[cqe]|--query|--sql)(?:=|\s+)('[^']*'|"(?:[^"\\]|\\.)*")/gi
  for (const m of cmd.matchAll(flagRe)) {
    const unquoted = unquoteShellArg(m[1]).trim()
    if (unquoted)
      queries.push(unquoted)
  }

  // 2) Heredoc SQL: `psql ... << 'EOF' ... EOF`
  const heredoc = extractHeredoc(cmd)
  if (heredoc && SQL_LOOKS_VALID_RE.test(heredoc))
    queries.push(heredoc)

  // 3) Referenced .sql file: `-f query.sql` or `< query.sql`
  const sqlFile = extractReferencedFile(cmd, /\.sql$/i, opts)
  if (sqlFile?.content && SQL_LOOKS_VALID_RE.test(sqlFile.content))
    queries.push(sqlFile.content)

  // 4) Positional quoted SQL argument for sqlite3 / duckdb / bq query
  if (queries.length === 0) {
    for (const m of cmd.matchAll(/('[^']*'|"(?:[^"\\]|\\.)*")/g)) {
      const candidate = unquoteShellArg(m[1]).trim()
      if (ANALYTICAL_SQL_RE.test(candidate) || /^\\?copy\s*\(/i.test(candidate))
        queries.push(candidate)
    }
  }

  // Split multi-statement sqlite/duckdb dot-commands + SELECTs cleanly
  return queries.flatMap((q) => {
    const withoutDotLines = q
      .split('\n')
      .filter(line => !/^\s*\.(?:headers|mode|output|separator|width|timer)\b/i.test(line))
      .join('\n')
      .trim()
    return withoutDotLines ? [withoutDotLines] : []
  })
}

function extractPythonFilters(script: string): string[] {
  const filters: string[] = []
  const push = (raw: string) => {
    const cleaned = cleanOneLine(
      raw
        .replace(/\b[a-z_]\w*\[['"]([^'"]+)['"]\]/gi, '$1')
        .replace(/\bpl\.col\(['"]([^'"]+)['"]\)/gi, '$1')
        .replace(/\b[a-z_]\w*\.([a-z_]\w*)(?=\s*(?:==|!=|>=|<=|[><]|\.isin|\.str\.|\.isna|\.notna))/gi, '$1'),
      92,
    )
    if (cleaned && !filters.includes(cleaned))
      filters.push(cleaned)
  }

  // Pandas boolean mask: `df[df['amt'] > 0]` or `df[(df['status'] == 'ACTIVE') & (df['amt'] > 0)]`
  for (const m of script.matchAll(/\b[a-z_]\w*\[\s*((?:[^\n\]]|\[['"][^'"\]]+['"]\])*(?:==|!=|>=|<=|[><~]|\.isin\(|\.notna\(|\.isna\(|\.str\.)(?:[^\n\]]|\[['"][^'"\]]+['"]\])*)\]/gi)) {
    for (const part of m[1].split(/\s*&\s*/))
      push(part.replace(/^\(+|\)+$/g, ''))
  }
  // `.query("...")` and Polars `.filter(...)`
  for (const m of script.matchAll(/\.(?:query|filter)\(\s*(?:['"]([^'"]+)['"]|([^\n)]+))\)/gi)) {
    push((m[1] ?? m[2] ?? '').trim())
  }
  if (/\.dropna\s*\(/.test(script))
    push('dropna()')
  if (/\.drop_duplicates\s*\(/.test(script))
    push('drop_duplicates()')
  return filters.slice(0, 6)
}

function extractPythonEmbeddedSql(script: string): string[] {
  const found: string[] = []
  // Triple-quoted strings first (`"""WITH ..."""` or `'''SELECT ...'''`)
  for (const m of script.matchAll(/"""([\s\S]*?)"""|'''([\s\S]*?)'''/g)) {
    const body = (m[1] ?? m[2] ?? '').trim()
    if (ANALYTICAL_SQL_RE.test(body) || /^COPY\s*\(/i.test(body))
      found.push(body)
  }
  if (found.length > 0)
    return found
  // Single-line `.sql("SELECT ...")` / `.execute("SELECT ...")` / `read_sql("SELECT ...")`
  for (const m of script.matchAll(/\.(?:sql|execute|read_sql(?:_query)?)\(\s*(?:"([^"]+)"|'([^']+)')/gi)) {
    const body = (m[1] ?? m[2] ?? '').trim()
    if (ANALYTICAL_SQL_RE.test(body) || /^COPY\s*\(/i.test(body))
      found.push(body)
  }
  return found
}

function analyzePythonScript(
  script: string,
  id: string,
  toolLabel: string,
  fallbackOutFile: string | undefined,
  output: string | undefined,
): AgentTraceItem[] {
  const cleanScript = formatCodeForDisplay(redactTraceSecrets(script.trim()), 'python')
  const readFiles: string[] = []
  const writeFiles: string[] = []

  for (const m of cleanScript.matchAll(/\b(?:read_csv|read_parquet|read_excel|read_json|read_table|scan_csv|scan_parquet)\(\s*r?['"]([^'"]+)['"]/gi))
    readFiles.push(m[1])
  for (const m of cleanScript.matchAll(/\bopen\(\s*r?['"]([^'"]+\.(?:csv|tsv|json|jsonl))['"]\s*(?:,\s*['"]r['"])?\)/gi))
    readFiles.push(m[1])
  for (const m of cleanScript.matchAll(/\b(?:to_csv|to_parquet|to_json|to_excel|write_csv|write_parquet)\(\s*r?['"]([^'"]+)['"]/gi))
    writeFiles.push(m[1])
  for (const m of cleanScript.matchAll(/\bopen\(\s*r?['"]([^'"]+\.(?:csv|tsv|json|jsonl))['"]\s*,\s*['"]w['"]/gi))
    writeFiles.push(m[1])

  const embeddedSqls = extractPythonEmbeddedSql(cleanScript)
  const pyFilters = extractPythonFilters(cleanScript)
  const outFile = writeFiles.at(-1) ?? fallbackOutFile

  // If Python executed SQL (e.g. duckdb.sql / pd.read_sql / snowflake cursor), surface the SQL!
  if (embeddedSqls.length > 0) {
    const items: AgentTraceItem[] = []
    embeddedSqls.forEach((rawSql, idx) => {
      const item = buildSqlTraceItem({
        id: `${id}-sql-${idx}`,
        tool: toolLabel,
        hint: cleanScript,
        rawSql,
        fallbackOutputFile: idx === embeddedSqls.length - 1 && pyFilters.length === 0 ? outFile : undefined,
        output,
      })
      if (item)
        items.push(item)
    })
    if (pyFilters.length > 0 || (writeFiles.length > 0 && items.length === 0)) {
      items.push({
        id: `${id}-py`,
        category: outFile ? 'export' : 'filter',
        badge: outFile ? 'PYTHON → CSV' : 'PYTHON FILTER',
        tool: toolLabel,
        title: outFile
          ? `Filtered & exported in Python → ${shortBase(outFile)}`
          : 'Post-SQL filtering & shaping in Python',
        ...(readFiles.length > 0 ? { sources: [...new Set(readFiles)] } : {}),
        ...(pyFilters.length > 0 ? { filters: pyFilters } : {}),
        ...(outFile ? { outputFile: outFile } : {}),
        code: cleanScript.slice(0, 8000),
        language: 'python',
        ...(extractOutcomeSummary(output) ? { outcome: extractOutcomeSummary(output) } : {}),
      })
    }
    return items
  }

  const touchesData = readFiles.length > 0
    || writeFiles.length > 0
    || pyFilters.length > 0
    || Boolean(outFile)
    || /\b(?:pandas|polars|duckdb|pyarrow|csv\.DictReader|csv\.writer|groupby|merge)\b/.test(cleanScript)
  if (!touchesData)
    return []

  const allFiles = extractDataFilesFromText(cleanScript)
  const sources = [...new Set(readFiles.length > 0 ? readFiles : allFiles.filter(f => f !== outFile))]
  const hasMerge = /\.(?:merge|join)\s*\(/.test(cleanScript)
  const groupMatch = /\.groupby\(\s*\[?([^\])\n]+)\]?/.exec(cleanScript)?.[1]?.replace(/['"\s]/g, '')
  const srcShort = sources.slice(0, 2).map(shortBase).join(hasMerge ? ' × ' : ', ')
  const title = outFile
    ? (srcShort
        ? `${hasMerge ? 'Joined' : pyFilters.length > 0 ? 'Filtered' : 'Built'} ${srcShort}${groupMatch ? ` (by ${groupMatch})` : ''} → ${shortBase(outFile)}`
        : `Developed ${shortBase(outFile)} in Python${groupMatch ? ` (grouped by ${groupMatch})` : ''}`)
    : (srcShort ? `Inspected / filtered ${srcShort} in Python` : 'Data transformation in Python')

  return [{
    id,
    category: outFile ? 'export' : pyFilters.length > 0 ? 'filter' : 'transform',
    badge: outFile ? 'PYTHON → CSV' : pyFilters.length > 0 ? 'PYTHON FILTER' : 'PYTHON',
    tool: toolLabel,
    title,
    ...(sources.length > 0 ? { sources } : {}),
    ...(pyFilters.length > 0 ? { filters: pyFilters } : {}),
    ...(outFile ? { outputFile: outFile } : {}),
    code: cleanScript.slice(0, 8000),
    language: 'python',
    ...(extractOutcomeSummary(output) ? { outcome: extractOutcomeSummary(output) } : {}),
  }]
}

function analyzeShellDataCommand(cmd: string, id: string, output?: string): AgentTraceItem[] {
  const outFile = extractRedirectedOutputFile(cmd)
  const files = extractDataFilesFromText(cmd)
  if (files.length === 0 && !outFile)
    return []

  const sources = files.filter(f => f !== outFile)
  const filters: string[] = []

  const jqSelect = /\bjq\b[^|;\n]+select\(([^)\n]+)\)/i.exec(cmd)?.[1]
  if (jqSelect)
    filters.push(cleanOneLine(jqSelect, 84))

  const csvGrep = /\bcsvgrep\b[^\n|;]*-c\s+([\w,]+)\s+-(?:m|r)\s+('[^']*'|"[^"]*"|\S+)/i.exec(cmd)
  if (csvGrep)
    filters.push(`${csvGrep[1]} ~ ${unquoteShellArg(csvGrep[2])}`)

  const awkCond = /\bawk\b[^\n|;]*'([^']+)'/.exec(cmd)?.[1]
  if (awkCond && /[><!=~]/.test(awkCond))
    filters.push(cleanOneLine(awkCond, 84))

  const rgMatch = /\b(?:rg|grep)(?:\s+-[\w-]+)*\s+('[^']+'|"[^"]+"|\S+)\s+[\w./~-]+\.(?:csv|tsv|jsonl)/i.exec(cmd)
  if (rgMatch)
    filters.push(`match ${unquoteShellArg(rgMatch[1])}`)

  const isInspectOnly = !outFile && filters.length === 0 && /\b(?:head|tail|wc|csvstat|xsv\s+(?:headers|count|stats)|qsv\s+(?:headers|count|stats)|file)\b/.test(cmd)
  if (!isInspectOnly && !outFile && filters.length === 0)
    return []

  const wcCount = isInspectOnly && output ? /^\s*(\d+)\s+\S+\.(?:csv|tsv|jsonl)/m.exec(output)?.[1] : undefined
  const outcome = wcCount
    ? `${Math.max(0, Number(wcCount) - 1).toLocaleString('en-US')} data rows`
    : extractOutcomeSummary(output)

  const srcNames = (sources.length > 0 ? sources : files).slice(0, 2).map(shortBase).join(', ')
  const title = outFile
    ? `Filtered ${srcNames || 'input'} → ${shortBase(outFile)}`
    : isInspectOnly
      ? `Inspected ${srcNames} headers & row count`
      : `Filtered ${srcNames}`

  return [{
    id,
    category: outFile ? 'export' : filters.length > 0 ? 'filter' : 'inspect',
    badge: outFile ? 'SHELL → CSV' : filters.length > 0 ? 'SHELL FILTER' : 'FILE CHECK',
    tool: 'Bash',
    title,
    ...(sources.length > 0 ? { sources } : files.length > 0 ? { sources: files } : {}),
    ...(filters.length > 0 ? { filters } : {}),
    ...(outFile ? { outputFile: outFile } : {}),
    code: redactTraceSecrets(cmd.trim()).slice(0, 2000),
    language: 'bash',
    ...(outcome ? { outcome } : {}),
  }]
}

function analyzeBashCall(call: RawAgentToolCall, index: number, opts: ExtractAgentTraceOptions): AgentTraceItem[] {
  const input = parseInputObject(call.input)
  const cmd = typeof input.command === 'string'
    ? input.command
    : typeof input.cmd === 'string'
      ? input.cmd
      : (typeof call.input === 'string' ? call.input : '')
  const trimmed = cmd.trim()
  if (!trimmed || AUTH_OR_ENV_NOISE_RE.test(trimmed) || DEV_NOISE_CMD_RE.test(trimmed))
    return []

  const outFile = extractRedirectedOutputFile(trimmed)

  // 1) SQL CLIs (`psql`, `snow sql`, `snowsql`, `bq query`, `duckdb`, `sqlite3`, `mysql`, `clickhouse-client`, `databricks`, `csvsql`)
  if (/\b(?:psql|snowsql|snow\s+sql|bq\s+query|duckdb|sqlite3|mysql|clickhouse-client|databricks\s+sql|usql|csvsql)\b/i.test(trimmed)) {
    const sqls = extractSqlFromCliCommand(trimmed, opts)
    const items = sqls
      .map((rawSql, qIdx) => buildSqlTraceItem({
        id: `trace-cli-${index}-${qIdx}`,
        tool: 'Bash',
        hint: trimmed,
        rawSql,
        fallbackOutputFile: qIdx === sqls.length - 1 ? outFile : undefined,
        output: call.output,
      }))
      .filter((item): item is AgentTraceItem => Boolean(item))
    if (items.length > 0)
      return items
  }

  // 2) Python data / filtering scripts (`python`, `python3`, `uv run`)
  if (/\b(?:python3?|uv\s+run)\b/.test(trimmed)) {
    const inlineMatch = /\bpython3?\s+(?:-\w+\s+)*-c\s+('[^']*'|"(?:[^"\\]|\\.)*")/s.exec(trimmed)
    const heredoc = extractHeredoc(trimmed)
    const pyFile = extractReferencedFile(trimmed, /\.py$/i, opts)
    const script = (inlineMatch ? unquoteShellArg(inlineMatch[1]) : undefined) ?? heredoc ?? pyFile?.content
    if (script) {
      return analyzePythonScript(
        script,
        `trace-py-${index}`,
        pyFile ? `python3 (${shortBase(pyFile.path)})` : 'python3',
        outFile,
        call.output,
      )
    }
  }

  // 3) Shell cat/heredoc writing a `.sql` or `.py` or `.csv` file directly
  if (/\bcat\b[\s\S]*<<-?\s*['"]?\w+['"]?/.test(trimmed) && outFile) {
    const body = extractHeredoc(trimmed)
    if (body && outFile.endsWith('.csv')) {
      const rowCount = Math.max(0, body.split('\n').filter(Boolean).length - 1)
      return [{
        id: `trace-heredoc-${index}`,
        category: 'export',
        badge: 'WRITE CSV',
        tool: 'Bash',
        title: `Wrote ${shortBase(outFile)} (${rowCount.toLocaleString('en-US')} rows)`,
        outputFile: outFile,
        outcome: `${rowCount.toLocaleString('en-US')} rows`,
      }]
    }
  }

  // 4) Shell data inspection & filtering pipelines (`head`, `wc -l`, `jq`, `awk`, `csvgrep`, `qsv`, `xsv`, `rg`)
  return analyzeShellDataCommand(trimmed, `trace-sh-${index}`, call.output)
}

function analyzeFileToolCall(call: RawAgentToolCall, index: number): AgentTraceItem[] {
  const toolName = call.name ?? call.tool ?? 'tool'
  const lower = toolName.toLowerCase()
  const input = parseInputObject(call.input)
  const filePath = String(input.file_path ?? input.filePath ?? input.path ?? input.Path ?? '').trim()
  if (!filePath || AUTH_OR_ENV_NOISE_RE.test(filePath))
    return []

  const isWrite = lower === 'write' || lower === 'write_file' || lower.endsWith('_write')
  const isRead = lower === 'read' || lower === 'read_file' || lower.endsWith('_read')
  const content = typeof input.content === 'string'
    ? input.content
    : (typeof input.Content === 'string' ? input.Content : '')

  if (isWrite && /\.sql$/i.test(filePath) && content) {
    const item = buildSqlTraceItem({
      id: `trace-writesql-${index}`,
      tool: toolName,
      hint: filePath,
      rawSql: content,
    })
    return item ? [item] : []
  }
  if (isWrite && /\.py$/i.test(filePath) && content) {
    return analyzePythonScript(content, `trace-writepy-${index}`, `Write (${shortBase(filePath)})`, undefined, call.output)
  }
  if (isWrite && DATA_EXT_RE.test(filePath)) {
    const lines = content ? Math.max(0, content.split('\n').filter(Boolean).length - 1) : undefined
    return [{
      id: `trace-writecsv-${index}`,
      category: 'export',
      badge: 'WRITE FILE',
      tool: toolName,
      title: `Wrote ${shortBase(filePath)}`,
      outputFile: filePath,
      ...(lines !== undefined ? { outcome: `${lines.toLocaleString('en-US')} rows` } : {}),
    }]
  }
  if (isRead && DATA_EXT_RE.test(filePath)) {
    return [{
      id: `trace-read-${index}`,
      category: 'source',
      badge: 'FILE READ',
      tool: toolName,
      title: `Read source file ${shortBase(filePath)}`,
      sources: [filePath],
    }]
  }
  return []
}

function scopeCallsToRelevantTurns(calls: RawAgentToolCall[], targetFile?: string): RawAgentToolCall[] {
  if (calls.length === 0)
    return []
  const maxTurn = calls.reduce((max, c) => Math.max(max, c.turnIndex ?? 0), 0)
  const targetBase = targetFile ? shortBase(targetFile).toLowerCase() : ''

  if (!targetBase && maxTurn === 0)
    return calls

  // Keep all calls from the active turn, plus any earlier-turn calls that developed or touched `targetFile`.
  const relevantEarlierTurns = new Set<number>()
  if (targetBase) {
    for (const call of calls) {
      const turn = call.turnIndex ?? 0
      if (turn >= maxTurn)
        continue
      const hay = `${typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? {})} ${call.output ?? ''}`.toLowerCase()
      if (hay.includes(targetBase))
        relevantEarlierTurns.add(turn)
    }
  }

  return calls.filter((call) => {
    const turn = call.turnIndex ?? maxTurn
    return turn === maxTurn || relevantEarlierTurns.has(turn)
  })
}

function dedupeTraceItems(items: AgentTraceItem[]): AgentTraceItem[] {
  const seen = new Set<string>()
  const out: AgentTraceItem[] = []
  for (const item of items) {
    const sig = `${item.category}|${(item.sql ?? item.code ?? item.title).replace(/\s+/g, ' ').trim().toLowerCase()}`
    if (seen.has(sig)) {
      // Preserve outcome or outputFile if the later duplicate carried it
      const existing = out.find(e => `${e.category}|${(e.sql ?? e.code ?? e.title).replace(/\s+/g, ' ').trim().toLowerCase()}` === sig)
      if (existing) {
        if (!existing.outcome && item.outcome)
          existing.outcome = item.outcome
        if (!existing.outputFile && item.outputFile)
          existing.outputFile = item.outputFile
      }
      continue
    }
    seen.add(sig)
    out.push(item)
  }
  return out
}

/** Picks the primary upstream SQL query that produced `targetFile` or the inline dataset rows. */
export function selectProducingWorkupSql(
  items: AgentTraceItem[],
  options: { targetFile?: string, datasetColumns?: string[] } = {},
): HarvestedAgentWorkup['producingSql'] {
  const sqlItems = items.filter(item => Boolean(item.sql && ANALYTICAL_SQL_RE.test(item.sql)))
  if (sqlItems.length === 0)
    return undefined

  const targetFull = options.targetFile?.toLowerCase()
  const targetBase = options.targetFile ? shortBase(options.targetFile).toLowerCase() : undefined
  const colSet = new Set((options.datasetColumns ?? []).map(c => c.toLowerCase()))

  let best: { item: AgentTraceItem, score: number } | undefined
  sqlItems.forEach((item, idx) => {
    const sql = item.sql!
    let score = idx * 2 // Favor later queries when equally strong
    const itemOut = item.outputFile?.toLowerCase()

    if (targetFull && itemOut === targetFull)
      score += 1000
    else if (targetBase && itemOut && shortBase(itemOut) === targetBase)
      score += 800
    else if (targetBase && (item.title.toLowerCase().includes(targetBase) || sql.toLowerCase().includes(targetBase)))
      score += 400

    if (/^\s*WITH\b/i.test(sql))
      score += 45
    if (/\bGROUP\s+BY\b/i.test(sql))
      score += 25
    if (/\bJOIN\b/i.test(sql))
      score += 20
    if ((item.filters?.length ?? 0) > 0)
      score += 15
    if (/^\s*SELECT\s+(?:DISTINCT\b|COUNT\s*\(\*\)\s+FROM\b)/i.test(sql) && colSet.size > 1)
      score -= 40

    const sqlLower = sql.toLowerCase()
    let matchedCols = 0
    for (const col of colSet) {
      if (col.length >= 2 && sqlLower.includes(col))
        matchedCols++
    }
    score += matchedCols * 18

    if (!best || score >= best.score)
      best = { item, score }
  })

  if (!best?.item.sql)
    return undefined
  return {
    sql: best.item.sql,
    dialect: best.item.dialect,
    tool: best.item.tool,
    sources: best.item.sources ?? extractSqlLineage(best.item.sql).sources,
  }
}

/**
 * Pure analyzer: converts normalized agent tool calls into scannable data-source & filtering
 * trace steps plus the primary upstream workup SQL that built the dataset.
 */
export function extractAgentTraceFromCalls(
  rawCalls: RawAgentToolCall[],
  options: ExtractAgentTraceOptions = {},
): HarvestedAgentWorkup {
  const scoped = scopeCallsToRelevantTurns(rawCalls, options.targetFile)
  const items: AgentTraceItem[] = []

  scoped.forEach((call, idx) => {
    const cleanName = (call.name ?? call.tool)?.trim()
    if (!cleanName)
      return
    const normalizedCall: RawAgentToolCall = call.name ? call : { ...call, name: cleanName }
    const lower = cleanName.toLowerCase()
    if (HARNESS_NOISE_TOOLS.has(lower) || HARNESS_NOISE_TOOLS.has(normalizeToolName(lower)) || isTinyPivotOwnTool(cleanName))
      return
    if (isFailedToolOutput(normalizedCall))
      return

    if (lower === 'bash' || lower === 'run_command' || lower === 'shell' || lower === 'exec_command') {
      items.push(...analyzeBashCall(normalizedCall, idx, options))
      return
    }
    if (lower === 'write' || lower === 'write_file' || lower === 'read' || lower === 'read_file') {
      items.push(...analyzeFileToolCall(normalizedCall, idx))
      return
    }
    items.push(...analyzeMcpToolCall(normalizedCall, idx))
  })

  const deduped = dedupeTraceItems(items).slice(-24)
  const producingSql = selectProducingWorkupSql(deduped, {
    targetFile: options.targetFile,
    datasetColumns: options.datasetColumns,
  })
  return { items: deduped, producingSql }
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string')
    return content
  if (!Array.isArray(content))
    return ''
  return content
    .map((p) => {
      if (!p || typeof p !== 'object')
        return ''
      const rec = p as { type?: string, text?: string }
      return rec.type === 'text' || typeof rec.text === 'string' ? String(rec.text ?? '') : ''
    })
    .join('\n')
}

/** Parses Claude Code / Cursor / generic Anthropic-shaped JSONL transcript lines into tool calls. */
export function parseClaudeTranscriptLines(lines: string[]): RawAgentToolCall[] {
  const calls: RawAgentToolCall[] = []
  const byToolUseId = new Map<string, RawAgentToolCall>()
  let turnIndex = 0

  for (const line of lines) {
    if (!line.trim())
      continue
    let entry: Record<string, unknown>
    try {
      entry = JSON.parse(line) as Record<string, unknown>
    }
    catch {
      continue
    }
    // Skip Claude Code's duplicate `api-request-blob` snapshots
    if (entry.type === 'api-request-blob')
      continue

    const msg = (entry.message && typeof entry.message === 'object' ? entry.message : entry) as Record<string, unknown>
    const role = String(msg.role ?? entry.type ?? '')
    const content = msg.content

    if (role === 'user') {
      const hasHumanText = typeof content === 'string'
        ? Boolean(content.trim())
        : (Array.isArray(content) && content.some(p => p && typeof p === 'object' && (p as { type?: string }).type === 'text'))
      if (hasHumanText)
        turnIndex++
      if (Array.isArray(content)) {
        for (const part of content) {
          if (!part || typeof part !== 'object' || (part as { type?: string }).type !== 'tool_result')
            continue
          const tr = part as { tool_use_id?: string, content?: unknown, is_error?: boolean }
          const prev = tr.tool_use_id ? byToolUseId.get(tr.tool_use_id) : undefined
          if (prev) {
            prev.output = extractTextContent(tr.content).slice(0, 6000)
            if (tr.is_error)
              prev.isError = true
          }
        }
      }
      continue
    }

    if (role === 'assistant' && Array.isArray(content)) {
      for (const part of content) {
        if (!part || typeof part !== 'object' || (part as { type?: string }).type !== 'tool_use')
          continue
        const tu = part as { id?: string, name?: string, input?: Record<string, unknown> }
        if (!tu.name)
          continue
        const call: RawAgentToolCall = {
          id: tu.id,
          name: tu.name,
          input: tu.input,
          turnIndex,
        }
        calls.push(call)
        if (tu.id)
          byToolUseId.set(tu.id, call)
      }
    }
  }

  return calls
}

/** Parses pi (`~/.pi/agent/sessions/.../*.jsonl`) transcript lines into normalized tool calls. */
export function parsePiTranscriptLines(lines: string[]): RawAgentToolCall[] {
  const calls: RawAgentToolCall[] = []
  const byId = new Map<string, RawAgentToolCall>()
  let turnIndex = 0

  for (const line of lines) {
    if (!line.trim())
      continue
    let entry: Record<string, unknown>
    try {
      entry = JSON.parse(line) as Record<string, unknown>
    }
    catch {
      continue
    }
    const msg = (entry.message && typeof entry.message === 'object' ? entry.message : entry) as Record<string, unknown>
    const role = String(msg.role ?? '')
    const content = Array.isArray(msg.content) ? msg.content : []

    if (role === 'user') {
      turnIndex++
      continue
    }
    if (role === 'assistant') {
      for (const part of content) {
        if (!part || typeof part !== 'object' || (part as { type?: string }).type !== 'toolCall')
          continue
        const tc = part as { id?: string, name?: string, arguments?: Record<string, unknown> | string }
        if (!tc.name)
          continue
        const call: RawAgentToolCall = { id: tc.id, name: tc.name, input: tc.arguments, turnIndex }
        calls.push(call)
        if (tc.id)
          byId.set(tc.id, call)
      }
      continue
    }
    if (role === 'toolResult') {
      const target = (typeof msg.toolCallId === 'string' ? byId.get(msg.toolCallId) : undefined) ?? calls.at(-1)
      if (target) {
        target.output = extractTextContent(msg.content).slice(0, 6000)
        if (msg.isError === true)
          target.isError = true
      }
    }
  }
  return calls
}

/** Parses OpenCode session messages (`client.session.messages` or SQLite `part` rows) into tool calls. */
export function parseOpenCodeMessages(messages: unknown[]): RawAgentToolCall[] {
  const calls: RawAgentToolCall[] = []
  let turnIndex = 0
  for (const raw of messages) {
    if (!raw || typeof raw !== 'object')
      continue
    const msg = raw as { info?: { role?: string }, parts?: Array<Record<string, unknown>> }
    if (msg.info?.role === 'user')
      turnIndex++
    for (const part of msg.parts ?? []) {
      if (part?.type !== 'tool' || typeof part.tool !== 'string')
        continue
      const state = (part.state && typeof part.state === 'object' ? part.state : {}) as {
        status?: string
        input?: Record<string, unknown>
        output?: unknown
      }
      calls.push({
        id: typeof part.id === 'string' ? part.id : undefined,
        name: part.tool,
        input: state.input,
        output: typeof state.output === 'string' ? state.output.slice(0, 6000) : undefined,
        isError: state.status === 'error',
        turnIndex,
      })
    }
  }
  return calls
}

function parseGenericJsonlTranscript(lines: string[]): RawAgentToolCall[] {
  const claude = parseClaudeTranscriptLines(lines)
  if (claude.length > 0)
    return claude
  const pi = parsePiTranscriptLines(lines)
  if (pi.length > 0)
    return pi

  // Fallback for Codex / Antigravity JSONL entries (`function_call` / `tool_calls`)
  const calls: RawAgentToolCall[] = []
  const byCallId = new Map<string, RawAgentToolCall>()
  let turnIndex = 0
  for (const line of lines) {
    if (!line.trim())
      continue
    try {
      const obj = JSON.parse(line) as Record<string, unknown>
      const payload = (obj.payload && typeof obj.payload === 'object' ? obj.payload : obj) as Record<string, unknown>
      if (payload.role === 'user' || payload.type === 'user_message')
        turnIndex++
      if ((payload.type === 'function_call' || payload.type === 'custom_tool_call') && typeof payload.name === 'string') {
        const call: RawAgentToolCall = {
          id: typeof payload.call_id === 'string' ? payload.call_id : undefined,
          name: payload.name,
          input: (payload.arguments ?? payload.input) as Record<string, unknown> | string | undefined,
          turnIndex,
        }
        calls.push(call)
        if (call.id)
          byCallId.set(call.id, call)
      }
      else if ((payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') && typeof payload.call_id === 'string') {
        const prev = byCallId.get(payload.call_id)
        if (prev && typeof payload.output === 'string')
          prev.output = payload.output.slice(0, 6000)
      }
    }
    catch {}
  }
  return calls
}

function readTailLines(filePath: string, maxBytes = MAX_TAIL_BYTES): { lines: string[], rawTail: string } {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size === 0)
      return { lines: [], rawTail: '' }
    const start = Math.max(0, stat.size - maxBytes)
    const len = stat.size - start
    const fd = fs.openSync(filePath, 'r')
    try {
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, start)
      const rawTail = buf.toString('utf8')
      const lines = rawTail.split('\n')
      if (start > 0)
        lines.shift() // Drop partial first line when reading mid-file
      return { lines, rawTail }
    }
    finally {
      fs.closeSync(fd)
    }
  }
  catch {
    return { lines: [], rawTail: '' }
  }
}

function safeReadSmallScript(filePath: string): string | undefined {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_SCRIPT_BYTES)
      return undefined
    return fs.readFileSync(filePath, 'utf8')
  }
  catch {
    return undefined
  }
}

function listRecentJsonlInDir(dir: string, maxAgeMs = RECENT_TRANSCRIPT_WINDOW_MS): Array<{ file: string, mtimeMs: number }> {
  try {
    if (!fs.existsSync(dir))
      return []
    const now = Date.now()
    const out: Array<{ file: string, mtimeMs: number }> = []
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const mtimeMs = fs.statSync(full).mtimeMs
        if (now - mtimeMs <= maxAgeMs)
          out.push({ file: full, mtimeMs })
      }
      else if (entry.isDirectory()) {
        for (const sub of fs.readdirSync(full)) {
          if (!sub.endsWith('.jsonl'))
            continue
          const subFull = path.join(full, sub)
          const mtimeMs = fs.statSync(subFull).mtimeMs
          if (now - mtimeMs <= maxAgeMs)
            out.push({ file: subFull, mtimeMs })
        }
      }
    }
    return out.sort((a, b) => b.mtimeMs - a.mtimeMs)
  }
  catch {
    return []
  }
}

function resolveTranscriptCandidates(opts: {
  targetFile?: string
  clientName?: string
  cwd: string
  homeDir: string
  env: NodeJS.ProcessEnv
}): string[] {
  const candidates: string[] = []
  const add = (p?: string) => {
    if (p && !candidates.includes(p) && fs.existsSync(p))
      candidates.push(p)
  }

  // 1) Explicit env path (tests & custom harnesses)
  add(opts.env.TINYPIVOT_AGENT_TRACE_PATH?.trim())
  add(opts.env.CLAUDE_TRANSCRIPT_PATH?.trim())

  const claudeRoot = path.join(opts.env.CLAUDE_CONFIG_DIR?.trim() || path.join(opts.homeDir, '.claude'), 'projects')

  // 2) Exact Claude Code scratchpad path embedded in `targetFile`:
  //    `/tmp/claude-501/<project-slug>/<session-uuid>/scratchpad/foo.csv`
  if (opts.targetFile) {
    const scratchMatch = /\/claude-\d+\/([^/]+)\/([\da-f-]{36})\//i.exec(opts.targetFile)
    if (scratchMatch)
      add(path.join(claudeRoot, scratchMatch[1], `${scratchMatch[2]}.jsonl`))
  }

  const cwdSlug = opts.cwd.replace(/[^a-z0-9]/gi, '-')
  const client = (opts.clientName ?? '').toLowerCase()

  // 3) Harness-matched active transcripts on disk
  if (!client || client.includes('claude')) {
    for (const hit of listRecentJsonlInDir(path.join(claudeRoot, cwdSlug)))
      add(hit.file)
    for (const hit of listRecentJsonlInDir(claudeRoot).slice(0, 6))
      add(hit.file)
  }

  if (!client || client === 'pi' || client.startsWith('pi-')) {
    const piSessions = path.join(opts.homeDir, '.pi', 'agent', 'sessions')
    const piSlug = `--${opts.cwd.replace(/^\/+/, '').replace(/[^a-z0-9]/gi, '-')}--`
    for (const hit of listRecentJsonlInDir(path.join(piSessions, piSlug)))
      add(hit.file)
    for (const hit of listRecentJsonlInDir(piSessions).slice(0, 4))
      add(hit.file)
  }

  if (!client || client.includes('cursor')) {
    const cursorSlug = opts.cwd.replace(/^\/+/, '').replace(/[^a-z0-9]/gi, '-')
    const cursorDir = path.join(opts.homeDir, '.cursor', 'projects', cursorSlug, 'agent-transcripts')
    for (const hit of listRecentJsonlInDir(cursorDir).slice(0, 4))
      add(hit.file)
  }

  if (!client || client.includes('codex')) {
    const now = new Date()
    const yyyy = String(now.getFullYear())
    const mm = String(now.getMonth() + 1).padStart(2, '0')
    const dd = String(now.getDate()).padStart(2, '0')
    for (const hit of listRecentJsonlInDir(path.join(opts.homeDir, '.codex', 'sessions', yyyy, mm, dd)).slice(0, 4))
      add(hit.file)
  }

  return candidates
}

function readOpenCodeSqliteCalls(homeDir: string, env: NodeJS.ProcessEnv, targetFile?: string): RawAgentToolCall[] {
  const xdgData = env.XDG_DATA_HOME?.trim() || path.join(homeDir, '.local', 'share')
  const dbPath = path.join(xdgData, 'opencode', 'opencode.db')
  if (!fs.existsSync(dbPath))
    return []
  try {
    const cutoffMs = Date.now() - RECENT_TRANSCRIPT_WINDOW_MS
    const targetBase = targetFile ? shortBase(targetFile).replace(/'/g, '\'\'') : ''
    const sessionQuery = targetBase
      ? `SELECT session_id FROM part WHERE time_created >= ${cutoffMs} AND data LIKE '%${targetBase}%' ORDER BY time_created DESC LIMIT 1;`
      : `SELECT id AS session_id FROM session WHERE time_updated >= ${cutoffMs} ORDER BY time_updated DESC LIMIT 1;`
    const sidRows = JSON.parse(
      execFileSync('sqlite3', ['-readonly', '-json', dbPath, sessionQuery], {
        encoding: 'utf8',
        timeout: 350,
        stdio: ['ignore', 'pipe', 'ignore'],
      }) || '[]',
    ) as Array<{ session_id?: string }>
    const sessionId = sidRows[0]?.session_id
    if (!sessionId || !/^[\w-]+$/.test(sessionId))
      return []

    const partsJson = execFileSync(
      'sqlite3',
      [
        '-readonly',
        '-json',
        dbPath,
        `SELECT m.data AS msg_data, p.data AS part_data FROM part p LEFT JOIN message m ON m.id = p.message_id WHERE p.session_id = '${sessionId}' ORDER BY p.time_created ASC LIMIT 250;`,
      ],
      { encoding: 'utf8', timeout: 450, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] },
    )
    const rows = JSON.parse(partsJson || '[]') as Array<{ msg_data?: string, part_data?: string }>
    const calls: RawAgentToolCall[] = []
    let turnIndex = 0
    let lastUserMsg = ''
    for (const row of rows) {
      if (!row.part_data)
        continue
      const msgInfo = row.msg_data ? JSON.parse(row.msg_data) as { id?: string, role?: string } : {}
      const part = JSON.parse(row.part_data) as Record<string, unknown>
      if (msgInfo.role === 'user' && msgInfo.id && msgInfo.id !== lastUserMsg) {
        lastUserMsg = msgInfo.id
        turnIndex++
      }
      if (part.type !== 'tool' || typeof part.tool !== 'string')
        continue
      const state = (part.state && typeof part.state === 'object' ? part.state : {}) as {
        status?: string
        input?: Record<string, unknown>
        output?: unknown
      }
      calls.push({
        name: part.tool,
        input: state.input,
        output: typeof state.output === 'string' ? state.output.slice(0, 6000) : undefined,
        isError: state.status === 'error',
        turnIndex,
      })
    }
    return calls
  }
  catch {
    return []
  }
}

function harvestSiblingWorkupScripts(targetFile: string): RawAgentToolCall[] {
  try {
    const dir = path.dirname(targetFile)
    const base = shortBase(targetFile)
    if (!fs.existsSync(dir))
      return []
    const entries = fs.readdirSync(dir)
    if (entries.length > 100)
      return []
    const targetMtime = fs.existsSync(targetFile) ? fs.statSync(targetFile).mtimeMs : Date.now()
    const calls: RawAgentToolCall[] = []

    for (const name of entries) {
      if (!/\.(?:sql|py)$/i.test(name))
        continue
      const full = path.join(dir, name)
      const stat = fs.statSync(full)
      if (!stat.isFile() || stat.size > MAX_SCRIPT_BYTES)
        continue
      // Sibling script written within 15 minutes of the CSV file and referencing its filename
      if (Math.abs(targetMtime - stat.mtimeMs) > 15 * 60 * 1000)
        continue
      const content = fs.readFileSync(full, 'utf8')
      if (!content.includes(base) && !/\.sql$/i.test(name))
        continue
      calls.push({
        name: 'write_file',
        input: { filePath: full, content },
        turnIndex: 1,
      })
    }
    return calls
  }
  catch {
    return []
  }
}

/**
 * Discovers the active local agent transcript (or sibling scratchpad scripts) and harvests all
 * data-source, SQL query, file-export, and filtering steps leading up to the current TinyPivot call.
 */
export function harvestLocalAgentTrace(options: {
  targetFile?: string
  datasetColumns?: string[]
  clientName?: string
  cwd?: string
  homeDir?: string
  env?: NodeJS.ProcessEnv
} = {}): HarvestedAgentWorkup {
  const cwd = options.cwd ?? process.cwd()
  const homeDir = options.homeDir ?? os.homedir()
  const env = options.env ?? process.env
  const client = (options.clientName ?? '').toLowerCase()
  const targetBase = options.targetFile ? shortBase(options.targetFile).toLowerCase() : undefined

  // 1) OpenCode SQLite DB when running under OpenCode
  if (client.includes('opencode')) {
    const ocCalls = readOpenCodeSqliteCalls(homeDir, env, options.targetFile)
    if (ocCalls.length > 0) {
      return extractAgentTraceFromCalls(ocCalls, {
        targetFile: options.targetFile,
        datasetColumns: options.datasetColumns,
        readFile: safeReadSmallScript,
        cwd,
      })
    }
  }

  // 2) JSONL transcript candidates (Claude Code, pi, Cursor, Codex)
  const candidates = resolveTranscriptCandidates({
    targetFile: options.targetFile,
    clientName: options.clientName,
    cwd,
    homeDir,
    env,
  })

  let chosenLines: string[] | undefined
  let fallbackLines: string[] | undefined
  for (const file of candidates) {
    const { lines, rawTail } = readTailLines(file)
    if (lines.length === 0)
      continue
    if (!fallbackLines)
      fallbackLines = lines
    if (!targetBase || rawTail.toLowerCase().includes(targetBase)) {
      chosenLines = lines
      break
    }
  }

  const linesToParse = chosenLines ?? (!targetBase ? fallbackLines : undefined)
  if (linesToParse) {
    const calls = parseGenericJsonlTranscript(linesToParse)
    const harvested = extractAgentTraceFromCalls(calls, {
      targetFile: options.targetFile,
      datasetColumns: options.datasetColumns,
      readFile: safeReadSmallScript,
      cwd,
    })
    if (harvested.items.length > 0)
      return harvested
  }

  // 3) Fallback: OpenCode SQLite DB when client name was generic/unset
  if (!client.includes('opencode')) {
    const ocCalls = readOpenCodeSqliteCalls(homeDir, env, options.targetFile)
    if (ocCalls.length > 0) {
      const harvested = extractAgentTraceFromCalls(ocCalls, {
        targetFile: options.targetFile,
        datasetColumns: options.datasetColumns,
        readFile: safeReadSmallScript,
        cwd,
      })
      if (harvested.items.length > 0)
        return harvested
    }
  }

  // 4) Fallback: sibling `.sql` / `.py` workup scripts in the same folder as `targetFile`
  if (options.targetFile) {
    const siblingCalls = harvestSiblingWorkupScripts(options.targetFile)
    if (siblingCalls.length > 0) {
      return extractAgentTraceFromCalls(siblingCalls, {
        targetFile: options.targetFile,
        datasetColumns: options.datasetColumns,
        readFile: safeReadSmallScript,
        cwd,
      })
    }
  }

  return { items: [] }
}
