import type { ChartConfig, ChartThemePreset, DataGridViewMode, PivotConfig, XlsxInspectResult, XlsxSampleRow, XlsxSheetSummary } from '@smallwebco/tinypivot-core'
import type { ModelPricing, ModelSource } from './pricing.js'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  CHART_THEME_IDS,
  coerceReadCell,
  detectXlsxHeaderFromRows,
  extractReadmeLines,
  inferChartValueFormat,
  inspectXlsxBuffer,
  isReadmeSheetName,
  readXlsxBuffer,
  resolveExcelJS,
} from '@smallwebco/tinypivot-core'
import { DEFAULT_MODEL_PRICING, detectModelFromEnv, resolveModelPricing, tokensToUsd } from './pricing.js'

const VALID_VISUAL_THEMES = new Set<ChartThemePreset>(CHART_THEME_IDS)

function parseVisualTheme(raw?: string): ChartThemePreset {
  const lower = raw?.trim().toLowerCase() as ChartThemePreset | undefined
  return lower && VALID_VISUAL_THEMES.has(lower) ? lower : 'code'
}

export function getPreferencesPath(): string {
  const base = process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config')
  return path.join(base, 'tinypivot', 'preferences.json')
}

export function loadSavedVisualTheme(): ChartThemePreset | undefined {
  try {
    const raw = fsSync.readFileSync(getPreferencesPath(), 'utf8')
    const parsed = JSON.parse(raw) as { visualTheme?: string }
    const lower = parsed.visualTheme?.trim().toLowerCase() as ChartThemePreset | undefined
    return lower && VALID_VISUAL_THEMES.has(lower) ? lower : undefined
  }
  catch {
    return undefined
  }
}

function mergePreferences(patch: Record<string, unknown>): boolean {
  try {
    const prefPath = getPreferencesPath()
    fsSync.mkdirSync(path.dirname(prefPath), { recursive: true })
    let existing: Record<string, unknown> = {}
    try {
      existing = JSON.parse(fsSync.readFileSync(prefPath, 'utf8')) as Record<string, unknown>
    }
    catch {}
    fsSync.writeFileSync(prefPath, `${JSON.stringify({ ...existing, ...patch }, null, 2)}\n`, 'utf8')
    return true
  }
  catch {
    return false
  }
}

/** Saves the theme for every TinyPivot process on the machine. Returns false when the file cannot be written. */
export function saveVisualThemePreference(theme: ChartThemePreset): boolean {
  return mergePreferences({ visualTheme: theme })
}

export function hasPromptedForUpdates(): boolean {
  try {
    const raw = fsSync.readFileSync(getPreferencesPath(), 'utf8')
    const parsed = JSON.parse(raw) as { updatesPrompted?: unknown }
    return parsed.updatesPrompted === true
  }
  catch {
    return false
  }
}

/** Records that this machine has already seen the optional release-updates prompt. Never stores an email. */
export function markUpdatesPrompted(): boolean {
  return mergePreferences({ updatesPrompted: true })
}

export const FREE_DEEP_AUDIT_PREVIEW_LIMIT = 3

/**
 * Tracks how many full Pro Guard deep-audit previews this machine has consumed on Free tier.
 * In unit tests (`VITEST`), falls back to an override env var (`TINYPIVOT_FREE_PREVIEWS_USED`)
 * or 0 without writing to the user's real `~/.config/tinypivot/preferences.json`.
 */
export function getFreeDeepAuditPreviewsUsed(): number {
  const envOverride = process.env.TINYPIVOT_FREE_PREVIEWS_USED?.trim()
  if (envOverride !== undefined && envOverride !== '') {
    const n = Number.parseInt(envOverride, 10)
    return Number.isFinite(n) && n >= 0 ? n : 0
  }
  if (process.env.VITEST)
    return 0
  try {
    const raw = fsSync.readFileSync(getPreferencesPath(), 'utf8')
    const parsed = JSON.parse(raw) as { freeDeepAuditPreviewsUsed?: unknown }
    const n = typeof parsed.freeDeepAuditPreviewsUsed === 'number' ? parsed.freeDeepAuditPreviewsUsed : 0
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0
  }
  catch {
    return 0
  }
}

export function consumeFreeDeepAuditPreview(
  limit = FREE_DEEP_AUDIT_PREVIEW_LIMIT,
): { allowed: boolean, used: number, limit: number } {
  const current = getFreeDeepAuditPreviewsUsed()
  if (current >= limit)
    return { allowed: false, used: limit, limit }
  const next = current + 1
  if (process.env.VITEST) {
    process.env.TINYPIVOT_FREE_PREVIEWS_USED = String(next)
  }
  else {
    mergePreferences({ freeDeepAuditPreviewsUsed: next })
  }
  return { allowed: true, used: next, limit }
}

export function loadSavedStudioLayout(): Record<string, unknown> | undefined {
  try {
    const raw = fsSync.readFileSync(getPreferencesPath(), 'utf8')
    const parsed = JSON.parse(raw) as { studioLayout?: unknown }
    if (parsed.studioLayout && typeof parsed.studioLayout === 'object' && !Array.isArray(parsed.studioLayout))
      return parsed.studioLayout as Record<string, unknown>
    return undefined
  }
  catch {
    return undefined
  }
}

/** Saves (or clears when null) the user's Studio workspace layout across localhost ports and sessions. */
export function saveStudioLayoutPreference(layout: Record<string, unknown> | null): boolean {
  try {
    const prefPath = getPreferencesPath()
    fsSync.mkdirSync(path.dirname(prefPath), { recursive: true })
    let existing: Record<string, unknown> = {}
    try {
      existing = JSON.parse(fsSync.readFileSync(prefPath, 'utf8')) as Record<string, unknown>
    }
    catch {}
    if (layout === null)
      delete existing.studioLayout
    else
      existing.studioLayout = layout
    fsSync.writeFileSync(prefPath, `${JSON.stringify(existing, null, 2)}\n`, 'utf8')
    return true
  }
  catch {
    return false
  }
}

export function getSavingsPath(): string {
  const base = process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config')
  return path.join(base, 'tinypivot', 'savings.json')
}

export function loadSavedModel(): string | undefined {
  try {
    const raw = fsSync.readFileSync(getPreferencesPath(), 'utf8')
    const parsed = JSON.parse(raw) as { model?: string }
    return typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : undefined
  }
  catch {
    return undefined
  }
}

export function saveModelPreference(modelId: string): boolean {
  if (process.env.VITEST)
    return false
  return mergePreferences({ model: modelId })
}

export interface ModelSavingsSummary {
  name: string
  tokensSaved: number
  usdSaved: number
  turns: number
}

export interface LifetimeSavingsSnapshot {
  since: string
  turns: number
  localActions: number
  rowsAnalyzed: number
  tokensSaved: number
  usdSaved: number
  byModel: Record<string, ModelSavingsSummary>
}

function emptyLifetimeSavings(): LifetimeSavingsSnapshot {
  return {
    since: new Date().toISOString(),
    turns: 0,
    localActions: 0,
    rowsAnalyzed: 0,
    tokensSaved: 0,
    usdSaved: 0,
    byModel: {},
  }
}

