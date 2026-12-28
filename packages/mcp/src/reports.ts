import type { ChartConfig, DataGridViewMode, PivotConfig } from '@smallwebco/tinypivot-core'
import type { AuditWarning } from './audit.js'
import type { DuckDbRunner } from './duckdb.js'
import type { HistoryStore } from './history.js'
import type { OutputDigest } from './report-changes.js'
import type { ColumnSummary, RowFilter, StoredDataset } from './store.js'
import type { ReportChange, ReportFile, ReportOutput, ReportRunView, ReportSummary, TraceStep } from './studio-protocol.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { quoteLiteral } from './duckdb.js'
import { REPORTS_DIR } from './history.js'
import { extractSqlLineage } from './lineage.js'
import { compareDigests, digestOutput } from './report-changes.js'
import { inferColumns, readXlsxFile } from './store.js'

/**
 * Saved reports: an analysis kept as the steps that rebuild it, so it can run again on next
 * month's file. A report holds the file loads and SQL behind its charts and pivots, the files
 * they read, and for each run a digest of the numbers, which is what "what changed" compares.
 * Everything stays on this machine, next to the saved pulls.
 */

/** Reports a Free user can keep. Running them is never limited. */
export const FREE_REPORT_LIMIT = 1
/** Runs kept per report: two years of a monthly one. */
const MAX_RUNS = 24
const SAMPLE_ROWS = 1000
/** Files up to this size are compared by content; larger ones by size and time saved. */
const HASH_MAX_BYTES = 512 * 1024 * 1024
const DATA_FILE_RE = /\.(?:csv|tsv|parquet|json|jsonl|ndjson|xlsx)$/i

export interface ReportNode {
  datasetId: string
  name: string
  kind: 'file' | 'sql'
  /** `file`: the path it was loaded from, one of the report's inputs. */
  file?: string
  where?: RowFilter[]
  sheet?: string
  sql?: string
  /** `sql`: the engine to run it on (`duckdb`, `query_snowflake`…); left out when it should be worked out again. */
  connector?: string
  viewMode?: DataGridViewMode
  chartConfig?: Partial<ChartConfig>
  pivotConfig?: Partial<PivotConfig>
  why?: string
  output: boolean
}

type InputColumn = Pick<ColumnSummary, 'name' | 'type'>

/** A file the report reads. `path` is the original and stays fixed: runs map it to the file they used. */
export interface ReportInput extends ReportFile {
  sheet?: string
  columns: InputColumn[]
}

export interface RunInput extends ReportFile {
  /** The `path` of the input this file stands in for. */
  input: string
  /** Content hash, so running the same file twice is not taken for a new period. */
  stamp: string
}

export interface ReportRun {
  sessionId: string
  at: string
  inputs: RunInput[]
  digests: Record<string, OutputDigest>
  changes: ReportChange[]
  warnings: string[]
  /** The run `changes` compares with. */
  comparedWith?: string
}

export interface SavedReport {
  version: 1
  id: string
  name: string
  createdAt: string
  inputs: ReportInput[]
  nodes: ReportNode[]
  /** Oldest first; the first is the analysis the report was saved from. */
  runs: ReportRun[]
}

/** A problem the user can fix, worded for them. */
export class ReportError extends Error {}
/** Free already holds as many reports as it may. */
export class ReportLimitError extends ReportError {}

export class ReportStore {
  constructor(private readonly historyDir: string) {}

  private get dir(): string {
    return path.join(this.historyDir, REPORTS_DIR)
  }

  private file(id: string): string | undefined {
    return /^[\w-]+$/.test(id) ? path.join(this.dir, `${id}.json`) : undefined
  }

  /** Most recently run first. */
  list(): SavedReport[] {
    if (!fs.existsSync(this.dir))
      return []
    return fs.readdirSync(this.dir)
      .filter(name => name.endsWith('.json'))
      .flatMap((name) => {
        const report = this.get(name.slice(0, -'.json'.length))
        return report ? [report] : []
      })
      .sort((a, b) => b.runs.at(-1)!.at.localeCompare(a.runs.at(-1)!.at))
  }

