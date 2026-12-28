import type { ChartConfig, PivotConfig } from '@smallwebco/tinypivot-core'
import type { TerminalFormatOptions } from './card.js'
import type { ColumnSummary, StoredDataset } from './store.js'
import { buildChartStory, computePivotResult, describeUnmatchedRegions, processChartData, processChartDataForChoropleth, resolveChartMarks, reviewChart } from '@smallwebco/tinypivot-core'
import { buildBottomBorder, buildTopBorder, isFramedCard, padEndVisual, padStartVisual, renderSparkline, truncateVisual, visualWidth } from './card.js'
import { DISTINCT_COUNT_CAP } from './store.js'
import { detectNonAdditiveSumWarning, formatChartFacts, formatTerminalChart } from './terminal-chart.js'

/** A grid this small is sent as its rows: the model needs the values, and they cost less than a re-query. */
export const SMALL_GRID_MAX_ROWS = 25
/** Narrow lookup tables (<= 3 columns, e.g. ID lists or key/value summaries) fit cheaply up to 60 rows. */
const NARROW_GRID_MAX_ROWS = 60
const NARROW_GRID_MAX_COLUMNS = 3
const SMALL_GRID_MAX_COLUMNS = 12

function tableCell(value: unknown): string {
  if (value === null || value === undefined)
    return ''
  if (typeof value === 'number') {
    if (!Number.isFinite(value))
      return String(value)
    if (Number.isInteger(value))
      return value.toLocaleString('en-US')
    // Preserve high precision for small rates, fees, p-values, and deltas; keep clean formatting for large figures
    if (Math.abs(value) < 1000)
      return value.toLocaleString('en-US', { maximumFractionDigits: 14 })
    return value.toLocaleString('en-US', { maximumFractionDigits: 4 })
  }
  return String(value).replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

/** The rows of a small dataset (or a compact preview for analytical SQL queries), as a Markdown table. */
function smallGridTable(dataset: StoredDataset, force = false, allowPreview = false): string | null {
  if (!force && dataset.viewMode !== 'grid')
    return null
  const allNames = dataset.columns.map(column => column.name)
  if (allNames.length === 0)
    return null

  const rowLimit = allNames.length <= NARROW_GRID_MAX_COLUMNS ? NARROW_GRID_MAX_ROWS : SMALL_GRID_MAX_ROWS
  const exceedsRows = dataset.rows.length > rowLimit
  const exceedsCols = allNames.length > SMALL_GRID_MAX_COLUMNS
  if (!allowPreview && (exceedsRows || exceedsCols))
    return null

  const names = exceedsCols ? allNames.slice(0, SMALL_GRID_MAX_COLUMNS) : allNames
  const visibleRows = exceedsRows ? dataset.rows.slice(0, SMALL_GRID_MAX_ROWS) : dataset.rows
  const lines = [
    `| ${names.join(' | ')} |`,
    `|${names.map(() => '---').join('|')}|`,
    ...visibleRows.map(row => `| ${names.map(name => tableCell(row[name])).join(' | ')} |`),
  ]
  if (exceedsRows || exceedsCols) {
    const parts: string[] = []
    if (exceedsRows)
      parts.push(`first ${visibleRows.length} of ${dataset.rows.length.toLocaleString('en-US')} rows`)
    if (exceedsCols)
      parts.push(`first ${names.length} of ${allNames.length} columns`)
    lines.push('', `_(showing ${parts.join(', ')} — narrow with GROUP BY, LIMIT/OFFSET, or STRING_AGG(...) in SQL to inspect all)_`)
  }
  return lines.join('\n')
}

/** The rendered pivot block for a dataset in pivot view: a framed box in TTY/pi, or a GFM Markdown table in chat. */
function pivotTableCard(dataset: StoredDataset, options: TerminalFormatOptions): string | null {
  const pivot = dataset.pivotConfig
  if (dataset.viewMode !== 'pivot' || !pivot?.valueFields?.length)
    return null
  const config: PivotConfig = {
    rowFields: [],
    columnFields: [],
    showRowTotals: true,
    showColumnTotals: true,
    ...pivot,
    valueFields: pivot.valueFields,
  }
  return renderPivotBlock(dataset, config, options.companionUrl, options)
}

/** A column at the cap has at least that many values, so it reads as "1,000+". */
function formatDistinctCount(count: number): string {
  return count >= DISTINCT_COUNT_CAP ? `${DISTINCT_COUNT_CAP.toLocaleString('en-US')}+` : String(count)
}

/** Columns with this many values or fewer list them all, so the model can filter by exact value. */
const LISTED_VALUES_MAX = 5

/** Every column on one line: name, type, and either its values or how many there are. */
export function formatColumnNotes(columns: ColumnSummary[]): string {
  const notes = columns.map((column) => {
    const values = column.distinctCount <= LISTED_VALUES_MAX
      ? `: ${column.sampleValues.join(', ')}`
      : ` (${formatDistinctCount(column.distinctCount)} values)`
    return `\`${column.name}\` ${column.type}${values}`
  })
  return `Columns: ${notes.join(' · ') || 'none'}`
}

const REPRINT_CARD_NOTE = 'Show the card above to the user verbatim.'
const REPRINT_PIVOT_NOTE = 'Show the pivot table above to the user verbatim as Markdown (not inside a code fence).'
const SHOWN_NOTES = {
  widget: 'The user already sees this in the TinyPivot view in the chat: do not repeat the card or a table of it. Reply with the takeaways.',
  pi: 'TinyPivot\'s pi extension already shows the user this card: do not repeat it or a table of it. Reply with the takeaways and the Studio link.',
}

/** What to tell the model about the card or table: repeat it in a terminal, leave it alone beside the widget. */
function cardNote(companionUrl: string | undefined, options: TerminalFormatOptions, kind: 'card' | 'pivot-table' = 'card'): string | null {
  if (options.shownBy)
    return SHOWN_NOTES[options.shownBy]
  if (!companionUrl || options.reprintNote === false)
    return null
  return kind === 'pivot-table' ? REPRINT_PIVOT_NOTE : REPRINT_CARD_NOTE
}

/** What to tell the model about a chart it was given as numbers. */
export function chartFactsNote(options: TerminalFormatOptions): string {
  return options.shownBy === 'widget' ? SHOWN_NOTES.widget : 'The chart is in the Studio: reply with the takeaway, the numbers that matter and the Studio link.'
}

/** The card for a dataset as it stands: its pivot table in pivot view, else its chart. */
export function datasetCard(dataset: StoredDataset, options: TerminalFormatOptions = {}): string | null {
  return pivotTableCard(dataset, options) ?? (formatTerminalChart(dataset, dataset.chartConfig, options) || null)
}

/** The title on a card's top edge, the part that identifies it. */
export function cardTitle(card: string): string | null {
  // eslint-disable-next-line no-control-regex
  return /╭─ (.+?) ─/.exec(card.replace(/\x1B\[[0-9;]*m/g, ''))?.[1] ?? null
}

const CATEGORY_MARK_CHARTS = new Set<ChartConfig['type']>(['bar', 'stackedBar', 'line', 'area'])

/** Marks the agent asked for that the chart cannot show, so it can fix them instead of describing them. */
function unplacedMarks(rows: Record<string, unknown>[], config: ChartConfig): string[] {
  if (!config.options?.marks?.length || config.type === 'scatter' || config.type === 'bubble')
    return []
  if (!CATEGORY_MARK_CHARTS.has(config.type) || config.facetField)
    return ['marks are only drawn on bar, stackedBar, line, area, scatter and bubble charts without facets.']
  const chart = processChartData(rows, config)
  return resolveChartMarks(config, chart.categories, chart.series).missed
}

/**
 * Plain-text lines about what a chart shows and leaves out: the computed
 * takeaway, any map labels that matched nothing (same words as the chart), and
 * advice where the chart breaks a charting practice the agent can fix.
 */
export function describeChartForText(rows: Record<string, unknown>[], config?: Partial<ChartConfig>): string[] {
  if (!config?.type || !config.xAxis || !config.yAxis)
    return []
  const full = config as ChartConfig
  const lines: string[] = []
  const story = full.options?.annotations === false ? null : buildChartStory(rows, full)
  // Under a title of the caller's own, the computed sentence is the line below it.
  const titled = story !== null && story.dek !== '' && story.headline === full.options?.title
  if (story)
    lines.push(`Takeaway (computed from the data): ${titled ? story.dek : `${story.headline}.`}`)
  if (full.type === 'choropleth') {
    const unmatched = describeUnmatchedRegions(processChartDataForChoropleth(rows, full))
    if (unmatched)
      lines.push(`> **Map warning**: ${unmatched}`)
  }
  if (story && !titled && full.options?.marks?.length)
    lines.push(`Also on the chart: ${story.dek}`)
  for (const missed of unplacedMarks(rows, full))
    lines.push(`> **Mark warning**: ${missed}`)
  for (const advice of reviewChart(rows, full))
    lines.push(`Chart advice: ${advice.message}`)
  return lines
}

export function formatDatasetSummary(
  dataset: StoredDataset,
  companionUrl?: string,
  options: TerminalFormatOptions = {},
): string {
  const cardOptions = { ...options, companionUrl: options.companionUrl ?? companionUrl }
  // Analytical SQL queries (preferSmallTable) and grid views return exact rows directly (with a compact preview if large);
  // chart/pivot views render their card and fall back to a compact table when a small result has no chartable measure (e.g. DESCRIBE / ID lists).
  const tableFallback = smallGridTable(dataset, true, Boolean(options.preferSmallTable))
  const drawn = () => options.drawCharts === false
    ? pivotTableCard(dataset, cardOptions) ?? (formatChartFacts(dataset, dataset.chartConfig) || null)
    : datasetCard(dataset, cardOptions)
  const chartBlock = (options.preferSmallTable ? tableFallback : null)
    ?? smallGridTable(dataset)
    ?? drawn()
    ?? tableFallback
  const renderedAsTable = chartBlock !== null && chartBlock === tableFallback
  const rowHeadline = dataset.truncatedForFreeTier
    ? `**${dataset.rows.length.toLocaleString()} of ${dataset.sourceTotalRows.toLocaleString()} rows (Free tier limit)**`
    : `**${dataset.rows.length.toLocaleString()} rows**`
  const parts = [
    `Loaded **${dataset.name}** (\`${dataset.id}\`): ${rowHeadline}, ${dataset.columns.length} columns.`,
  ]

  if (dataset.truncatedForFreeTier) {
    parts.push(
      '',
      `> **Free tier:** showing the first ${dataset.rows.length.toLocaleString()} of ${dataset.sourceTotalRows.toLocaleString()} rows, so totals cover only those. A license key unlocks every row: https://tiny-pivot.com/pricing`,
    )
  }

  const integrityWarning = detectNonAdditiveSumWarning(dataset, dataset.chartConfig)
  if (integrityWarning) {
    parts.push('', integrityWarning)
  }

  const chartText = describeChartForText(dataset.rows, dataset.chartConfig)
  if (chartText.length > 0)
    parts.push('', ...chartText)

  if (chartBlock) {
    parts.push('', chartBlock)
    if (!renderedAsTable) {
      const isPivot = dataset.viewMode === 'pivot' && Boolean(dataset.pivotConfig?.valueFields?.length)
      const isMarkdownPivot = isPivot && !isFramedCard(cardOptions)
      const note = options.drawCharts === false && !isPivot
        ? chartFactsNote(options)
        : cardNote(companionUrl, options, isMarkdownPivot ? 'pivot-table' : 'card')
      if (note)
        parts.push(...(options.drawCharts === false && !isPivot ? ['', note] : [note]))
    }
  }

  parts.push('', formatColumnNotes(dataset.columns))

  // A card's footer already carries the Studio link; a small table as Markdown does not.
  if (companionUrl && !chartBlock?.includes(companionUrl))
    parts.push(`Studio: ${companionUrl}`)

  return parts.join('\n')
}

/**
 * Format a multi-level pivot column header without colliding identical prefixes (e.g.
 * `pi-adapted · wall_s` vs `pi-adapted · tokens` keeps the differing leaf visible).
 */
export function formatPivotColumnHeader(parts: string[], maxWidth: number): string {
  const clean = parts.filter(Boolean)
  if (clean.length === 0)
    return ''
  const joined = clean.join(' · ')
  if (visualWidth(joined) <= maxWidth)
    return joined
  if (clean.length === 1)
    return truncateVisual(clean[0], maxWidth)
  const leaf = clean[clean.length - 1]
  const prefix = clean.slice(0, -1).join(' · ')
  const leafBudget = Math.min(visualWidth(leaf), Math.max(4, Math.floor(maxWidth * 0.6)))
  const safeLeaf = truncateVisual(leaf, leafBudget)
  const sep = '·'
  const prefixBudget = maxWidth - visualWidth(safeLeaf) - visualWidth(sep)
  if (prefixBudget < 2)
    return truncateVisual(leaf, maxWidth)
  return `${truncateVisual(prefix, prefixBudget)}${sep}${safeLeaf}`
}

function escapeMarkdownCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

interface PreparedPivot {
  pivotTitle: string
  rightBadge: string
  headers: string[]
  dataRows: string[][]
  totalRow: string[] | null
  includeSparkline: boolean
  clipNotes: string[]
  metaRight: string
}

function preparePivotView(
  dataset: StoredDataset,
  config: PivotConfig,
  headerMaxWidth: number,
  rowLabelMaxWidth: number,
): PreparedPivot | null {
  const result = computePivotResult(dataset.rows, config)
  if (!result || result.rowHeaders.length === 0)
    return null

  const maxRows = 16
  const maxCols = 6
  const rowFieldHeader = config.rowFields.join(' / ') || 'Row'
  const totalCols = result.data[0]?.length ?? 0
  const visibleCols = Math.min(totalCols, maxCols)
  const includeSparkline = visibleCols >= 3

  const colHeaders: string[] = []
  for (let c = 0; c < visibleCols; c++) {
    const parts = result.headers.map(level => level[c]).filter(Boolean)
    colHeaders.push(formatPivotColumnHeader(parts, headerMaxWidth) || `Col ${c + 1}`)
  }

  const headers = [
    truncateVisual(rowFieldHeader, rowLabelMaxWidth),
    ...colHeaders,
    ...(includeSparkline ? ['Trend'] : []),
    ...(config.showRowTotals ? ['Total'] : []),
  ]

  const visibleRows = Math.min(result.rowHeaders.length, maxRows)
  const dataRows: string[][] = []
  for (let r = 0; r < visibleRows; r++) {
    const label = truncateVisual(result.rowHeaders[r].join(' / '), rowLabelMaxWidth)
    const slice = result.data[r].slice(0, visibleCols)
    const vals = slice.map(cell => cell.formattedValue || '—')
    const spark = includeSparkline
      ? [renderSparkline(slice.map(c => Number(c.value ?? 0)))]
      : []
    const total = config.showRowTotals && result.rowTotals[r]
      ? [result.rowTotals[r].formattedValue]
      : []
    dataRows.push([label, ...vals, ...spark, ...total])
  }

  let totalRow: string[] | null = null
  if (config.showColumnTotals && result.grandTotal) {
    const colTots = result.columnTotals.slice(0, visibleCols).map(c => c.formattedValue || '—')
    totalRow = [
      'Total',
      ...colTots,
      ...(includeSparkline ? [renderSparkline(result.columnTotals.slice(0, visibleCols).map(c => Number(c.value ?? 0)))] : []),
      ...(config.showRowTotals ? [result.grandTotal.formattedValue] : []),
    ]
  }

  const clipNotes: string[] = []
  if (result.rowHeaders.length > maxRows)
    clipNotes.push(`+${result.rowHeaders.length - maxRows} more rows`)
  if (totalCols > maxCols)
    clipNotes.push(`+${totalCols - maxCols} more cols`)

  const primaryVal = config.valueFields[0]
  const pivotTitle = primaryVal
    ? `${dataset.name} · ${primaryVal.aggregation}(${primaryVal.field})`
    : `${dataset.name} · Pivot`
  const rightBadge = result.grandTotal ? `Total ${result.grandTotal.formattedValue}` : `${dataset.rows.length.toLocaleString()} rows`
  const metaRight = `${dataset.rows.length.toLocaleString()} rows · ${result.rowHeaders.length} groups`

  return { pivotTitle, rightBadge, headers, dataRows, totalRow, includeSparkline, clipNotes, metaRight }
}

function renderFramedPivotCard(
  prepared: PreparedPivot,
  companionUrl: string | undefined,
  options: TerminalFormatOptions,
): string {
  const { pivotTitle, rightBadge, headers, dataRows, totalRow, clipNotes, metaRight } = prepared
  const widths = headers.map((h, i) => {
    const rowMax = Math.max(
      ...dataRows.map(r => visualWidth(r[i] ?? '')),
      totalRow ? visualWidth(totalRow[i] ?? '') : 0,
    )
    return Math.max(visualWidth(h), rowMax, i === 0 ? 8 : 5)
  })

  const computeInnerWidth = () =>
    widths.reduce((sum, w) => sum + w, 0) + (widths.length - 1) * 3

  const effectiveLiveUrl = options.companionUrl ?? companionUrl
  const liveLabel = effectiveLiveUrl ? `↗ Live: ${effectiveLiveUrl}` : ''
  const minInner = Math.max(48, liveLabel ? visualWidth(liveLabel) + 2 : 0)
  const deficit = minInner - computeInnerWidth()
  if (deficit > 0)
    widths[0] += deficit

  const innerWidth = computeInnerWidth()
  const topTitleBorder = buildTopBorder(pivotTitle, rightBadge, innerWidth)
  const topColsRule = `├─${widths.map(w => '─'.repeat(w)).join('─┬─')}─┤`
  const midRule = `├─${widths.map(w => '─'.repeat(w)).join('─┼─')}─┤`
  const botColsRule = `├─${widths.map(w => '─'.repeat(w)).join('─┴─')}─┤`

  const formatRow = (cells: string[]) =>
    `│ ${cells.map((c, i) => (i === 0 ? padEndVisual(c, widths[i]) : padStartVisual(c, widths[i]))).join(' │ ')} │`

  const showBranding = options.showBranding !== false
  const metaLeft = showBranding ? 'tiny-pivot.com' : ''
  const footerLine = buildBottomBorder(metaLeft, metaRight, innerWidth)

  const tableLines = [
    '```text',
    topTitleBorder,
    topColsRule,
    formatRow(headers),
    midRule,
    ...dataRows.map(formatRow),
  ]
  if (totalRow)
    tableLines.push(midRule, formatRow(totalRow))
  tableLines.push(botColsRule)

  const hasFooterContent = clipNotes.length > 0 || showBranding || Boolean(liveLabel)
  if (hasFooterContent) {
    if (clipNotes.length > 0) {
      const clipMsg = truncateVisual(`… ${clipNotes.join(', ')} (all interactive in TinyPivot)`, innerWidth)
      tableLines.push(`│ ${padEndVisual(clipMsg, innerWidth)} │`)
    }
    if (liveLabel)
      tableLines.push(`│ ${padEndVisual(truncateVisual(liveLabel, innerWidth), innerWidth)} │`)
    if (showBranding) {
      const leftTxt = 'tiny-pivot.com'
      const rightTxt = truncateVisual(metaRight, Math.max(4, innerWidth - visualWidth(leftTxt) - 2))
      const gap = Math.max(1, innerWidth - visualWidth(leftTxt) - visualWidth(rightTxt))
      tableLines.push(`│ ${leftTxt}${' '.repeat(gap)}${rightTxt} │`)
      tableLines.push(`╰${'─'.repeat(innerWidth + 2)}╯`)
    }
    else {
      tableLines.push(footerLine)
    }
  }
  else {
    tableLines.pop()
    tableLines.push(`╰─${widths.map(w => '─'.repeat(w)).join('─┴─')}─╯`)
  }
  if (options.raw)
    tableLines.shift()
  else
    tableLines.push('```')

  return tableLines.join('\n')
}

function renderMarkdownPivotTable(
  prepared: PreparedPivot,
  companionUrl: string | undefined,
  options: TerminalFormatOptions,
): string {
  const { pivotTitle, rightBadge, headers, dataRows, totalRow, includeSparkline, clipNotes, metaRight } = prepared
  const trendIdx = includeSparkline ? headers.indexOf('Trend') : -1
  const alignRow = headers.map((_, i) => (i === 0 ? ':---' : i === trendIdx ? ':---:' : '---:'))
  const mdLines = [
    `**${pivotTitle}** — ${rightBadge}`,
    '',
    `| ${headers.map(escapeMarkdownCell).join(' | ')} |`,
    `| ${alignRow.join(' | ')} |`,
    ...dataRows.map(row => `| ${row.map(escapeMarkdownCell).join(' | ')} |`),
  ]
  if (totalRow) {
    const boldTotal = totalRow.map((cell, i) => (i === trendIdx ? escapeMarkdownCell(cell) : `**${escapeMarkdownCell(cell)}**`))
    mdLines.push(`| ${boldTotal.join(' | ')} |`)
  }
  if (clipNotes.length > 0)
    mdLines.push('', `_… ${clipNotes.join(', ')} (all interactive in TinyPivot)_`)

  const showBranding = options.showBranding !== false
  const metaParts = [metaRight, ...(showBranding ? ['tiny-pivot.com'] : [])]
  mdLines.push('', `_${metaParts.join(' · ')}_`)

  const effectiveLiveUrl = options.companionUrl ?? companionUrl
  if (effectiveLiveUrl)
    mdLines.push(`Studio: ${effectiveLiveUrl}`)

  return mdLines.join('\n')
}

function renderPivotBlock(
  dataset: StoredDataset,
  config: PivotConfig,
  companionUrl?: string,
  options: TerminalFormatOptions = {},
): string | null {
  const framed = isFramedCard(options)
  const prepared = preparePivotView(dataset, config, framed ? 12 : 32, framed ? 20 : 32)
  if (!prepared)
    return null
  return framed
    ? renderFramedPivotCard(prepared, companionUrl, options)
    : renderMarkdownPivotTable(prepared, companionUrl, options)
}

export function formatPivotSummary(
  dataset: StoredDataset,
  config: PivotConfig,
  companionUrl?: string,
  options: TerminalFormatOptions = {},
): string {
  const block = renderPivotBlock(dataset, config, companionUrl, options)
  if (!block)
    return `Configured pivot on **${dataset.name}**, but no rows matched.`

  const headline = dataset.truncatedForFreeTier
    ? `Pivot on **${dataset.name}** (**first ${dataset.rows.length.toLocaleString()} of ${dataset.sourceTotalRows.toLocaleString()} rows — Free tier subset**):`
    : `Pivot on **${dataset.name}** (${dataset.rows.length.toLocaleString()} source rows):`

  const out = [headline, '', block]
  const note = cardNote(companionUrl, options, isFramedCard(options) ? 'card' : 'pivot-table')
  if (note)
    out.push(note)

  return out.join('\n')
}