export function loadLifetimeSavings(filePath = getSavingsPath()): LifetimeSavingsSnapshot {
  try {
    const raw = fsSync.readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<LifetimeSavingsSnapshot>
    return {
      since: typeof parsed.since === 'string' ? parsed.since : new Date().toISOString(),
      turns: typeof parsed.turns === 'number' && Number.isFinite(parsed.turns) ? parsed.turns : 0,
      localActions: typeof parsed.localActions === 'number' && Number.isFinite(parsed.localActions) ? parsed.localActions : 0,
      rowsAnalyzed: typeof parsed.rowsAnalyzed === 'number' && Number.isFinite(parsed.rowsAnalyzed) ? parsed.rowsAnalyzed : 0,
      tokensSaved: typeof parsed.tokensSaved === 'number' && Number.isFinite(parsed.tokensSaved) ? parsed.tokensSaved : 0,
      usdSaved: typeof parsed.usdSaved === 'number' && Number.isFinite(parsed.usdSaved) ? parsed.usdSaved : 0,
      byModel: parsed.byModel && typeof parsed.byModel === 'object' ? parsed.byModel : {},
    }
  }
  catch {
    return emptyLifetimeSavings()
  }
}

function saveLifetimeSavings(snapshot: LifetimeSavingsSnapshot, filePath: string): void {
  try {
    fsSync.mkdirSync(path.dirname(filePath), { recursive: true })
    fsSync.writeFileSync(filePath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
  }
  catch {
    // Best-effort local persistence
  }
}

export interface SessionSavingsSnapshot {
  model: ModelPricing
  modelSource: ModelSource
  turns: number
  localActions: number
  tokensSaved: number
  usdSaved: number
  lifetime: LifetimeSavingsSnapshot
}

export function formatSavingsReport(savings: SessionSavingsSnapshot): string {
  const fmtTok = (n: number) => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n)}`
  const fmtUsd = (u: number) => u < 0.01 ? `$${u.toFixed(4)}` : u < 10 ? `$${u.toFixed(2)}` : `$${Math.round(u).toLocaleString('en-US')}`
  const lt = savings.lifetime
  const lines = [
    `## TinyPivot Token & Cost Savings (${savings.model.name} @ $${savings.model.ratePerMillion.toFixed(2)}/1M in)`,
    `- **This session**: ~${fmtTok(savings.tokensSaved)} tokens saved (${fmtUsd(savings.usdSaved)}) across ${savings.turns} turn${savings.turns === 1 ? '' : 's'}${savings.localActions > 0 ? ` + ${savings.localActions} local 0-token explore${savings.localActions === 1 ? '' : 's'}` : ''}.`,
    `- **All-time (since ${lt.since.slice(0, 10)})**: ~${fmtTok(lt.tokensSaved)} tokens saved (${fmtUsd(lt.usdSaved)}) across ${lt.turns.toLocaleString('en-US')} turns, ${lt.localActions.toLocaleString('en-US')} local explores, and ${lt.rowsAnalyzed.toLocaleString('en-US')} rows analyzed.`,
  ]
  const models = Object.values(lt.byModel).sort((a, b) => b.tokensSaved - a.tokensSaved).slice(0, 6)
  if (models.length > 0) {
    lines.push(
      `- **By model**: ${models.map(m => `${m.name}: ~${fmtTok(m.tokensSaved)} tok (${fmtUsd(m.usdSaved)})`).join(' · ')}`,
    )
  }
  lines.push('_Estimate: the size of each dataset less TinyPivot\'s reply, counted once per session, plus a small amount for each chart or pivot changed in the view without asking the AI. All-time totals from v0.9.38 and earlier counted a dataset on every call._')
  return lines.join('\n')
}

export interface ColumnSummary {
  name: string
  type: 'number' | 'string' | 'boolean' | 'date' | 'null'
  sampleValues: string[]
  distinctCount: number
}

export const FREE_TIER_ROW_LIMIT = 2500
export const SAMPLE_DATASET_ID = 'sample_sales'
export const DEFAULT_SESSION_KEY = 'default'
const MAX_STORED_DATASETS = 24

export interface ProGuardAlert {
  count: number
  titles: string[]
  locked: boolean
  previewsUsed?: number
  previewsLimit?: number
}

export interface StoredDataset {
  id: string
  name: string
  source: string
  ingestionMode: 'direct' | 'inline'
  rawBytes: number
  estimatedDatasetTokens: number
  sourceTotalRows: number
  truncatedForFreeTier: boolean
  rows: Record<string, unknown>[]
  columns: ColumnSummary[]
  loadedAt: string
  viewMode: DataGridViewMode
  pivotConfig?: Partial<PivotConfig>
  chartConfig?: Partial<ChartConfig>
  /** Columns offered as dashboard filters above every view, when the user asked for them. */
  filterFields?: string[]
  /** Deep audit Pro Guard alert attached to the latest Free-tier query result. */
  proGuardAlert?: ProGuardAlert
}

/** How a dataset is shown: its view and dashboard filters, as every Studio and widget payload sends them. */
export function datasetView(ds: StoredDataset) {
  return {
    viewMode: ds.viewMode,
    pivotConfig: ds.pivotConfig ?? null,
    chartConfig: ds.chartConfig ?? null,
    filterFields: ds.filterFields ?? [],
    proGuardAlert: ds.proGuardAlert ?? null,
  }
}

export interface DatasetMetadata {
  id: string
  name: string
  source: string
  rowCount: number
  columns: ColumnSummary[]
  loadedAt: string
  viewMode: DataGridViewMode
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?/

function coerceCellValue(raw: string): unknown {
  const trimmed = raw.trim()
  if (trimmed === '')
    return null
  if (trimmed === 'true' || trimmed === 'TRUE')
    return true
  if (trimmed === 'false' || trimmed === 'FALSE')
    return false
  // Strip currency/commas only if clearly numeric like 1,234.56 or -42.5
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed)
    if (Number.isFinite(n))
      return n
  }
  return trimmed
}

/**
 * RFC-4180 compliant CSV/TSV parser supporting quoted fields and escaped quotes.
 */
export function parseDelimitedText(text: string, delimiter = ','): Record<string, unknown>[] {
  const rows: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let inQuotes = false

  // Strip UTF-8 BOM if present
  const input = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          currentField += '"'
          i++
        }
        else {
          inQuotes = false
        }
      }
      else {
        currentField += ch
      }
    }
    else if (ch === '"') {
      inQuotes = true
    }
    else if (ch === delimiter) {
      currentRow.push(currentField)
      currentField = ''
    }
    else if (ch === '\r') {
      if (input[i + 1] === '\n')
        i++
      currentRow.push(currentField)
      if (currentRow.some(cell => cell.trim() !== ''))
        rows.push(currentRow)
      currentRow = []
      currentField = ''
    }
    else if (ch === '\n') {
      currentRow.push(currentField)
      if (currentRow.some(cell => cell.trim() !== ''))
        rows.push(currentRow)
      currentRow = []
      currentField = ''
    }
    else {
      currentField += ch
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField)
    if (currentRow.some(cell => cell.trim() !== ''))
      rows.push(currentRow)
  }

  if (rows.length < 2)
    return []

  const headers = rows[0].map((h, idx) => h.trim() || `column_${idx + 1}`)
  const records: Record<string, unknown>[] = []

  for (let r = 1; r < rows.length; r++) {
    const values = rows[r]
    const record: Record<string, unknown> = {}
    for (let c = 0; c < headers.length; c++) {
      record[headers[c]] = c < values.length ? coerceCellValue(values[c]) : null
    }
    records.push(record)
  }

  return records
}