  get(id: string): SavedReport | undefined {
    const file = this.file(id)
    if (!file || !fs.existsSync(file))
      return undefined
    try {
      const report = JSON.parse(fs.readFileSync(file, 'utf8')) as SavedReport
      return report.version === 1 && report.runs?.length ? report : undefined
    }
    catch {
      return undefined
    }
  }

  /** A report by id or by its name, in any case. */
  find(ref: string): SavedReport | undefined {
    const wanted = ref.trim().toLowerCase()
    return this.get(ref.trim()) ?? this.list().find(report => report.name.toLowerCase() === wanted)
  }

  write(report: SavedReport): void {
    fs.mkdirSync(this.dir, { recursive: true })
    const file = this.file(report.id)!
    const temporary = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`)
    fs.renameSync(temporary, file)
  }

  remove(id: string): boolean {
    const file = this.file(id)
    if (!file || !fs.existsSync(file))
      return false
    fs.rmSync(file)
    return true
  }
}

/** The report a session is a run of, with that run. */
export function findReportRun(reports: SavedReport[], sessionId: string): { report: SavedReport, run: ReportRun } | undefined {
  for (const report of reports) {
    const run = report.runs.find(entry => entry.sessionId === sessionId)
    if (run)
      return { report, run }
  }
  return undefined
}

export function summarizeReport(report: SavedReport): ReportSummary {
  const last = report.runs.at(-1)!
  return {
    id: report.id,
    name: report.name,
    outputs: report.nodes.filter(node => node.output).length,
    files: last.inputs.map(({ name, path: file }) => ({ name, path: file })),
    lastRunAt: last.at,
    lastSessionId: last.sessionId,
    runs: report.runs.length,
  }
}

export function viewReportRun(report: SavedReport, run: ReportRun): ReportRunView {
  const compared = report.runs.find(entry => entry.sessionId === run.comparedWith)
  const files = (inputs: RunInput[]) => inputs.map(({ name, path: file }) => ({ name, path: file }))
  return {
    reportId: report.id,
    name: report.name,
    at: run.at,
    files: files(run.inputs),
    ...(compared ? { comparedAt: compared.at, comparedFiles: files(compared.inputs) } : {}),
    changes: run.changes,
    warnings: run.warnings,
  }
}

interface SqlText {
  /** Where the quoted text starts and ends, quotes included. */
  start: number
  end: number
  quote: '\'' | '"'
  value: string
}

/** The quoted strings and names in SQL, skipping comments. */
function quotedParts(sql: string): SqlText[] {
  const parts: SqlText[] = []
  const pattern = /--[^\n]*|\/\*[\s\S]*?\*\/|'((?:[^']|'')*)'|"((?:[^"]|"")*)"/g
  for (const match of sql.matchAll(pattern)) {
    if (match[1] === undefined && match[2] === undefined)
      continue
    const quote = match[1] === undefined ? '"' as const : '\'' as const
    parts.push({ start: match.index, end: match.index + match[0].length, quote, value: (match[1] ?? match[2]).split(quote + quote).join(quote) })
  }
  return parts
}

function isLocalDataFile(value: string): boolean {
  return DATA_FILE_RE.test(value) && !value.includes('://')
}

/** The local data files SQL reads by path, made absolute. A string that only looks like a file name is left alone. */
export function sqlFiles(sql: string): string[] {
  const files = quotedParts(sql)
    .filter(part => isLocalDataFile(part.value))
    .map(part => path.resolve(part.value))
    .filter(file => /[*?[]/.test(file) || fs.existsSync(file))
  return [...new Set(files)]
}

/** Points SQL at other files: every quoted path that `replacement` knows is swapped, in place. */
export function rewriteSqlFiles(sql: string, replacement: (file: string) => string | undefined): string {
  let out = ''
  let from = 0
  for (const part of quotedParts(sql)) {
    const next = isLocalDataFile(part.value) ? replacement(path.resolve(part.value)) : undefined
    if (next === undefined)
      continue
    out += sql.slice(from, part.start) + (part.quote === '"' ? `"${next.replace(/"/g, '""')}"` : quoteLiteral(next))
    from = part.end
  }
  return out + sql.slice(from)
}

