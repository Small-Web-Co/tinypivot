import type { ChartConfig, DataGridViewMode, PivotConfig } from '@smallwebco/tinypivot-core'
import type { ReportChange } from './studio-protocol.js'
import { aggregate, applyFieldFilters, createMeasureReader, parseNumericCell, processChartData, stringifyPivotValue } from '@smallwebco/tinypivot-core'

/**
 * What changed between two runs of a saved report. Each run keeps a small digest of every
 * output (the numbers its chart or pivot shows, not its rows), and two digests are compared by
 * plain arithmetic, so the same two runs always give the same words.
 */

/** One number on a chart or pivot: its group, its series if it has one, and the value. */
export interface DigestCell {
  group: string
  series?: string
  value: number
}

export interface OutputDigest {
  rows: number
  /** The result's content hash, so a table with no measure can still be told apart. */
  hash: string
  /** `grouped`: a measure by group. `values`: one row of figures. `rows`: a plain table. */
  kind: 'grouped' | 'values' | 'rows'
  measure?: string
  /** Whether the groups add up to a total that means something: sums and counts, not averages or rates. */
  additive?: boolean
  cells: DigestCell[]
  /** More groups than a digest keeps, so groups cannot be said to have come or gone. */
  truncated?: boolean
}

export interface DigestInput {
  rows: Record<string, unknown>[]
  hash: string
  viewMode?: DataGridViewMode
  chartConfig?: Partial<ChartConfig>
  pivotConfig?: Partial<PivotConfig>
  sql?: string
}

const MAX_CELLS = 2000
const MAX_DRIVERS = 3
const MAX_VALUE_CHANGES = 6
const RATE_NAME_RE = /(?:^|[_\s])(?:pct|percent|percentage|rate|ratio|share|avg|average|mean|median|margin)(?:$|[_\s])|%/i

/** Adding up a rate or an average gives a number that means nothing. */
function isRate(field: string, sql?: string): boolean {
  if (RATE_NAME_RE.test(field.replace(/([a-z])([A-Z])/g, '$1_$2')))
    return true
  const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return Boolean(sql) && new RegExp(`\\b(?:AVG|MEDIAN|MIN|MAX|MEAN)\\s*\\([^()]*\\)[^,()]*\\bAS\\s+"?${escaped}\\b`, 'i').test(sql!)
}

function chartCells(input: DigestInput): DigestCell[] {
  const chart = input.chartConfig!
  // A value transform (index to 100, % change) rebases on the first period; compare the plain numbers.
  const { categories, series } = processChartData(input.rows, { ...chart, type: 'line', options: { ...chart.options, valueTransform: 'none' } } as ChartConfig)
  return series.flatMap(entry => entry.data.flatMap((value, index) =>
    typeof value === 'number' && Number.isFinite(value)
      ? [{ group: categories[index], ...(chart.seriesField ? { series: entry.name } : {}), value }]
      : []))
}

function pivotCells(input: DigestInput): DigestCell[] {
  const pivot = input.pivotConfig!
  const measure = pivot.valueFields![0]
  const rowFields = pivot.rowFields ?? []
  const columnFields = pivot.columnFields ?? []
  const groupFields = rowFields.length ? rowFields : columnFields
  const seriesFields = rowFields.length ? columnFields : []
  const read = createMeasureReader(measure.aggregation === 'count' || measure.aggregation === 'countDistinct' ? measure.aggregation : 'sum')
  const buckets = new Map<string, { group: string, series?: string, values: number[] }>()
  const all: number[] = []
  for (const row of applyFieldFilters(input.rows, pivot.fieldFilters)) {
    const raw = row[measure.field]
    if (raw === null || raw === undefined || raw === '')
      continue
    const value = read(raw)
    if (!Number.isFinite(value))
      continue
    const label = (fields: string[]) => fields.map(field => stringifyPivotValue(row[field])).join(' / ')
    const group = groupFields.length ? label(groupFields) : 'Total'
    const series = seriesFields.length ? label(seriesFields) : undefined
    const key = JSON.stringify([group, series])
    const bucket = buckets.get(key) ?? { group, series, values: [] }
    bucket.values.push(value)
    buckets.set(key, bucket)
    all.push(value)
  }
  const grandTotal = all.reduce((sum, value) => sum + value, 0)
  return [...buckets.values()].flatMap(({ group, series, values }) => {
    const value = aggregate(values, measure.aggregation, grandTotal)
    return value === null ? [] : [{ group, ...(series === undefined ? {} : { series }), value }]
  })
}