function flattenRow(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { value: input ?? null }
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (v === null || v === undefined || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = v ?? null
    }
    else if (v instanceof Date) {
      out[k] = v.toISOString().slice(0, 10)
    }
    else {
      out[k] = JSON.stringify(v)
    }
  }
  return out
}

/** Keeps rows whose `field` equals any of the listed values. */
export interface RowFilter {
  field: string
  equals: Array<string | number | boolean>
}

/**
 * Rows that satisfy every filter. Values are compared as text, so 2026 matches "2026":
 * CSV cells and the numbers a model passes do not always agree on type.
 */
export function filterRows(rows: Record<string, unknown>[], filters: RowFilter[]): Record<string, unknown>[] {
  const wanted = filters.map(filter => ({ field: filter.field, values: new Set(filter.equals.map(String)) }))
  return rows.filter(row => wanted.every(({ field, values }) => values.has(String(row[field]))))
}

/** `[{ field: 'year', equals: [2026] }]` → `year = 2026` */
export function describeFilters(filters: RowFilter[]): string {
  return filters.map(filter => `${filter.field} = ${filter.equals.join(' or ')}`).join(', ')
}

/** Distinct values are counted across every row, up to this many per column. */
export const DISTINCT_COUNT_CAP = 1000

/**
 * Counts over the whole dataset, not a sample: files are often sorted, so the first rows of a
 * date-ordered export hold a single year and month and would describe the column wrongly.
 */
function collectDistinct(rows: Record<string, unknown>[], name: string): Set<string> {
  const distinct = new Set<string>()
  for (const row of rows) {
    const val = row[name]
    if (val === null || val === undefined || val === '')
      continue
    distinct.add(String(val))
    if (distinct.size >= DISTINCT_COUNT_CAP)
      break
  }
  return distinct
}

export function inferColumns(rows: Record<string, unknown>[]): ColumnSummary[] {
  if (rows.length === 0)
    return []

  const keySet = new Set<string>()
  const sampleLimit = Math.min(rows.length, 500)
  for (let i = 0; i < sampleLimit; i++) {
    for (const k of Object.keys(rows[i])) {
      keySet.add(k)
    }
  }

  const summaries: ColumnSummary[] = []
  for (const name of keySet) {
    let numCount = 0
    let boolCount = 0
    let dateCount = 0
    let strCount = 0

    for (let i = 0; i < sampleLimit; i++) {
      const val = rows[i][name]
      if (val === null || val === undefined || val === '')
        continue
      if (typeof val === 'number') {
        numCount++
      }
      else if (typeof val === 'boolean') {
        boolCount++
      }
      else if (typeof val === 'string' && ISO_DATE_RE.test(val)) {
        dateCount++
      }
      else {
        strCount++
      }
    }

    const nonNull = numCount + boolCount + dateCount + strCount
    let type: ColumnSummary['type'] = 'null'
    if (nonNull > 0) {
      if (numCount / nonNull >= 0.85)
        type = 'number'
      else if (boolCount / nonNull >= 0.85)
        type = 'boolean'
      else if (dateCount / nonNull >= 0.85)
        type = 'date'
      else
        type = 'string'
    }

    const distinct = collectDistinct(rows, name)
    summaries.push({
      name,
      type,
      sampleValues: Array.from(distinct).slice(0, 5),
      distinctCount: distinct.size,
    })
  }

  return summaries
}

const PREFERRED_MEASURE_RE = /revenue|paid|sales|amount|profit|total|mrr|arr|cost|price|value|spend|margin|units|count|qty/i
/** Money outranks counts, so a file holding both opens on revenue rather than units. */
const MONEY_MEASURE_RE = /revenue|sales|amount|mrr|spend/i
/** Past this many dates, bars are too thin to read: draw a line. */
const MAX_TIME_BARS = 60
/** Past this many dates (raw timestamps, usually), a line is noise too: compare categories. */
const MAX_TIME_POINTS = 400
const PREFERRED_TIME_RE = /^month$|^quarter$|^year$|^week$|^date$|_date$|_month$|_at$/i
const ID_LIKE_RE = /^id$|_id$|^uuid$|^guid$|^hash$|^url$|^email$/i

/**
 * Derive smart default chart and pivot configurations from inferred columns
 * so every dataset immediately renders a meaningful visual answer AND has a
 * ready-to-explore pivot table one click away.
 */