/** Whether SQL reads a table by this name, as the table it names or anywhere as a bare word. */
function readsTable(sql: string, name: string): boolean {
  const wanted = name.toLowerCase()
  if (extractSqlLineage(sql).sources.some(source => source.replace(/^["'`]|["'`]$/g, '').toLowerCase() === wanted))
    return true
  let bare = sql
  for (const part of quotedParts(sql).reverse())
    bare = bare.slice(0, part.start) + (part.quote === '"' ? ` ${part.value} ` : ' ') + bare.slice(part.end)
  return new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`, 'i').test(bare.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' '))
}

const VIEW_STEPS = new Set(['configure_chart', 'configure_pivot', 'profile'])

/**
 * The steps of a session as a report would rebuild them: each table once, as it was last defined
 * and shown. `unsupported` names the tables that came from rows in the chat, which no file or
 * query can bring back.
 */
export function planReport(steps: TraceStep[]): { nodes: ReportNode[], unsupported: Map<string, string> } {
  const nodes = new Map<string, ReportNode>()
  const unsupported = new Map<string, string>()
  for (const step of steps) {
    if (!step.datasetId || step.tool === 'reply' || step.tool === 'note')
      continue
    const id = step.datasetId
    const view = {
      viewMode: step.viewMode,
      chartConfig: step.chartConfig,
      pivotConfig: step.pivotConfig,
    }
    const known = nodes.get(id)
    if (VIEW_STEPS.has(step.tool)) {
      if (known && step.tool !== 'profile')
        Object.assign(known, view)
      continue
    }
    const base = { datasetId: id, name: step.datasetName ?? id, why: step.why, output: false, ...view }
    const loadedRows = step.tool === 'load_data' || step.tool === 'open_tinypivot' || step.tool === 'analyze'
    if (step.file) {
      nodes.set(id, { ...base, kind: 'file', file: path.resolve(step.file), where: step.where, sheet: step.sheet })
      unsupported.delete(id)
    }
    else if (step.sql && !loadedRows) {
      const connector = step.tool === 'query' ? 'duckdb' : step.tool.startsWith('query_') ? step.tool : undefined
      nodes.set(id, { ...base, kind: 'sql', sql: step.sql, connector })
      unsupported.delete(id)
    }
    else if (!known) {
      unsupported.set(id, base.name)
    }
  }

  // A table that could not be rebuilt takes the ones built on it with it.
  for (const node of nodes.values()) {
    if (node.kind === 'sql' && [...unsupported.keys()].some(id => readsTable(node.sql!, id))) {
      nodes.delete(node.datasetId)
      unsupported.set(node.datasetId, node.name)
    }
  }

  const all = [...nodes.values()]
  const feeds = (node: ReportNode) => all.some(other => other !== node && other.kind === 'sql'
    && (readsTable(other.sql!, node.datasetId) || (node.kind === 'file' && sqlFiles(other.sql!).includes(node.file!))))
  for (const node of all)
    node.output = node.kind === 'sql' ? node.viewMode !== 'grid' || !feeds(node) : !feeds(node)
  return { nodes: all, unsupported }
}

function describeNode(node: ReportNode): string {
  const chart = node.chartConfig
  if (node.viewMode === 'chart' && chart?.xAxis && chart.yAxis)
    return `${chart.type ?? 'bar'} chart`
  return node.viewMode === 'pivot' ? 'pivot' : 'table'
}

export function reportableOutputs(steps: TraceStep[]): ReportOutput[] {
  return planReport(steps).nodes.filter(node => node.output).map(node => ({ datasetId: node.datasetId, name: node.name, view: describeNode(node) }))
}

/** Keeps the chosen outputs and the steps they are built from. */
function chooseOutputs(nodes: ReportNode[], chosen: string[]): ReportNode[] {
  const missing = chosen.filter(id => !nodes.some(node => node.datasetId === id))
  if (missing.length > 0)
    throw new ReportError(`Not something this report can rebuild: ${missing.join(', ')}. It can hold: ${nodes.map(node => node.datasetId).join(', ')}.`)
  const keep = new Set(chosen)
  for (const id of keep) {
    const node = nodes.find(entry => entry.datasetId === id)!
    if (node.kind !== 'sql')
      continue
    for (const other of nodes) {
      if (other !== node && readsTable(node.sql!, other.datasetId))
        keep.add(other.datasetId)
    }
  }
  return nodes.filter(node => keep.has(node.datasetId)).map(node => ({ ...node, output: chosen.includes(node.datasetId) }))
}

async function readColumns(file: string, duck: DuckDbRunner, sheet?: string): Promise<InputColumn[]> {
  const rows = /\.xlsx$/i.test(file)
    ? (await readXlsxFile(file, sheet)).rows.slice(0, SAMPLE_ROWS)
    : (await duck.run(`SELECT * FROM ${quoteLiteral(file)} LIMIT ${SAMPLE_ROWS}`, [], SAMPLE_ROWS)).rows
  return inferColumns(rows).map(({ name, type }) => ({ name, type }))
}

function stampFile(file: string): string {
  try {
    const stat = fs.statSync(file)
    if (stat.size > HASH_MAX_BYTES)
      return `${stat.size}:${stat.mtimeMs}`
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16)
  }
  catch {
    // A pattern over several files has no single file to stamp.
    return ''
  }
}

const runInput = (input: string, file: ReportFile): RunInput => ({ input, name: file.name, path: file.path, stamp: stampFile(file.path) })

function digestNode(node: ReportNode, dataset: StoredDataset, hash: string): OutputDigest {
  return digestOutput({ rows: dataset.rows, hash, viewMode: node.viewMode, chartConfig: node.chartConfig, pivotConfig: node.pivotConfig, sql: node.sql })
}

/** What a report needs from the Studio whose session it is saved from or runs beside. */
export interface ReportHost {
  readonly sessionId: string
  readonly history: HistoryStore
  readonly duck: DuckDbRunner
  recentSteps: () => TraceStep[]
  getStepDataset: (stepId: string) => Promise<{ dataset: StoredDataset }>
}

function requireHistory(history: HistoryStore): void {
  if (!history.enabled)
    throw new ReportError('Saved reports are kept with TinyPivot\'s history, which is off (TINYPIVOT_HISTORY=0).')
}

/** Saves the session as a report. Its first run is the session itself, so the next one has something to compare with. */
export async function saveReport(
  host: ReportHost,
  options: { name: string, datasets?: string[], maxReports?: number },
): Promise<SavedReport> {
  requireHistory(host.history)
  const name = options.name.trim().slice(0, 120)
  if (!name)
    throw new ReportError('Give the report a name.')
  const store = new ReportStore(host.history.dir)
  const existing = store.list()
  if (existing.some(report => report.name.toLowerCase() === name.toLowerCase()))
    throw new ReportError(`There is already a report called "${name}". Pick another name, or delete that one in the Studio first.`)
  if (options.maxReports !== undefined && existing.length >= options.maxReports)
    throw new ReportLimitError(`Free keeps ${options.maxReports} saved report${options.maxReports === 1 ? '' : 's'}, and you can run it as often as you like. Pro keeps as many as you want.`)

  const steps = host.recentSteps()
  const plan = planReport(steps)
  if (plan.nodes.length === 0) {
    throw new ReportError(plan.unsupported.size > 0
      ? 'This analysis came from rows in the chat, so there is no file or query to run again. Load the data from a file, or query it, then save the report.'
      : 'There is nothing to save yet. Load a file or run a query first.')
  }
  const nodes = chooseOutputs(plan.nodes, options.datasets?.length ? options.datasets : plan.nodes.filter(node => node.output).map(node => node.datasetId))

  const inputs = new Map<string, ReportInput>()
  for (const node of nodes) {
    const files = node.kind === 'file' ? [node.file!] : node.connector && node.connector !== 'duckdb' ? [] : sqlFiles(node.sql!)
    for (const file of files) {
      if (inputs.has(file))
        continue
      const columns = await readColumns(file, host.duck, node.sheet).catch(() => {
        throw new ReportError(`Could not read ${file}, which this analysis used. Put it back, then save the report.`)
      })
      inputs.set(file, { path: file, name: path.basename(file), columns, ...(node.sheet ? { sheet: node.sheet } : {}) })
    }
  }

  const digests: Record<string, OutputDigest> = {}
  for (const node of nodes.filter(entry => entry.output)) {
    const step = steps.filter(entry => entry.datasetId === node.datasetId && entry.fingerprint).at(-1)!
    const { dataset } = await host.getStepDataset(step.id)
    digests[node.datasetId] = digestNode(node, dataset, step.fingerprint!.hash)
  }

  const now = new Date().toISOString()
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'report'
  const report: SavedReport = {
    version: 1,
    id: `${slug}-${crypto.randomBytes(3).toString('hex')}`,
    name,
    createdAt: now,
    inputs: [...inputs.values()],
    nodes,
    runs: [{
      sessionId: host.sessionId,
      at: now,
      inputs: [...inputs.values()].map(input => runInput(input.path, input)),
      digests,
      changes: [],
      warnings: [],
    }],
  }
  store.write(report)
  return report
}

/** A file name without its dates and numbers: `sales_2026-12.csv` and `sales_2026-11.csv` are the same thing a month apart. */
function nameStem(name: string): string {
  return name.toLowerCase().replace(/\.[^.]+$/, '').replace(/\d+/g, '').replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/g, '').replace(/[^a-z]+/g, ' ').trim()
}

/** Decides which of the report's files each new file replaces, by its columns and then its name. */
export function matchFiles(inputs: ReportInput[], files: Array<ReportFile & { columns: InputColumn[] }>): Map<string, ReportFile> {
  if (files.length > inputs.length)
    throw new ReportError(`This report reads ${inputs.length} file${inputs.length === 1 ? '' : 's'}, but ${files.length} were given.`)
  const matched = new Map<string, ReportFile>()
  if (inputs.length === 1 && files.length === 1)
    return matched.set(inputs[0].path, files[0])

  for (const file of files) {
    const names = new Set(file.columns.map(column => column.name.toLowerCase()))
    const scored = inputs.map((input) => {
      const shared = input.columns.filter(column => names.has(column.name.toLowerCase())).length
      const overlap = shared / Math.max(1, new Set([...names, ...input.columns.map(column => column.name.toLowerCase())]).size)
      return { input, overlap, score: overlap + (nameStem(input.name) === nameStem(file.name) ? 0.5 : 0) }
    }).sort((a, b) => b.score - a.score)
    const [best, second] = scored
    const wants = inputs.map(input => input.name).join(', ')
    if (best.overlap < 0.3)
      throw new ReportError(`${file.name} does not look like any file this report reads (${wants}).`)
    if (second && best.score - second.score < 0.05)
      throw new ReportError(`${file.name} could replace ${best.input.name} or ${second.input.name}. Name it like the one it replaces.`)
    if (matched.has(best.input.path))
      throw new ReportError(`${matched.get(best.input.path)!.name} and ${file.name} both look like ${best.input.name}. Give one of them.`)
    matched.set(best.input.path, file)
  }
  return matched
}

/** The names a report uses from its files: any column its SQL, filters or charts mention. */
function usesColumn(nodes: ReportNode[], input: ReportInput, column: string): boolean {
  return nodes.some((node) => {
    if (node.kind === 'sql')
      return readsTable(node.sql!, column)
    if (node.file !== input.path)
      return false
    const fields = [
      ...(node.where ?? []).map(filter => filter.field),
      ...(node.output && node.viewMode === 'pivot' ? [...(node.pivotConfig?.rowFields ?? []), ...(node.pivotConfig?.columnFields ?? []), ...(node.pivotConfig?.valueFields ?? []).map(value => value.field)] : []),
      ...(node.output && node.viewMode === 'chart' ? [node.chartConfig?.xAxis?.field, node.chartConfig?.yAxis?.field, node.chartConfig?.seriesField?.field] : []),
    ]
    return fields.includes(column)
  })
}

/** Stops a run whose file lacks a column the report needs, and notes columns whose type changed. */
function checkColumns(nodes: ReportNode[], input: ReportInput, file: ReportFile, columns: InputColumn[]): string[] {
  const now = new Map(columns.map(column => [column.name.toLowerCase(), column]))
  const missing = input.columns.filter(column => !now.has(column.name.toLowerCase()) && usesColumn(nodes, input, column.name))
  if (missing.length > 0)
    throw new ReportError(`${file.name} is missing ${missing.length === 1 ? 'a column' : 'columns'} this report uses: ${missing.map(column => column.name).join(', ')}. It has: ${columns.map(column => column.name).join(', ')}.`)
  return input.columns.flatMap((column) => {
    const type = now.get(column.name.toLowerCase())?.type
    if (!type || type === column.type || type === 'null' || column.type === 'null' || !usesColumn(nodes, input, column.name))
      return []
    return [`${column.name} was read as a ${column.type} before and is a ${type} in ${file.name}. Check the totals that use it.`]
  })
}

const FIXED_DATE_RE = /\b(?:19|20)\d{2}-(?:0[1-9]|1[0-2])(?:-\d{2})?\b/
const TITLE_DATE_RE = /\b(?:19|20)\d{2}\b/

/**
 * Dates written into the report, which stay put while the data moves on. A date that only sets
 * where the data starts (`>= '2026-01-01'`) keeps working, so it is not mentioned.
 */
export function fixedDates(node: ReportNode): string[] {
  const dates = (node.where ?? []).flatMap(filter => filter.equals.map(String).filter(value => FIXED_DATE_RE.test(value)))
  const sql = node.sql ?? ''
  for (const part of quotedParts(sql)) {
    if (part.quote !== '\'' || isLocalDataFile(part.value) || !FIXED_DATE_RE.test(part.value))
      continue
    const before = sql.slice(0, part.start).replace(/\b(?:DATE|TIMESTAMP)\s*$/i, '').trimEnd()
    if (!/(?:>=?|\bBETWEEN)$/i.test(before))
      dates.push(part.value)
  }
  return [...new Set(dates)]
}

/** The run to compare with: the latest on other data. The same file twice is still compared with the period before. */
export function baselineRun(runs: ReportRun[], inputs: RunInput[]): ReportRun {
  const stamps = (entry: RunInput[]) => entry.map(input => `${input.input}:${input.stamp}`).sort().join('|')
  const now = stamps(inputs)
  return (inputs.length > 0 && runs.filter(run => stamps(run.inputs) !== now).at(-1)) || runs.at(-1)!
}

/** The isolated session a run is built in. */
export interface ReportRunner extends ReportHost {
  runReportNode: (node: ReportNode, options: { ask: string }) => Promise<StoredDataset>
  adoptFile: (file: ReportFile) => ReportFile
  discard: () => void
  audit: (dataset: StoredDataset, sql: string, deep: boolean) => Promise<AuditWarning[]>
}

export interface ReportRunResult {
  report: SavedReport
  run: ReportRun
  view: ReportRunView
  outputs: StoredDataset[]
}

/** Runs a report again, on new files where they are given and the last run's otherwise, and says what changed. */
export async function runReport(
  history: HistoryStore,
  reportId: string,
  options: { files?: Array<Omit<ReportFile, 'name'> & { name?: string }>, deepAudit?: boolean, createRunner: () => ReportRunner },
): Promise<ReportRunResult> {
  requireHistory(history)
  const store = new ReportStore(history.dir)
  const report = store.find(reportId)
  if (!report) {
    const names = store.list().map(entry => `"${entry.name}"`).join(', ')
    throw new ReportError(names ? `No saved report "${reportId}". Saved reports: ${names}.` : 'No reports are saved yet.')
  }
  const runner = options.createRunner()
  try {
    const given: Array<ReportFile & { columns: InputColumn[] }> = []
    for (const file of options.files ?? []) {
      const resolved = path.resolve(file.path)
      const name = file.name ?? path.basename(resolved)
      if (!DATA_FILE_RE.test(resolved))
        throw new ReportError(`${name} is not a data file. Give a CSV, TSV, JSON, JSONL, Parquet or Excel (.xlsx) file.`)
      const columns = await readColumns(resolved, runner.duck).catch((error) => {
        throw new ReportError(`Could not read ${name}: ${error instanceof Error ? error.message : String(error)}`)
      })
      given.push({ ...runner.adoptFile({ path: resolved, name }), columns })
    }
    const replaced = matchFiles(report.inputs, given)

    const warnings: string[] = []
    const inputs: RunInput[] = []
    for (const input of report.inputs) {
      const last = report.runs.at(-1)!.inputs.find(entry => entry.input === input.path)
      const file = replaced.get(input.path) ?? last ?? input
      const columns = await readColumns(file.path, runner.duck, input.sheet)
        // A new workbook often names its sheet after the month.
        .catch(() => readColumns(file.path, runner.duck))
        .catch(() => {
          throw new ReportError(`${file.name} is gone or cannot be read (${file.path}). Run the report with a new file.`)
        })
      warnings.push(...checkColumns(report.nodes, input, file, columns))
      inputs.push(runInput(input.path, file))
    }

    const fileFor = new Map(inputs.map(input => [input.input, input]))
    const digests: Record<string, OutputDigest> = {}
    const outputs: StoredDataset[] = []
    for (const node of report.nodes) {
      const file = node.file ? fileFor.get(node.file) : undefined
      const original = report.inputs.find(input => input.path === node.file)
      const sql = node.sql && rewriteSqlFiles(node.sql, from => fileFor.get(from)?.path)
      const next: ReportNode = {
        ...node,
        ...(file ? { file: file.path } : {}),
        ...(file && original ? { name: node.name.replace(path.basename(original.path), file.name).replace(original.name, file.name) } : {}),
        ...(sql ? { sql } : {}),
      }
      const dataset = await runner.runReportNode(next, { ask: report.name }).catch((error) => {
        throw new ReportError(`"${node.name}" could not run: ${error instanceof Error ? error.message : String(error)}`)
      })
      if (sql && (node.connector ?? 'duckdb') === 'duckdb') {
        const found = await runner.audit(dataset, sql, options.deepAudit === true).catch(() => [])
        warnings.push(...found.map(warning => `${node.name}: ${warning.title}. ${warning.detail}`))
      }
      const fixed = fixedDates(node)
      if (fixed.length > 0)
        warnings.push(`${node.name} only looks at fixed dates (${fixed.join(', ')}), so newer data may be left out.`)
      if (!node.output)
        continue
      const title = node.chartConfig?.options?.title
      if (title && TITLE_DATE_RE.test(title))
        warnings.push(`The title "${title}" has a date in it that was not updated.`)
      const step = runner.recentSteps().at(-1)!
      digests[node.datasetId] = digestNode(next, dataset, step.fingerprint!.hash)
      outputs.push(dataset)
    }

    const baseline = baselineRun(report.runs, inputs)
    const run: ReportRun = {
      sessionId: runner.sessionId,
      at: new Date().toISOString(),
      inputs,
      digests,
      changes: outputs.map(dataset => ({ datasetId: dataset.id, name: dataset.name, ...compareDigests(baseline.digests[dataset.id], digests[dataset.id]) })),
      warnings: [...new Set(warnings)],
      comparedWith: baseline.sessionId,
    }
    // Read again before writing: the run took time, and another may have finished meanwhile.
    const current = store.get(report.id)
    if (!current)
      throw new ReportError('The report was deleted while it ran.')
    current.runs = [...current.runs, run].slice(-MAX_RUNS)
    store.write(current)
    return { report: current, run, view: viewReportRun(current, run), outputs }
  }
  catch (error) {
    runner.discard()
    throw error
  }
}

/** A run as the agent reads it. */
export function formatReportRun(view: ReportRunView): string {
  const files = view.files.map(file => file.name).join(', ')
  const lines = [
    `**${view.name}**${files ? ` on ${files}` : ''}${view.comparedAt ? `, compared with ${view.comparedFiles?.map(file => file.name).join(', ') || 'the run'} from ${view.comparedAt.slice(0, 10)}` : ''}`,
    '',
    '**What changed**',
    ...view.changes.flatMap(change => [`- **${change.name}**: ${change.headline}`, ...change.details.map(detail => `  - ${detail}`)]),
  ]
  if (view.warnings.length > 0)
    lines.push('', '**Check before you share it**', ...view.warnings.map(warning => `- ${warning}`))
  return lines.join('\n')
}

export function formatReportList(reports: ReportSummary[]): string {
  if (reports.length === 0)
    return 'No reports are saved yet. After an analysis, call report(action="save", name="…").'
  return ['Saved reports:', ...reports.map(report =>
    `- **${report.name}** · ${report.outputs} output${report.outputs === 1 ? '' : 's'} · last run ${report.lastRunAt.slice(0, 10)}${report.files.length ? ` on ${report.files.map(file => file.name).join(', ')}` : ' from the warehouse'}`)].join('\n')
}