/** Reduces an output to the numbers it shows. */
export function digestOutput(input: DigestInput): OutputDigest {
  const base = { rows: input.rows.length, hash: input.hash }
  const grouped = (field: string, aggregation: string, cells: DigestCell[]): OutputDigest => ({
    ...base,
    kind: 'grouped',
    measure: aggregation === 'sum' ? field : aggregation === 'count' ? `Count of ${field}` : `${field} (${aggregation})`,
    additive: aggregation === 'count' || (aggregation === 'sum' && !isRate(field, input.sql)),
    cells: cells.slice(0, MAX_CELLS),
    ...(cells.length > MAX_CELLS ? { truncated: true } : {}),
  })

  // One row of figures reads as figures, whatever chart was suggested for it.
  if (input.rows.length === 1) {
    const cells = Object.entries(input.rows[0]).flatMap(([group, raw]) => {
      const value = raw === null || raw === '' || typeof raw === 'boolean' ? Number.NaN : parseNumericCell(raw)
      return Number.isFinite(value) ? [{ group, value }] : []
    })
    if (cells.length > 0)
      return { ...base, kind: 'values', cells }
  }
  const pivotMeasure = input.pivotConfig?.valueFields?.[0]
  if (input.viewMode === 'pivot' && pivotMeasure)
    return grouped(pivotMeasure.field, pivotMeasure.aggregation, pivotCells(input))
  const chart = input.chartConfig
  if (input.viewMode === 'chart' && chart?.xAxis && chart.yAxis)
    return grouped(chart.yAxis.field, chart.yAxis.aggregation ?? 'sum', chartCells(input))
  return { ...base, kind: 'rows', cells: [] }
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** Where a group sits in time (`2026-12`, `2026-12-01`, `2026 Q4`, `Dec 2026`, `2026`), or undefined when it is not a period. */
export function periodOrder(group: string): number | undefined {
  const text = group.trim()
  const iso = /^((?:19|20)\d{2})(?:-(\d{2})(?:-(\d{2}))?)?(?:[T ][\d:.]+Z?)?$/.exec(text)
  if (iso)
    return Date.UTC(Number(iso[1]), Number(iso[2] ?? 1) - 1, Number(iso[3] ?? 1))
  const quarter = /^((?:19|20)\d{2})[-\s]?Q([1-4])$/i.exec(text)
  if (quarter)
    return Date.UTC(Number(quarter[1]), (Number(quarter[2]) - 1) * 3, 1)
  const quarterFirst = /^Q([1-4])[-\s]?((?:19|20)\d{2})$/i.exec(text)
  if (quarterFirst)
    return Date.UTC(Number(quarterFirst[2]), (Number(quarterFirst[1]) - 1) * 3, 1)
  const named = /^([a-z]{3,9})\.?[-\s]((?:19|20)\d{2})$/i.exec(text)
  const month = named ? MONTHS.indexOf(named[1].slice(0, 3).toLowerCase()) : -1
  return named && month >= 0 ? Date.UTC(Number(named[2]), month, 1) : undefined
}

export function formatFigure(value: number): string {
  const size = Math.abs(value)
  if (size >= 1e9)
    return `${(value / 1e9).toFixed(2)}B`
  if (size >= 1e6)
    return `${(value / 1e6).toFixed(2)}M`
  if (size >= 1e4)
    return `${(value / 1e3).toFixed(1)}K`
  return value.toLocaleString('en-US', { maximumFractionDigits: size < 1 ? 4 : size < 1000 ? 2 : 0 })
}

const signed = (value: number) => `${value > 0 ? '+' : '−'}${formatFigure(Math.abs(value))}`

/** Sums of the same rows in another order differ in the last digits; that is not a change. */
function differs(before: number, after: number): boolean {
  return Math.abs(after - before) > 1e-9 * Math.max(1, Math.abs(before), Math.abs(after))
}

/** `from 1.00M to 1.08M (+8.0%)`. */
function move(before: number, after: number): string {
  const percent = before > 0 ? ` (${after >= before ? '+' : '−'}${Math.abs((after - before) / before * 100).toFixed(1)}%)` : ''
  return `from ${formatFigure(before)} to ${formatFigure(after)}${percent}`
}

const direction = (before: number, after: number) => differs(before, after) ? { direction: after > before ? 'up' as const : 'down' as const } : {}
const verb = (before: number, after: number) => !differs(before, after) ? 'held' : after > before ? 'rose' : 'fell'

function byKey(cells: DigestCell[], key: (cell: DigestCell) => string): Map<string, number> {
  const out = new Map<string, number>()
  for (const cell of cells)
    out.set(key(cell), (out.get(key(cell)) ?? 0) + cell.value)
  return out
}

function deltas(before: Map<string, number>, after: Map<string, number>): Array<{ key: string, before?: number, after?: number, delta: number }> {
  return [...new Set([...before.keys(), ...after.keys()])]
    .map(key => ({ key, before: before.get(key), after: after.get(key), delta: (after.get(key) ?? 0) - (before.get(key) ?? 0) }))
    .filter(entry => differs(entry.before ?? 0, entry.after ?? 0) || (entry.before === undefined) !== (entry.after === undefined))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
}

/** The groups that moved a total, biggest first: `What moved it: West +9.2K, East −2.1K`. */
function drivers(before: Map<string, number>, after: Map<string, number>): string[] {
  const moved = deltas(before, after).filter(entry => entry.delta !== 0)
  if (moved.length === 0 || new Set([...before.keys(), ...after.keys()]).size < 2)
    return []
  // Naming one more is as short as saying there is one.
  const count = moved.length === MAX_DRIVERS + 1 ? moved.length : MAX_DRIVERS
  const shown = moved.slice(0, count).map(entry => `${entry.key} ${signed(entry.delta)}`).join(', ')
  return [`What moved it: ${shown}${moved.length > count ? `, and ${moved.length - count} more` : ''}`]
}

function listed(names: string[]): string {
  return names.length > 4 ? `${names.slice(0, 4).join(', ')} and ${names.length - 4} more` : names.join(', ')
}

type Verdict = Pick<ReportChange, 'status' | 'direction' | 'headline' | 'details'>

const SAME: Verdict = { status: 'same', headline: 'No change', details: [] }

/** A measure over time: the newest period against the one the last run ended on, and any period that was restated. */
function compareOverTime(before: OutputDigest, after: OutputDigest): Verdict {
  const measure = after.measure!
  const group = (cell: DigestCell) => cell.group
  const series = (cell: DigestCell) => cell.series ?? ''
  const order = (name: string) => periodOrder(name)!
  const latest = (digest: OutputDigest) => digest.cells.map(group).reduce((a, b) => order(b) > order(a) ? b : a)
  const lastBefore = latest(before)
  const lastAfter = latest(after)
  const at = (digest: OutputDigest, period: string) => digest.cells.filter(cell => cell.group === period)
  const beforePeriods = new Set(before.cells.map(group))
  const afterPeriods = new Set(after.cells.map(group))

  const cellKey = (cell: DigestCell) => JSON.stringify([cell.group, cell.series])
  const shared = (digest: OutputDigest, other: Set<string>) => byKey(digest.cells.filter(cell => other.has(cell.group)), cellKey)
  const restated = [...new Set(deltas(shared(before, afterPeriods), shared(after, beforePeriods)).map(entry => (JSON.parse(entry.key) as [string])[0]))]
    .sort((a, b) => order(b) - order(a))
  const details: string[] = []
  if (restated.length > 0) {
    const newest = restated[0]
    const example = after.additive
      ? `: ${newest} went ${move(at(before, newest).reduce((sum, cell) => sum + cell.value, 0), at(after, newest).reduce((sum, cell) => sum + cell.value, 0))}`
      : `: ${listed(restated)}`
    details.push(`${restated.length} earlier period${restated.length === 1 ? ' was' : 's were'} restated${example}`)
  }
  const gone = [...beforePeriods].filter(period => !afterPeriods.has(period))
  if (gone.length > 0 && !before.truncated && !after.truncated)
    details.push(`No longer in the data: ${listed(gone.sort((a, b) => order(a) - order(b)))}`)

  if (order(lastAfter) > order(lastBefore)) {
    // The earlier period as the new data has it, so a restatement is not counted as growth.
    const baseline = at(after, lastBefore).length ? at(after, lastBefore) : at(before, lastBefore)
    const now = at(after, lastAfter)
    const hasSeries = now.some(cell => cell.series !== undefined)
    if (!hasSeries || after.additive) {
      const from = baseline.reduce((sum, cell) => sum + cell.value, 0)
      const to = now.reduce((sum, cell) => sum + cell.value, 0)
      return {
        status: 'changed',
        ...direction(from, to),
        headline: differs(from, to)
          ? `${measure} ${verb(from, to)} ${move(from, to)}, ${lastBefore} to ${lastAfter}`
          : `${measure} held at ${formatFigure(to)}, ${lastBefore} to ${lastAfter}`,
        details: [...drivers(byKey(baseline, series), byKey(now, series)), ...details],
      }
    }
    const top = deltas(byKey(baseline, series), byKey(now, series)).find(entry => entry.before !== undefined && entry.after !== undefined)
    return {
      status: 'changed',
      ...(top ? direction(top.before!, top.after!) : {}),
      headline: top
        ? `Biggest move from ${lastBefore} to ${lastAfter}: ${top.key} ${measure} ${verb(top.before!, top.after!)} ${move(top.before!, top.after!)}`
        : `${measure} now runs to ${lastAfter}`,
      details,
    }
  }
  if (details.length === 0)
    return SAME
  return { status: 'changed', headline: `No newer period than ${lastBefore}, but earlier numbers changed`, details }
}

/** A measure by category: the total and what moved it, or the biggest single move when the groups do not add up. */
function compareByGroup(before: OutputDigest, after: OutputDigest): Verdict {
  const measure = after.measure ?? ''
  const key = (cell: DigestCell) => after.additive || cell.series === undefined ? cell.group : `${cell.group} / ${cell.series}`
  const was = byKey(before.cells, key)
  const now = byKey(after.cells, key)
  const cellKey = (cell: DigestCell) => JSON.stringify([cell.group, cell.series])
  if (deltas(byKey(before.cells, cellKey), byKey(after.cells, cellKey)).length === 0)
    return SAME

  const details: string[] = []
  if (!before.truncated && !after.truncated) {
    const added = [...now.keys()].filter(name => !was.has(name))
    const gone = [...was.keys()].filter(name => !now.has(name))
    if (added.length > 0)
      details.push(`New: ${listed(added)}`)
    if (gone.length > 0)
      details.push(`No longer in the data: ${listed(gone)}`)
  }
  if (after.additive && !before.truncated && !after.truncated) {
    const from = [...was.values()].reduce((sum, value) => sum + value, 0)
    const to = [...now.values()].reduce((sum, value) => sum + value, 0)
    return {
      status: 'changed',
      ...direction(from, to),
      headline: differs(from, to) ? `Total ${measure} ${verb(from, to)} ${move(from, to)}` : `Total ${measure} held at ${formatFigure(to)}, but the mix changed`,
      details: [...drivers(was, now), ...details],
    }
  }
  const top = deltas(was, now).filter(entry => entry.before !== undefined && entry.after !== undefined)
  if (top.length === 0)
    return { status: 'changed', headline: `The groups in ${measure} changed`, details }
  return {
    status: 'changed',
    ...direction(top[0].before!, top[0].after!),
    headline: `Biggest move: ${top[0].key} ${measure} ${verb(top[0].before!, top[0].after!)} ${move(top[0].before!, top[0].after!)}`,
    details: [
      ...(top.length > 1 ? [`Also: ${top.slice(1, 1 + MAX_DRIVERS).map(entry => `${entry.key} ${move(entry.before!, entry.after!)}`).join('; ')}`] : []),
      ...details,
    ],
  }
}

function compareValues(before: OutputDigest, after: OutputDigest): Verdict {
  const was = byKey(before.cells, cell => cell.group)
  const now = byKey(after.cells, cell => cell.group)
  const moved = after.cells.filter(cell => was.has(cell.group) && differs(was.get(cell.group)!, cell.value))
  if (moved.length === 0)
    return SAME
  const line = (name: string) => `${name} ${verb(was.get(name)!, now.get(name)!)} ${move(was.get(name)!, now.get(name)!)}`
  return {
    status: 'changed',
    ...direction(was.get(moved[0].group)!, moved[0].value),
    headline: line(moved[0].group),
    details: moved.slice(1, MAX_VALUE_CHANGES).map(cell => line(cell.group)),
  }
}

/** One output against the run before. */
export function compareDigests(before: OutputDigest | undefined, after: OutputDigest): Verdict {
  if (!before)
    return { status: 'new', headline: 'First run of this output', details: [] }
  if (before.hash === after.hash && before.rows === after.rows)
    return SAME
  if (after.rows === 0 && before.rows > 0)
    return { status: 'changed', direction: 'down', headline: `No rows this time (${before.rows.toLocaleString('en-US')} before)`, details: ['A filter in this step may not match the new data.'] }
  if (after.kind === 'grouped' && before.kind === 'grouped' && after.cells.length > 0 && before.cells.length > 0) {
    const dated = [...before.cells, ...after.cells].every(cell => periodOrder(cell.group) !== undefined)
    return dated ? compareOverTime(before, after) : compareByGroup(before, after)
  }
  if (after.kind === 'values' && before.kind === 'values')
    return compareValues(before, after)
  return {
    status: 'changed',
    headline: before.rows === after.rows
      ? `Still ${after.rows.toLocaleString('en-US')} rows, with different contents`
      : `${after.rows.toLocaleString('en-US')} rows, ${before.rows.toLocaleString('en-US')} before`,
    details: [],
  }
}