export function suggestVisualConfigs(
  columns: ColumnSummary[],
  datasetName: string,
): {
  chartConfig?: Partial<ChartConfig>
  pivotConfig?: Partial<PivotConfig>
} {
  if (columns.length === 0)
    return {}

  const numericCols = columns.filter(c => c.type === 'number' && !ID_LIKE_RE.test(c.name))
  const nonNumericCols = columns.filter(c => c.type !== 'number' && !ID_LIKE_RE.test(c.name))
  const timeCol = nonNumericCols.find(c => c.type === 'date' || PREFERRED_TIME_RE.test(c.name))

  // Auto-detect OHLC stock datasets (date + open/high/low/close) and default to a Candlestick chart.
  const findNum = (names: string[]) => numericCols.find(c => names.includes(c.name.toLowerCase().trim()))
  const openCol = findNum(['open', 'open_price'])
  const highCol = findNum(['high', 'high_price'])
  const lowCol = findNum(['low', 'low_price'])
  const closeCol = findNum(['close', 'adj_close', 'adjusted_close', 'close_price'])
  const volumeCol = findNum(['volume', 'vol'])
  if (timeCol && openCol && highCol && lowCol && closeCol) {
    return {
      chartConfig: {
        type: 'candlestick',
        xAxis: { field: timeCol.name, role: 'temporal' },
        yAxis: { field: closeCol.name, role: 'measure', aggregation: 'avg' },
        openField: openCol.name,
        highField: highCol.name,
        lowField: lowCol.name,
        closeField: closeCol.name,
        ...(volumeCol ? { volumeField: volumeCol.name, sizeField: { field: volumeCol.name, role: 'measure', aggregation: 'sum' } } : {}),
        options: {
          title: `${datasetName} — Price & Volume`,
          showLegend: true,
          showGrid: true,
          showVolume: Boolean(volumeCol),
          startAtZero: false,
          sortOrder: 'data',
        },
      },
      pivotConfig: {
        rowFields: [timeCol.name],
        columnFields: [],
        valueFields: [
          { field: closeCol.name, aggregation: 'avg' },
          ...(volumeCol ? [{ field: volumeCol.name, aggregation: 'sum' as const }] : []),
        ],
        showRowTotals: true,
        showColumnTotals: false,
      },
    }
  }

  const measureCol = numericCols.find(c => MONEY_MEASURE_RE.test(c.name))
    ?? numericCols.find(c => PREFERRED_MEASURE_RE.test(c.name))
    ?? numericCols[0]

  const goodDimensions = nonNumericCols.filter(c => c.distinctCount >= 2 && c.distinctCount <= 25)
  const category = goodDimensions.find(c => c.name !== timeCol?.name)
  const manyDates = Boolean(timeCol && timeCol.distinctCount > MAX_TIME_BARS)
  const drawLine = manyDates && (timeCol!.distinctCount <= MAX_TIME_POINTS || !category)
  const xCol = (manyDates && !drawLine ? category : timeCol) ?? goodDimensions[0] ?? nonNumericCols[0]

  const seriesCol = drawLine
    ? undefined
    : goodDimensions.find(c => c.name !== xCol?.name && c.name !== timeCol?.name && c.distinctCount <= 10)

  if (!xCol || !measureCol)
    return {}

  const isRateMeasure = inferChartValueFormat(measureCol.name) === 'percent'
    || /(?:^|[\s_-])(?:avg|mean|median|score|rating|nps|index|arpu|aov|ltv|cac|roas|bps|yield)(?:$|[\s_-])/i.test(measureCol.name)
  const defaultAgg = isRateMeasure ? 'avg' : 'sum'
  const isStacked = Boolean(seriesCol) && !isRateMeasure
  const chartConfig: Partial<ChartConfig> = {
    type: drawLine ? 'line' : isStacked ? 'stackedBar' : 'bar',
    xAxis: { field: xCol.name, role: xCol.type === 'date' ? 'temporal' : 'dimension' },
    yAxis: { field: measureCol.name, role: 'measure', aggregation: defaultAgg },
    seriesField: seriesCol ? { field: seriesCol.name, role: 'dimension' } : undefined,
    options: {
      title: `${datasetName}: ${measureCol.name} by ${xCol.name}${seriesCol ? ` & ${seriesCol.name}` : ''}`,
      showLegend: true,
      showDataLabels: false,
      showGrid: true,
      stacked: isStacked,
    },
  }

  const pivotConfig: Partial<PivotConfig> = {
    // One row per date makes an endless pivot, so a line's pivot opens on categories.
    rowFields: [drawLine && category ? category.name : xCol.name],
    columnFields: seriesCol ? [seriesCol.name] : [],
    valueFields: [{ field: measureCol.name, aggregation: defaultAgg }],
    showRowTotals: true,
    showColumnTotals: true,
  }

  return { chartConfig, pivotConfig }
}

/**
 * Derive a matching ChartConfig from a PivotConfig so switching between Chart
 * and Pivot views stays synchronized.
 */
export function chartConfigFromPivot(
  pivotConfig: Partial<PivotConfig>,
  datasetName: string,
): Partial<ChartConfig> | undefined {
  const xField = pivotConfig.rowFields?.[0]
  const yField = pivotConfig.valueFields?.[0]
  if (!xField || !yField)
    return undefined
  const series = pivotConfig.columnFields?.[0]
  const supportedAgg = ['sum', 'avg', 'count', 'min', 'max'].includes(yField.aggregation)
    ? (yField.aggregation as 'sum' | 'avg' | 'count' | 'min' | 'max')
    : 'sum'
  const canStack = Boolean(series) && (supportedAgg === 'sum' || supportedAgg === 'count')

  return {
    type: canStack ? 'stackedBar' : 'bar',
    xAxis: { field: xField, role: 'dimension' },
    yAxis: { field: yField.field, role: 'measure', aggregation: supportedAgg },
    seriesField: series ? { field: series, role: 'dimension' } : undefined,
    options: {
      title: `${datasetName}: ${yField.field} by ${xField}${series ? ` & ${series}` : ''}`,
      showLegend: true,
      showDataLabels: false,
      showGrid: true,
      stacked: canStack,
    },
  }
}

/**
 * Deterministic built-in sample dataset so opening TinyPivot with `{}` immediately
 * shows realistic business data ready for pivoting, charts, and drill-through.
 */
export function generateSampleSalesData(count = 400): Record<string, unknown>[] {
  const regions = ['North', 'South', 'East', 'West']
  const categories = ['Enterprise', 'Growth', 'Starter', 'Services']
  const products = ['Cloud Core', 'Analytics Pro', 'Data Sync', 'AI Copilot', 'Support SLA']
  const reps = ['Alice', 'Bob', 'Carol', 'David', 'Eve', 'Frank']
  const channels = ['Self-Serve', 'Outbound', 'Partner', 'Marketplace']
  const quarters = ['Q1', 'Q2', 'Q3', 'Q4']

  let seed = 42
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }

  const rows: Record<string, unknown>[] = []
  for (let i = 1; i <= count; i++) {
    const region = regions[Math.floor(nextRand() * regions.length)]
    const category = categories[Math.floor(nextRand() * categories.length)]
    const product = products[Math.floor(nextRand() * products.length)]
    const rep = reps[Math.floor(nextRand() * reps.length)]
    const channel = channels[Math.floor(nextRand() * channels.length)]
    const month = Math.floor(nextRand() * 12)
    const day = Math.floor(nextRand() * 28) + 1
    const quarter = quarters[Math.floor(month / 3)]
    const date = `2026-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`

    const regionBoost = region === 'West' ? 1.3 : region === 'East' ? 1.15 : 0.95
    const catBoost = category === 'Enterprise' ? 3.2 : category === 'Growth' ? 1.6 : 0.7
    const units = Math.floor(nextRand() * 25) + 1
    const unitPrice = Math.round((120 + nextRand() * 380) * catBoost)
    const revenue = Math.round(units * unitPrice * regionBoost)
    const marginPct = Math.round((48 + nextRand() * 34) * 10) / 10
    const profit = Math.round(revenue * (marginPct / 100))

    rows.push({
      id: i,
      date,
      quarter,
      region,
      category,
      product,
      channel,
      rep,
      units,
      revenue,
      profit,
      margin_pct: marginPct,
    })
  }

  return rows
}

const XLSX_STREAM_THRESHOLD_BYTES = 5 * 1024 * 1024
const MAX_STREAM_INSPECT_SHEETS = 24
const STREAM_SAMPLE_ROWS = 20

/**
 * Inspect an XLSX file on disk. Small workbooks (<= 5 MB) load into memory for exact row counts
 * and bold-header detection; larger workbooks stream only the first 20 rows per sheet so 70 MB+
 * files profile in under a second without loading millions of cells into RAM.
 */
export async function inspectXlsxFile(filePath: string, sizeBytes?: number): Promise<XlsxInspectResult> {
  const bytes = sizeBytes ?? (await fs.stat(filePath)).size
  if (bytes <= XLSX_STREAM_THRESHOLD_BYTES) {
    const buf = await fs.readFile(filePath)
    return inspectXlsxBuffer(buf)
  }

  const ExcelJS = resolveExcelJS(await import('exceljs'))
  if (!ExcelJS) {
    const buf = await fs.readFile(filePath)
    return inspectXlsxBuffer(buf)
  }

  const reader = new ExcelJS.stream.xlsx.WorkbookReader(filePath, {
    entries: 'emit',
    sharedStrings: 'cache',
    hyperlinks: 'ignore',
    styles: 'ignore',
    worksheets: 'emit',
  })

  const sheetNames: string[] = []
  const sheets: XlsxSheetSummary[] = []
  try {
    for await (const ws of reader) {
      const wsName = (ws as unknown as { name?: string }).name ?? `Sheet${sheetNames.length + 1}`
      sheetNames.push(wsName)
      if (sheets.length >= MAX_STREAM_INSPECT_SHEETS)
        continue

      const samples: XlsxSampleRow[] = []
      let hitSampleCap = false
      for await (const row of ws) {
        const rawVals = Array.isArray(row.values) ? row.values.slice(1) : []
        samples.push({ rowNum: row.number || samples.length + 1, cells: rawVals.map(coerceReadCell) })
        if (samples.length >= STREAM_SAMPLE_ROWS) {
          hitSampleCap = true
          break
        }
      }
      const detected = detectXlsxHeaderFromRows(samples)
      const readmeLines = isReadmeSheetName(wsName) ? extractReadmeLines(samples) : undefined
      sheets.push({
        name: wsName,
        rowCount: Math.max(0, samples.length - detected.headerRow),
        ...(hitSampleCap ? { approxRows: true } : {}),
        headerRow: detected.headerRow,
        ...(detected.headerless ? { headerless: true } : {}),
        columns: detected.rawHeaders,
        notes: detected.notes,
        ...(readmeLines && readmeLines.length > 0 ? { readmeLines } : {}),
      })
    }
  }
  catch {
    // ExcelJS WorkbookReader can throw on ZIPs whose xl/workbook.xml appears after worksheets.
    const buf = await fs.readFile(filePath)
    return inspectXlsxBuffer(buf)
  }

  const first = sheets.find(s => !s.readmeLines?.length && (s.rowCount > 0 || s.columns.length > 0))
    ?? sheets.find(s => s.rowCount > 0 || s.columns.length > 0)
    ?? sheets[0]
  return {
    sheetNames,
    firstSheetName: first?.name ?? '',
    rowCount: first?.rowCount ?? 0,
    columns: first?.columns ?? [],
    headerRow: first?.headerRow ?? 1,
    notes: first?.notes ?? [],
    sheets,
  }
}

function rowRecordFromCells(headers: string[], cells: unknown[]): Record<string, unknown> | undefined {
  const record: Record<string, unknown> = {}
  let hasValue = false
  for (let i = 0; i < headers.length; i++) {
    const val = i < cells.length ? cells[i] : null
    if (val !== null && val !== '')
      hasValue = true
    record[headers[i]] = val
  }
  return hasValue ? record : undefined
}

function appendSampleRecords(
  samples: XlsxSampleRow[],
  headers: string[],
  headerRow: number,
  out: Record<string, unknown>[],
): void {
  if (headers.length === 0)
    return
  for (const s of samples) {
    if (s.rowNum <= headerRow)
      continue
    const rec = rowRecordFromCells(headers, s.cells)
    if (rec)
      out.push(rec)
  }
}

async function parseStreamingSheet(
  ws: AsyncIterable<{ number?: number, values?: unknown }>,
): Promise<{ rows: Record<string, unknown>[], headerRow: number, headerless: boolean, notes: string[] }> {
  const samples: XlsxSampleRow[] = []
  let headerRow = 1
  let headerless = false
  let notes: string[] = []
  let headers: string[] | undefined
  const rows: Record<string, unknown>[] = []

  for await (const row of ws) {
    const rowNum = row.number || samples.length + rows.length + 1
    const rawVals = Array.isArray(row.values) ? row.values.slice(1) : []
    const cells = rawVals.map(coerceReadCell)
    if (!headers) {
      samples.push({ rowNum, cells })
      if (samples.length === STREAM_SAMPLE_ROWS) {
        const detected = detectXlsxHeaderFromRows(samples)
        headerRow = detected.headerRow
        headers = detected.rawHeaders
        notes = detected.notes
        headerless = detected.headerless
        appendSampleRecords(samples, headers, headerRow, rows)
      }
      continue
    }
    if (rowNum > headerRow && headers.length > 0) {
      const rec = rowRecordFromCells(headers, cells)
      if (rec)
        rows.push(rec)
    }
  }

  if (!headers && samples.length > 0) {
    const detected = detectXlsxHeaderFromRows(samples)
    headerRow = detected.headerRow
    headers = detected.rawHeaders
    notes = detected.notes
    headerless = detected.headerless
    appendSampleRecords(samples, headers, headerRow, rows)
  }

  return { rows, headerRow, headerless, notes }
}

async function readXlsxFileStreaming(
  filePath: string,
  requestedSheet?: string,
): Promise<{ rows: Record<string, unknown>[], sheetName: string, sheetNames: string[], headerRow?: number, headerless?: boolean, notes?: string[] }> {
  const ExcelJS = resolveExcelJS(await import('exceljs'))
  if (!ExcelJS) {
    const buf = await fs.readFile(filePath)
    const parsed = await readXlsxBuffer(buf, requestedSheet)
    return {
      rows: parsed.rows.map(flattenRow),
      sheetName: parsed.sheetName,
      sheetNames: parsed.sheetNames,
      headerRow: parsed.headerRow,
      ...(parsed.headerless ? { headerless: true } : {}),
      notes: parsed.notes,
    }
  }

  const wanted = requestedSheet?.trim().toLowerCase()
  const reader = new ExcelJS.stream.xlsx.WorkbookReader(filePath, {
    entries: 'emit',
    sharedStrings: 'cache',
    hyperlinks: 'ignore',
    styles: 'ignore',
    worksheets: 'emit',
  })

  const sheetNames: string[] = []
  let matchedName = ''
  let result: { rows: Record<string, unknown>[], headerRow: number, headerless: boolean, notes: string[] } = {
    rows: [],
    headerRow: 1,
    headerless: false,
    notes: [],
  }

  try {
    for await (const ws of reader) {
      const wsName = (ws as unknown as { name?: string }).name ?? `Sheet${sheetNames.length + 1}`
      sheetNames.push(wsName)
      const isTarget = wanted ? wsName.toLowerCase() === wanted : !matchedName
      if (!isTarget)
        continue

      const parsed = await parseStreamingSheet(ws)
      if (wanted || parsed.rows.length > 0) {
        matchedName = wsName
        result = parsed
      }
    }
  }
  catch {
    // ExcelJS WorkbookReader can throw on ZIPs whose xl/workbook.xml appears after worksheets; fall back cleanly.
    const buf = await fs.readFile(filePath)
    const parsed = await readXlsxBuffer(buf, requestedSheet)
    return {
      rows: parsed.rows.map(flattenRow),
      sheetName: parsed.sheetName,
      sheetNames: parsed.sheetNames,
      headerRow: parsed.headerRow,
      ...(parsed.headerless ? { headerless: true } : {}),
      notes: parsed.notes,
    }
  }

  if (wanted && !matchedName)
    throw new Error(`Sheet "${requestedSheet}" not found. Available sheets: ${sheetNames.join(', ')}`)

  return {
    rows: result.rows,
    sheetName: matchedName || sheetNames[0] || '',
    sheetNames,
    headerRow: result.headerRow,
    ...(result.headerless ? { headerless: true } : {}),
    notes: result.notes,
  }
}

export async function readXlsxFile(
  filePath: string,
  requestedSheet?: string,
  options?: { streamThresholdBytes?: number },
): Promise<{ rows: Record<string, unknown>[], sheetName: string, sheetNames: string[], headerRow?: number, headerless?: boolean, notes?: string[] }> {
  const stat = await fs.stat(filePath)
  const threshold = options?.streamThresholdBytes ?? XLSX_STREAM_THRESHOLD_BYTES
  if (stat.size > threshold)
    return readXlsxFileStreaming(filePath, requestedSheet)

  const buf = await fs.readFile(filePath)
  const parsed = await readXlsxBuffer(buf, requestedSheet)
  return {
    rows: parsed.rows.map(flattenRow),
    sheetName: parsed.sheetName,
    sheetNames: parsed.sheetNames,
    headerRow: parsed.headerRow,
    ...(parsed.headerless ? { headerless: true } : {}),
    notes: parsed.notes,
  }
}

export class DatasetStore {
  private datasets = new Map<string, StoredDataset>()
  private sessionDatasetIds = new Map<string, string[]>()
  private sessionActiveId = new Map<string, string>()
  private activeId: string | null = null
  private activeModel: ModelPricing
  private modelSource: ModelSource
  private manualOverrideInSession = false

  /** TINYPIVOT_THEME pins this process's theme until the user picks one; otherwise the saved preference rules. */
  private pinnedTheme: ChartThemePreset | undefined = process.env.TINYPIVOT_THEME ? parseVisualTheme(process.env.TINYPIVOT_THEME) : undefined

  private sessionTurns = 0
  private sessionLocalActions = 0
  private sessionTokensSaved = 0
  /** Data already counted as saved in this session, so asking again about it adds nothing. */
  private readonly countedSavings = new Set<string>()
  private readonly savingsPath: string | null
  private lifetimeCache: LifetimeSavingsSnapshot
  private maxRowsPerDataset: number

  constructor(options: { maxRowsPerDataset?: number, savingsPath?: string | null } = {}) {
    const envModel = detectModelFromEnv()
    const savedModel = !envModel && !process.env.VITEST ? loadSavedModel() : undefined
    this.activeModel = resolveModelPricing(envModel ?? savedModel)
    this.modelSource = envModel ? 'env' : savedModel ? 'manual' : 'default'
    this.maxRowsPerDataset = options.maxRowsPerDataset ?? Number.POSITIVE_INFINITY
    this.savingsPath = options.savingsPath !== undefined
      ? options.savingsPath
      : (process.env.VITEST ? null : getSavingsPath())
    this.lifetimeCache = this.savingsPath ? loadLifetimeSavings(this.savingsPath) : emptyLifetimeSavings()
    this.register({
      id: SAMPLE_DATASET_ID,
      name: 'Sample SaaS Sales (2026)',
      source: 'built-in sample',
      rows: generateSampleSalesData(400),
      viewMode: 'chart',
      pivotConfig: {
        rowFields: ['region', 'category'],
        columnFields: ['quarter'],
        valueFields: [{ field: 'revenue', aggregation: 'sum' }],
        showRowTotals: true,
        showColumnTotals: true,
      },
      chartConfig: {
        type: 'stackedBar',
        xAxis: { field: 'quarter', role: 'dimension' },
        yAxis: { field: 'revenue', role: 'measure', aggregation: 'sum' },
        seriesField: { field: 'region', role: 'dimension' },
        options: {
          title: '2026 SaaS Revenue by Quarter & Region',
          showLegend: true,
          showDataLabels: false,
          showGrid: true,
          stacked: true,
        },
      },
    })
  }

  private normalizeSessionKey(sessionKey?: string): string {
    const trimmed = sessionKey?.trim()
    return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_SESSION_KEY
  }

  private touchLru(id: string, dataset: StoredDataset): void {
    this.datasets.delete(id)
    this.datasets.set(id, dataset)
  }

  private enforceLruCap(): void {
    while (this.datasets.size > MAX_STORED_DATASETS) {
      let evictId: string | undefined
      for (const candidateId of this.datasets.keys()) {
        if (candidateId !== SAMPLE_DATASET_ID) {
          evictId = candidateId
          break
        }
      }
      if (!evictId)
        break
      this.remove(evictId)
    }
  }

  /** Drops a dataset from every session; each session that showed it falls back to its newest other one. */
  remove(id: string): boolean {
    if (!this.datasets.delete(id))
      return false
    for (const [key, ids] of this.sessionDatasetIds.entries()) {
      const filtered = ids.filter(x => x !== id)
      if (filtered.length !== ids.length)
        this.sessionDatasetIds.set(key, filtered)
    }
    for (const [key, active] of this.sessionActiveId.entries()) {
      if (active === id) {
        const remaining = this.sessionDatasetIds.get(key) ?? []
        const next = remaining[remaining.length - 1]
        if (next)
          this.sessionActiveId.set(key, next)
        else
          this.sessionActiveId.delete(key)
      }
    }
    if (this.activeId === id)
      this.activeId = [...this.datasets.keys()].at(-1) ?? null
    return true
  }

  private slugify(name: string): string {
    const base = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'dataset'
    if (!this.datasets.has(base))
      return base
    let n = 2
    while (this.datasets.has(`${base}_${n}`)) n++
    return `${base}_${n}`
  }

  register(input: {
    id?: string
    name: string
    source: string
    ingestionMode?: 'direct' | 'inline'
    rows: Record<string, unknown>[]
    viewMode?: DataGridViewMode
    pivotConfig?: Partial<PivotConfig>
    chartConfig?: Partial<ChartConfig>
    sessionKey?: string
    keepExisting?: boolean
  }): StoredDataset {
    const id = input.id ?? this.slugify(input.name)
    const allNormalized = input.rows.map(flattenRow)
    const sourceTotalRows = allNormalized.length
    const truncatedForFreeTier = Number.isFinite(this.maxRowsPerDataset) && sourceTotalRows > this.maxRowsPerDataset
    const normalizedRows = truncatedForFreeTier
      ? allNormalized.slice(0, this.maxRowsPerDataset)
      : allNormalized
    const columns = inferColumns(normalizedRows)
    const suggested = suggestVisualConfigs(columns, input.name)
    const rawBytes = Buffer.byteLength(JSON.stringify(normalizedRows), 'utf8')
    const estimatedDatasetTokens = Math.max(0, Math.round(rawBytes / 4))

    const resolvedPivot = input.pivotConfig ?? suggested.pivotConfig
    const resolvedChart = input.chartConfig
      ?? (input.pivotConfig ? chartConfigFromPivot(input.pivotConfig, input.name) : undefined)
      ?? suggested.chartConfig
    const resolvedView: DataGridViewMode = input.viewMode ?? (resolvedChart ? 'chart' : 'grid')

    const dataset: StoredDataset = {
      id,
      name: input.name,
      source: input.source,
      ingestionMode: input.ingestionMode ?? 'direct',
      rawBytes,
      estimatedDatasetTokens,
      sourceTotalRows,
      truncatedForFreeTier,
      rows: normalizedRows,
      columns,
      loadedAt: new Date().toISOString(),
      viewMode: resolvedView,
      pivotConfig: resolvedPivot,
      chartConfig: resolvedChart,
    }
    this.touchLru(id, dataset)
    this.enforceLruCap()

    if (id !== SAMPLE_DATASET_ID) {
      const key = this.normalizeSessionKey(input.sessionKey)
      const keep = input.keepExisting !== false
      const existing = keep
        ? (this.sessionDatasetIds.get(key) ?? []).filter(x => x !== SAMPLE_DATASET_ID && x !== id && this.datasets.has(x))
        : []
      this.sessionDatasetIds.set(key, [...existing, id])
      this.sessionActiveId.set(key, id)
    }

    this.activeId = id
    return dataset
  }

  /** Reads a data file from disk (CSV, TSV, JSON, JSONL, XLSX). With `where`, only matching rows become the dataset. */
  async loadFromFile(
    filePath: string,
    name?: string,
    options?: { id?: string, sessionKey?: string, keepExisting?: boolean, where?: RowFilter[], sheet?: string },
  ): Promise<StoredDataset & { sheetNames?: string[], loadedSheet?: string, workbookNotes?: string[], headerRow?: number, headerless?: boolean }> {
    const where = options?.where ?? []
    const resolved = path.resolve(filePath)
    const ext = path.extname(resolved).toLowerCase()
    const baseName = name || path.basename(resolved)
    const displayName = where.length > 0 && !name ? `${baseName} (${describeFilters(where)})` : baseName

    let rows: Record<string, unknown>[]
    let sheetNames: string[] | undefined
    let loadedSheet: string | undefined
    let workbookNotes: string[] | undefined
    let headerRow: number | undefined
    let headerless: boolean | undefined
    if (ext === '.xlsx') {
      const xlsx = await readXlsxFile(resolved, options?.sheet)
      rows = xlsx.rows
      sheetNames = xlsx.sheetNames
      loadedSheet = xlsx.sheetName
      workbookNotes = xlsx.notes
      headerRow = xlsx.headerRow
      headerless = xlsx.headerless
    }
    else {
      const raw = await fs.readFile(resolved, 'utf8')
      if (ext === '.json') {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          rows = parsed.map(flattenRow)
        }
        else if (parsed && typeof parsed === 'object') {
          // Support wrapped payloads like { data: [...] } or { rows: [...] }
          const firstArray = Object.values(parsed).find(v => Array.isArray(v)) as unknown[] | undefined
          rows = firstArray ? firstArray.map(flattenRow) : [flattenRow(parsed)]
        }
        else {
          rows = []
        }
      }
      else if (ext === '.jsonl' || ext === '.ndjson') {
        rows = raw
          .split(/\r?\n/)
          .map(line => line.trim())
          .filter(Boolean)
          .map(line => flattenRow(JSON.parse(line)))
      }
      else if (ext === '.tsv') {
        rows = parseDelimitedText(raw, '\t')
      }
      else {
        // Default CSV
        rows = parseDelimitedText(raw, ',')
      }
    }

    const ds = this.register({
      id: options?.id,
      name: loadedSheet && !name && sheetNames && sheetNames.length > 1 ? `${displayName} [${loadedSheet}]` : displayName,
      source: resolved,
      rows: filterRows(rows, where),
      sessionKey: options?.sessionKey,
      keepExisting: options?.keepExisting,
    })
    return sheetNames ? Object.assign(ds, { sheetNames, loadedSheet, workbookNotes, headerRow, headerless }) : ds
  }

  get(id?: string, sessionKey?: string): StoredDataset | undefined {
    if (id) {
      const found = this.datasets.get(id)
      if (found)
        this.touchLru(id, found)
      return found
    }
    const active = this.getActiveId(sessionKey)
    if (active)
      return this.datasets.get(active)
    return undefined
  }

  setActive(id: string, sessionKey?: string): StoredDataset | undefined {
    const ds = this.datasets.get(id)
    if (ds) {
      this.touchLru(id, ds)
      this.activeId = id
      if (id !== SAMPLE_DATASET_ID) {
        const key = this.normalizeSessionKey(sessionKey)
        this.sessionActiveId.set(key, id)
      }
    }
    return ds
  }

  updateView(
    id: string | undefined,
    patch: {
      viewMode?: DataGridViewMode
      pivotConfig?: Partial<PivotConfig>
      chartConfig?: Partial<ChartConfig>
      filterFields?: string[]
    },
    sessionKey?: string,
  ): StoredDataset | undefined {
    const ds = this.get(id, sessionKey)
    if (!ds)
      return undefined
    if (patch.viewMode !== undefined)
      ds.viewMode = patch.viewMode
    if (patch.pivotConfig !== undefined)
      ds.pivotConfig = { ...ds.pivotConfig, ...patch.pivotConfig }
    if (patch.chartConfig !== undefined)
      ds.chartConfig = { ...ds.chartConfig, ...patch.chartConfig }
    if (patch.filterFields !== undefined)
      ds.filterFields = patch.filterFields
    this.activeId = ds.id
    if (ds.id !== SAMPLE_DATASET_ID) {
      const key = this.normalizeSessionKey(sessionKey)
      this.sessionActiveId.set(key, ds.id)
    }
    return ds
  }

  clearSession(sessionKey?: string): number {
    const key = this.normalizeSessionKey(sessionKey)
    const prevIds = (this.sessionDatasetIds.get(key) ?? []).filter(id => id !== SAMPLE_DATASET_ID && this.datasets.has(id))
    this.sessionDatasetIds.delete(key)
    this.sessionActiveId.delete(key)
    if (key === DEFAULT_SESSION_KEY || (this.activeId && prevIds.includes(this.activeId))) {
      this.activeId = this.datasets.has(SAMPLE_DATASET_ID) ? SAMPLE_DATASET_ID : null
    }
    return prevIds.length
  }

  listMetadata(sessionKey?: string): DatasetMetadata[] {
    const key = this.normalizeSessionKey(sessionKey)
    const realIds = (this.sessionDatasetIds.get(key) ?? [])
      .filter(id => id !== SAMPLE_DATASET_ID && this.datasets.has(id))

    const toMeta = (d: StoredDataset): DatasetMetadata => ({
      id: d.id,
      name: d.name,
      source: d.source,
      rowCount: d.rows.length,
      columns: d.columns,
      loadedAt: d.loadedAt,
      viewMode: d.viewMode,
    })

    if (realIds.length > 0) {
      return realIds
        .map(id => this.datasets.get(id))
        .filter((d): d is StoredDataset => Boolean(d))
        .map(toMeta)
    }

    const sample = this.datasets.get(SAMPLE_DATASET_ID)
    return sample ? [toMeta(sample)] : []
  }

  getActiveId(sessionKey?: string): string | null {
    const key = this.normalizeSessionKey(sessionKey)
    const sessionActive = this.sessionActiveId.get(key)
    if (sessionActive && this.datasets.has(sessionActive))
      return sessionActive
    const sessionIds = (this.sessionDatasetIds.get(key) ?? []).filter(id => this.datasets.has(id))
    if (sessionIds.length > 0)
      return sessionIds[sessionIds.length - 1]
    if (this.datasets.has(SAMPLE_DATASET_ID))
      return SAMPLE_DATASET_ID
    return this.activeId && this.datasets.has(this.activeId) ? this.activeId : null
  }

  getActiveModel(): ModelPricing {
    return this.activeModel
  }

  /**
   * The theme as saved in the shared preferences file, read each time: a theme picked in any Studio,
   * in pi or by any agent reaches every TinyPivot process on the machine without a restart.
   */
  getVisualTheme(): ChartThemePreset {
    return this.pinnedTheme ?? loadSavedVisualTheme() ?? 'code'
  }

  setVisualTheme(theme: string): ChartThemePreset {
    const chosen = parseVisualTheme(theme)
    // Where the preference cannot be saved (a read-only home), the choice still holds in this process.
    this.pinnedTheme = saveVisualThemePreference(chosen) ? undefined : chosen
    return chosen
  }

  getModelSource(): ModelSource {
    return this.modelSource
  }

  setActiveModel(modelInput?: string, customRatePerMillion?: number): ModelPricing {
    if (modelInput || customRatePerMillion !== undefined) {
      this.activeModel = resolveModelPricing(modelInput ?? this.activeModel.name, customRatePerMillion)
      this.modelSource = 'manual'
      this.manualOverrideInSession = true
      saveModelPreference(this.activeModel.id)
    }
    return this.activeModel
  }

  /**
   * Apply a model inferred from the live session (pi/OpenCode), env var, or host config.
   * Never overwrites an explicit in-session manual Studio pick (except on a live session switch),
   * and does not overwrite saved preferences so switching harnesses never leaks stale models.
   */
  setDetectedModel(
    modelInput: string,
    source: Exclude<ModelSource, 'manual' | 'default'>,
    customRatePerMillion?: number,
  ): boolean {
    if (!modelInput.trim())
      return false
    if (source !== 'session') {
      if (this.manualOverrideInSession || this.modelSource === 'session' || this.modelSource === 'env')
        return false
    }
    const resolved = resolveModelPricing(modelInput, customRatePerMillion)
    const changed = resolved.id !== this.activeModel.id
      || resolved.name !== this.activeModel.name
      || resolved.ratePerMillion !== this.activeModel.ratePerMillion
      || this.modelSource !== source
    this.activeModel = resolved
    this.modelSource = source
    return changed
  }

  private bumpLifetime(delta: { turns?: number, localActions?: number, rows?: number, tokensSaved: number }): void {
    const lt = this.savingsPath ? loadLifetimeSavings(this.savingsPath) : this.lifetimeCache
    const model = this.activeModel ?? DEFAULT_MODEL_PRICING
    const addedTokens = Math.max(0, Math.round(delta.tokensSaved))
    const addedUsd = tokensToUsd(addedTokens, model.ratePerMillion)
    lt.turns += delta.turns ?? 0
    lt.localActions += delta.localActions ?? 0
    lt.rowsAnalyzed += Math.max(0, Math.round(delta.rows ?? 0))
    lt.tokensSaved += addedTokens
    lt.usdSaved = Number((lt.usdSaved + addedUsd).toFixed(6))
    const bucket = lt.byModel[model.id] ?? { name: model.name, tokensSaved: 0, usdSaved: 0, turns: 0 }
    bucket.name = model.name
    bucket.tokensSaved += addedTokens
    bucket.usdSaved = Number((bucket.usdSaved + addedUsd).toFixed(6))
    bucket.turns += delta.turns ?? 0
    lt.byModel[model.id] = bucket
    this.lifetimeCache = lt
    if (this.savingsPath)
      saveLifetimeSavings(lt, this.savingsPath)
  }

  /**
   * Tokens this reply kept out of the chat: the dataset's size less the reply, the first time the
   * data is used in a session and zero after that. Rows the model typed itself (`load_data`) and the
   * built-in sample save nothing.
   */
  claimDatasetSavings(dataset: StoredDataset, replyTokens: number): number {
    if (dataset.ingestionMode !== 'direct' || dataset.id === SAMPLE_DATASET_ID)
      return 0
    const key = `${dataset.source}|${dataset.sourceTotalRows}|${dataset.rawBytes}`
    if (this.countedSavings.has(key))
      return 0
    this.countedSavings.add(key)
    return Math.max(0, dataset.estimatedDatasetTokens - replyTokens)
  }

  recordTurnSavings(tokensSaved: number, modelInput?: string, rowsAnalyzed = 0): SessionSavingsSnapshot {
    if (modelInput) {
      this.activeModel = resolveModelPricing(modelInput)
      saveModelPreference(this.activeModel.id)
    }
    const added = Math.max(0, Math.round(tokensSaved))
    this.sessionTurns++
    this.sessionTokensSaved += added
    this.bumpLifetime({ turns: 1, rows: rowsAnalyzed, tokensSaved: added })
    return this.getSessionSavings()
  }

  recordLocalAction(datasetId?: string): { addedTokens: number, session: SessionSavingsSnapshot } {
    const ds = this.get(datasetId)
    // Conservative, cache-aware estimate: 10% cached context re-read + ~500 avoided output tokens (~5x input rate)
    const addedTokens = ds ? Math.round(ds.estimatedDatasetTokens * 0.1) + 2500 : 0
    this.sessionLocalActions++
    this.sessionTokensSaved += addedTokens
    this.bumpLifetime({ localActions: 1, tokensSaved: addedTokens })
    return {
      addedTokens,
      session: this.getSessionSavings(),
    }
  }

  getSessionSavings(): SessionSavingsSnapshot {
    const model = this.activeModel ?? DEFAULT_MODEL_PRICING
    const lifetime = this.savingsPath ? loadLifetimeSavings(this.savingsPath) : this.lifetimeCache
    return {
      model,
      modelSource: this.modelSource,
      turns: this.sessionTurns,
      localActions: this.sessionLocalActions,
      tokensSaved: this.sessionTokensSaved,
      usdSaved: tokensToUsd(this.sessionTokensSaved, model.ratePerMillion),
      lifetime,
    }
  }
}
