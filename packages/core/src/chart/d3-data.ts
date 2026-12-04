/**
 * Data shaping for the D3-rendered chart types. Pure functions over raw rows,
 * so they run in tests, on the MCP server and in the browser alike; the D3
 * renderer only draws what these return.
 */
import type { ChartConfig } from '../types/index.js'
import type { MatchedRegion, RegionMatchResult } from './geo.js'
import { matchRegions } from './geo.js'
import { aggregateByCategory, compareLabels, formatFieldLabel, processChartData, sortCategoryEntries } from './index.js'
import { getEffectiveChartOptions } from './registry.js'

// ---------------------------------------------------------------------------
// Bullet
// ---------------------------------------------------------------------------

/** Share of target that counts as "near" in bullet bands and status. */
export const BULLET_NEAR_RATIO = 0.8
/** Most rows a bullet chart draws; the rest are reported as truncated. */
export const BULLET_MAX_ROWS = 40

export type BulletStatus = 'met' | 'near' | 'below'

export interface BulletRow {
  label: string
  value: number
  target: number | null
  /** Upper edges of the poor / fair / good bands, ascending */
  bands: [number, number, number]
  status: BulletStatus | null
}

export interface BulletData {
  rows: BulletRow[]
  /** Shared axis maximum for every row */
  max: number
  hasTarget: boolean
  /** Rows beyond `BULLET_MAX_ROWS` that were left out */
  truncated: number
}

function bulletStatus(value: number, target: number | null): BulletStatus | null {
  if (target === null || target <= 0)
    return null
  if (value >= target)
    return 'met'
  return value >= target * BULLET_NEAR_RATIO ? 'near' : 'below'
}

/** The value at fraction `p` of a sorted list (linear interpolation). */
function quantile(sorted: number[], p: number): number {
  if (sorted.length === 0)
    return 0
  const pos = (sorted.length - 1) * p
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/**
 * Actual vs target per category. With a target, bands mark below 80% of target,
 * 80–100%, and above; without one they mark the terciles of all actuals.
 */
export function processChartDataForBullet(data: Record<string, unknown>[], config: ChartConfig): BulletData {
  const empty: BulletData = { rows: [], max: 0, hasTarget: false, truncated: 0 }
  if (!config.xAxis || !config.yAxis || data.length === 0)
    return empty
  const actuals = sortCategoryEntries(config, aggregateByCategory(data, config.xAxis.field, config.yAxis.field, config.yAxis.aggregation))
  const targetField = config.targetField
  const targets = targetField
    ? new Map(aggregateByCategory(data, config.xAxis.field, targetField.field, targetField.aggregation).map(e => [e.category, e.value]))
    : null
  const kept = actuals.slice(0, BULLET_MAX_ROWS)
  const max = Math.max(0, ...kept.map(e => Math.max(e.value, targets?.get(e.category) ?? 0))) * 1.05
  const sorted = kept.map(e => e.value).sort((a, b) => a - b)
  const terciles: [number, number, number] = [quantile(sorted, 1 / 3), quantile(sorted, 2 / 3), max]
  const rows = kept.map((entry): BulletRow => {
    const target = targets?.get(entry.category) ?? null
    const bands: [number, number, number] = target !== null && target > 0
      ? [target * BULLET_NEAR_RATIO, target, max]
      : terciles
    return { label: entry.category, value: entry.value, target, bands, status: bulletStatus(entry.value, target) }
  })
  return { rows, max, hasTarget: targets !== null, truncated: actuals.length - kept.length }
}

// ---------------------------------------------------------------------------
// Hierarchy (treemap, sunburst)
// ---------------------------------------------------------------------------

/** Most leaves a treemap or sunburst draws; smaller ones fold into "Other". */
export const HIERARCHY_MAX_LEAVES = 300

export interface HierarchyNode {
  name: string
  value?: number
  children?: HierarchyNode[]
}

export interface HierarchyData {
  root: HierarchyNode
  /** Categories left out because their value was zero or negative */
  dropped: string[]
  /** Leaves folded into "Other" nodes to stay under `HIERARCHY_MAX_LEAVES` */
  folded: number
}

interface Leaf {
  parent: string
  category: string
  value: number
}

function collectLeaves(data: Record<string, unknown>[], config: ChartConfig): Leaf[] {
  const parentField = config.seriesField?.field
  const groups = new Map<string, Record<string, unknown>[]>()
  for (const row of data) {
    const parent = parentField ? String(row[parentField] ?? '(blank)') : ''
    const bucket = groups.get(parent)
    if (bucket)
      bucket.push(row)
    else
      groups.set(parent, [row])
  }
  const leaves: Leaf[] = []
  for (const [parent, rows] of groups) {
    for (const entry of aggregateByCategory(rows, config.xAxis!.field, config.yAxis!.field, config.yAxis!.aggregation))
      leaves.push({ parent, ...entry })
  }
  return leaves
}

/** Keep the largest leaves; fold the rest into one "Other" leaf per parent. */
function foldSmallLeaves(leaves: Leaf[]): { kept: Leaf[], folded: number } {
  if (leaves.length <= HIERARCHY_MAX_LEAVES)
    return { kept: leaves, folded: 0 }
  const ranked = [...leaves].sort((a, b) => b.value - a.value)
  const kept = ranked.slice(0, HIERARCHY_MAX_LEAVES - 1)
  const other = new Map<string, { value: number, count: number }>()
  for (const leaf of ranked.slice(HIERARCHY_MAX_LEAVES - 1)) {
    const acc = other.get(leaf.parent) ?? { value: 0, count: 0 }
    acc.value += leaf.value
    acc.count++
    other.set(leaf.parent, acc)
  }
  for (const [parent, acc] of other)
    kept.push({ parent, category: `Other (${acc.count})`, value: acc.value })
  return { kept, folded: ranked.length - (HIERARCHY_MAX_LEAVES - 1) }
}

/**
 * Two-level hierarchy: the series field (when set) is the parent, the X field
 * the leaf, the Y measure its size. Only positive values can be drawn as area.
 */
export function processChartDataForHierarchy(data: Record<string, unknown>[], config: ChartConfig): HierarchyData {
  const rootName = config.yAxis ? formatFieldLabel(config.yAxis.field) : 'Total'
  if (!config.xAxis || !config.yAxis || data.length === 0)
    return { root: { name: rootName, children: [] }, dropped: [], folded: 0 }
  const all = collectLeaves(data, config)
  const dropped = all.filter(l => !(l.value > 0)).map(l => (l.parent ? `${l.parent} / ${l.category}` : l.category))
  const { kept, folded } = foldSmallLeaves(all.filter(l => l.value > 0))
  const byParent = new Map<string, HierarchyNode[]>()
  for (const leaf of kept) {
    const node = { name: leaf.category, value: leaf.value }
    const siblings = byParent.get(leaf.parent)
    if (siblings)
      siblings.push(node)
    else
      byParent.set(leaf.parent, [node])
  }
  const children = config.seriesField
    ? Array.from(byParent, ([name, leaves]) => ({ name, children: leaves }))
    : byParent.get('') ?? []
  return { root: { name: rootName, children }, dropped, folded }
}

// ---------------------------------------------------------------------------
// Choropleth
// ---------------------------------------------------------------------------

export interface ChoroplethData extends RegionMatchResult<number> {
  min: number
  max: number
}

/** Aggregate the measure per region label and match the labels onto a map. */
export function processChartDataForChoropleth(data: Record<string, unknown>[], config: ChartConfig): ChoroplethData {
  const geography = getEffectiveChartOptions(config).geography ?? 'auto'
  const entries = config.xAxis && config.yAxis
    ? aggregateByCategory(data, config.xAxis.field, config.yAxis.field, config.yAxis.aggregation)
    : []
  const result = matchRegions(entries.map(e => ({ label: e.category, value: e.value })), geography)
  const values = result.regions.map((r: MatchedRegion<number>) => r.value)
  return {
    ...result,
    min: values.length ? Math.min(...values) : 0,
    max: values.length ? Math.max(...values) : 0,
  }
}

/** A short, human sentence about labels a choropleth could not place, or `null`. */
export function describeUnmatchedRegions(result: Pick<ChoroplethData, 'unmatched' | 'geography'>, limit = 5): string | null {
  const { unmatched, geography } = result
  if (unmatched.length === 0)
    return null
  const map = geography === 'us-states' ? 'US states map' : 'world map'
  const shown = unmatched.slice(0, limit).map(l => `"${l}"`).join(', ')
  const more = unmatched.length > limit ? ` and ${unmatched.length - limit} more` : ''
  const noun = unmatched.length === 1 ? 'label' : 'labels'
  return `${unmatched.length} ${noun} not found on the ${map}: ${shown}${more}. Use country or state names, ISO / postal codes, or regions like EMEA, APAC, LATAM.`
}

// ---------------------------------------------------------------------------
// Slope
// ---------------------------------------------------------------------------

export interface SlopeRow {
  label: string
  start: number
  end: number
  /** end / start - 1, or `null` when the start is zero */
  change: number | null
}

export interface SlopeData {
  from: string
  to: string
  rows: SlopeRow[]
  /** Periods between the first and last that the chart leaves out */
  skippedPeriods: string[]
}

/**
 * First vs last period per category. Periods are the series values in label
 * order (years, quarters and months sort chronologically).
 */
export function processChartDataForSlope(data: Record<string, unknown>[], config: ChartConfig): SlopeData | null {
  if (!config.xAxis || !config.yAxis || !config.seriesField)
    return null
  const sorted = { ...config, options: { ...config.options, sortOrder: 'label-asc' as const } }
  let chart = processChartData(data, sorted)
  // A slope compares two periods across many items. Two x values against many series means the
  // fields came the other way round (periods on x, items as series), so read them that way.
  if (chart.categories.length === 2 && chart.series.length > 2)
    chart = processChartData(data, { ...sorted, xAxis: { ...config.seriesField, role: 'dimension' }, seriesField: { ...config.xAxis, role: 'dimension' } })
  const periods = chart.series.map(s => s.name).sort(compareLabels)
  if (periods.length < 2)
    return null
  const first = chart.series.find(s => s.name === periods[0])!
  const last = chart.series.find(s => s.name === periods.at(-1))!
  const rows = chart.categories
    .map((label, i): SlopeRow => {
      const start = first.data[i] ?? 0
      const end = last.data[i] ?? 0
      return { label, start, end, change: start !== 0 ? end / start - 1 : null }
    })
    .filter(r => r.start !== 0 || r.end !== 0)
    .sort((a, b) => b.end - a.end)
  return { from: first.name, to: last.name, rows, skippedPeriods: periods.slice(1, -1) }
}

// ---------------------------------------------------------------------------
// Waterfall (bridge)
// ---------------------------------------------------------------------------

export interface WaterfallStep {
  label: string
  delta: number
  start: number
  end: number
  kind: 'start' | 'increase' | 'decrease' | 'total'
}

export interface WaterfallData {
  steps: WaterfallStep[]
  min: number
  max: number
  netTotal: number
}

const TOTAL_LABEL_RE = /^(?:total|net|ending|final|net\s+sales|net\s+revenue|net\s+mrr|ending\s+mrr)$/i

/** Builds cumulative bridge steps starting at 0, appending a grounded Net/Total column unless already present. */
export function processChartDataForWaterfall(data: Record<string, unknown>[], config: ChartConfig): WaterfallData {
  const empty: WaterfallData = { steps: [], min: 0, max: 0, netTotal: 0 }
  if (!config.xAxis || !config.yAxis || data.length === 0)
    return empty
  const entries = sortCategoryEntries(config, aggregateByCategory(data, config.xAxis.field, config.yAxis.field, config.yAxis.aggregation))
  if (entries.length === 0)
    return empty

  const steps: WaterfallStep[] = []
  let running = 0
  entries.forEach((entry, idx) => {
    const isExplicitTotal = idx > 0 && idx === entries.length - 1 && TOTAL_LABEL_RE.test(entry.category.trim())
    if (isExplicitTotal) {
      steps.push({ label: entry.category, delta: entry.value, start: 0, end: entry.value, kind: 'total' })
      running = entry.value
      return
    }
    const start = idx === 0 ? 0 : running
    const end = start + entry.value
    steps.push({
      label: entry.category,
      delta: entry.value,
      start,
      end,
      kind: idx === 0 ? 'start' : entry.value >= 0 ? 'increase' : 'decrease',
    })
    running = end
  })

  if (steps.length > 1 && steps[steps.length - 1].kind !== 'total') {
    steps.push({ label: 'Total', delta: running, start: 0, end: running, kind: 'total' })
  }

  const allY = steps.flatMap(s => [s.start, s.end, 0])
  return {
    steps,
    min: Math.min(0, ...allY),
    max: Math.max(0, ...allY),
    netTotal: running,
  }
}

// ---------------------------------------------------------------------------
// Lollipop & Dumbbell
// ---------------------------------------------------------------------------

export const LOLLIPOP_MAX_ROWS = 36

export interface LollipopRow {
  label: string
  value: number
  /** Optional comparison value (from `targetField` or 2nd series) turning the chart into a dumbbell. */
  compare?: number
  delta?: number
}

export interface LollipopData {
  rows: LollipopRow[]
  mode: 'lollipop' | 'dumbbell'
  primaryLabel: string
  compareLabel?: string
  min: number
  max: number
  truncated: number
}

export function processChartDataForLollipop(data: Record<string, unknown>[], config: ChartConfig): LollipopData {
  const primaryLabel = config.yAxis?.label || (config.yAxis ? formatFieldLabel(config.yAxis.field) : 'Value')
  const empty: LollipopData = { rows: [], mode: 'lollipop', primaryLabel, min: 0, max: 0, truncated: 0 }
  if (!config.xAxis || !config.yAxis || data.length === 0)
    return empty

  // Dumbbell via 2-value seriesField (e.g. 2025 vs 2026)
  if (config.seriesField && !config.targetField) {
    const slope = processChartDataForSlope(data, config)
    if (slope && slope.rows.length > 0) {
      const kept = slope.rows.slice(0, LOLLIPOP_MAX_ROWS)
      const rows: LollipopRow[] = kept.map(r => ({
        label: r.label,
        value: r.end,
        compare: r.start,
        delta: r.end - r.start,
      }))
      const vals = rows.flatMap(r => [r.value, r.compare ?? 0])
      return {
        rows,
        mode: 'dumbbell',
        primaryLabel: slope.to,
        compareLabel: slope.from,
        min: Math.min(0, ...vals),
        max: Math.max(0, ...vals),
        truncated: Math.max(0, slope.rows.length - kept.length),
      }
    }
  }

  const actuals = sortCategoryEntries(config, aggregateByCategory(data, config.xAxis.field, config.yAxis.field, config.yAxis.aggregation))
  const targets = config.targetField
    ? new Map(aggregateByCategory(data, config.xAxis.field, config.targetField.field, config.targetField.aggregation).map(e => [e.category, e.value]))
    : null
  const kept = actuals.slice(0, LOLLIPOP_MAX_ROWS)
  const rows: LollipopRow[] = kept.map((entry) => {
    const compare = targets?.get(entry.category)
    return {
      label: entry.category,
      value: entry.value,
      ...(compare !== undefined ? { compare, delta: entry.value - compare } : {}),
    }
  })
  const vals = rows.flatMap(r => [r.value, ...(r.compare !== undefined ? [r.compare] : [])])
  return {
    rows,
    mode: targets ? 'dumbbell' : 'lollipop',
    primaryLabel,
    compareLabel: config.targetField ? (config.targetField.label || formatFieldLabel(config.targetField.field)) : undefined,
    min: Math.min(0, ...vals),
    max: Math.max(0, ...vals),
    truncated: Math.max(0, actuals.length - kept.length),
  }
}

// ---------------------------------------------------------------------------
// Marimekko (variable-width 100% stacked mosaic)
// ---------------------------------------------------------------------------

export interface MarimekkoTile {
  series: string
  value: number
  /** 0..1 share within this column */
  y0: number
  y1: number
  shareOfColumn: number
  shareOfTotal: number
}

export interface MarimekkoColumn {
  label: string
  total: number
  /** 0..1 horizontal position */
  x0: number
  x1: number
  widthShare: number
  tiles: MarimekkoTile[]
}

export interface MarimekkoData {
  columns: MarimekkoColumn[]
  seriesNames: string[]
  grandTotal: number
}

export function processChartDataForMarimekko(data: Record<string, unknown>[], config: ChartConfig): MarimekkoData {
  const empty: MarimekkoData = { columns: [], seriesNames: [], grandTotal: 0 }
  if (!config.xAxis || !config.yAxis || data.length === 0)
    return empty
  const chart = processChartData(data, config)
  if (chart.categories.length === 0 || chart.series.length === 0)
    return empty

  const colSpecs = chart.categories.map((label, ci) => {
    const rawTiles = chart.series.map(s => ({ series: s.name, value: Math.max(0, s.data[ci] ?? 0) }))
    const total = rawTiles.reduce((sum, t) => sum + t.value, 0)
    return { label, total, rawTiles }
  }).filter(c => c.total > 0)

  const grandTotal = colSpecs.reduce((sum, c) => sum + c.total, 0)
  if (grandTotal <= 0)
    return empty

  let xCursor = 0
  const columns: MarimekkoColumn[] = colSpecs.map((col) => {
    const widthShare = col.total / grandTotal
    const x0 = xCursor
    const x1 = xCursor + widthShare
    xCursor = x1

    let yCursor = 0
    const tiles: MarimekkoTile[] = col.rawTiles
      .filter(t => t.value > 0)
      .map((t) => {
        const shareOfColumn = t.value / col.total
        const y0 = yCursor
        const y1 = yCursor + shareOfColumn
        yCursor = y1
        return {
          series: t.series,
          value: t.value,
          y0,
          y1,
          shareOfColumn,
          shareOfTotal: t.value / grandTotal,
        }
      })

    return { label: col.label, total: col.total, x0, x1, widthShare, tiles }
  })

  return { columns, seriesNames: chart.series.map(s => s.name), grandTotal }
}

// ---------------------------------------------------------------------------
// Sankey / Alluvial Flow
// ---------------------------------------------------------------------------

export interface SankeyNodeData {
  id: string
  label: string
  stage: number
  value: number
}

export interface SankeyLinkData {
  source: string
  target: string
  value: number
}

export interface SankeyData {
  nodes: SankeyNodeData[]
  links: SankeyLinkData[]
  totalFlow: number
  stages: number
}

function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw))
    return raw
  if (typeof raw === 'string' && raw.trim() !== '') {
    const n = Number(raw.replace(/[$,€£¥%\s]/g, ''))
    if (Number.isFinite(n))
      return n
  }
  return null
}

export function processChartDataForSankey(data: Record<string, unknown>[], config: ChartConfig): SankeyData {
  const empty: SankeyData = { nodes: [], links: [], totalFlow: 0, stages: 0 }
  const srcField = config.xAxis?.field
  const tgtField = config.seriesField?.field ?? config.colorField?.field
  const valField = config.yAxis?.field
  if (!srcField || !tgtField || !valField || data.length === 0)
    return empty

  const linkTotals = new Map<string, { source: string, target: string, value: number }>()
  for (const row of data) {
    const rawSrc = String(row[srcField] ?? '').trim()
    const rawTgt = String(row[tgtField] ?? '').trim()
    const val = toFiniteNumber(row[valField])
    if (!rawSrc || !rawTgt || val === null || val <= 0 || rawSrc === rawTgt)
      continue
    const key = `${rawSrc}\u0000${rawTgt}`
    const existing = linkTotals.get(key)
    if (existing)
      existing.value += val
    else
      linkTotals.set(key, { source: rawSrc, target: rawTgt, value: val })
  }

  const rawLinks = [...linkTotals.values()].sort((a, b) => b.value - a.value).slice(0, 80)
  if (rawLinks.length === 0)
    return empty

  // Assign topological stage (longest path from root sources; cycle-safe via visited guard).
  const nodeIds = new Set<string>()
  const incoming = new Map<string, string[]>()
  const outgoing = new Map<string, string[]>()
  for (const l of rawLinks) {
    nodeIds.add(l.source)
    nodeIds.add(l.target)
    incoming.set(l.target, [...(incoming.get(l.target) ?? []), l.source])
    outgoing.set(l.source, [...(outgoing.get(l.source) ?? []), l.target])
  }

  const stageByNode = new Map<string, number>()
  const computeStage = (id: string, stack: Set<string>): number => {
    const cached = stageByNode.get(id)
    if (cached !== undefined)
      return cached
    if (stack.has(id))
      return 0
    stack.add(id)
    const preds = incoming.get(id) ?? []
    const depth = preds.length === 0 ? 0 : Math.max(...preds.map(p => computeStage(p, stack) + 1))
    stack.delete(id)
    stageByNode.set(id, depth)
    return depth
  }
  for (const id of nodeIds)
    computeStage(id, new Set())

  // Filter any back-edges (source.stage >= target.stage) so layout stays strictly left-to-right.
  const links = rawLinks.filter(l => (stageByNode.get(l.source) ?? 0) < (stageByNode.get(l.target) ?? 0))
  if (links.length === 0)
    return empty

  const inSum = new Map<string, number>()
  const outSum = new Map<string, number>()
  for (const l of links) {
    outSum.set(l.source, (outSum.get(l.source) ?? 0) + l.value)
    inSum.set(l.target, (inSum.get(l.target) ?? 0) + l.value)
  }

  const maxStage = Math.max(...[...nodeIds].map(id => stageByNode.get(id) ?? 0))
  // Push pure sinks (no outgoing links) to the rightmost column for clean alluvial alignment.
  const nodes: SankeyNodeData[] = [...nodeIds]
    .filter(id => (inSum.get(id) ?? 0) > 0 || (outSum.get(id) ?? 0) > 0)
    .map((id) => {
      const hasOut = (outgoing.get(id) ?? []).some(t => links.some(l => l.source === id && l.target === t))
      const stage = !hasOut && maxStage > 0 ? maxStage : (stageByNode.get(id) ?? 0)
      return {
        id,
        label: id,
        stage,
        value: Math.max(inSum.get(id) ?? 0, outSum.get(id) ?? 0),
      }
    })

  const rootTotal = nodes.filter(n => n.stage === 0).reduce((s, n) => s + n.value, 0)
  return {
    nodes,
    links,
    totalFlow: rootTotal || links.reduce((s, l) => s + l.value, 0),
    stages: maxStage + 1,
  }
}

// ---------------------------------------------------------------------------
// Streamgraph / 100% Stacked Area
// ---------------------------------------------------------------------------

export interface StreamgraphData {
  categories: string[]
  seriesNames: string[]
  /** One object per category: `{ category, [seriesName]: number }` */
  matrix: Array<Record<string, number>>
  totals: number[]
  grandTotal: number
  mode: 'normalize' | 'zero' | 'wiggle'
}

export function processChartDataForStreamgraph(data: Record<string, unknown>[], config: ChartConfig): StreamgraphData {
  const mode = config.options?.stackMode ?? 'normalize'
  const empty: StreamgraphData = { categories: [], seriesNames: [], matrix: [], totals: [], grandTotal: 0, mode }
  if (!config.xAxis || !config.yAxis || data.length === 0)
    return empty
  const chart = processChartData(data, {
    ...config,
    options: { ...config.options, sortOrder: config.options?.sortOrder ?? 'label-asc' },
  })
  if (chart.categories.length === 0 || chart.series.length === 0)
    return empty

  const seriesNames = chart.series.map(s => s.name)
  const totals: number[] = []
  const matrix = chart.categories.map((_, ci) => {
    const row: Record<string, number> = {}
    let sum = 0
    for (const s of chart.series) {
      const v = Math.max(0, s.data[ci] ?? 0)
      row[s.name] = v
      sum += v
    }
    totals.push(sum)
    return row
  })
  return {
    categories: chart.categories,
    seriesNames,
    matrix,
    totals,
    grandTotal: totals.reduce((a, b) => a + b, 0),
    mode,
  }
}

// ---------------------------------------------------------------------------
// Distribution (Box Plot + Tukey Whiskers + Beeswarm/Jitter Points)
// ---------------------------------------------------------------------------

export interface BoxplotGroup {
  label: string
  count: number
  min: number
  q1: number
  median: number
  q3: number
  max: number
  mean: number
  whiskerLow: number
  whiskerHigh: number
  outliers: number[]
  /** Sampled raw points (up to 80 per group) for subtle beeswarm/strip overlay. */
  points: number[]
}

export interface BoxplotData {
  groups: BoxplotGroup[]
  min: number
  max: number
  totalCount: number
}

function quantileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0)
    return 0
  const idx = (sorted.length - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi)
    return sorted[lo]
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

export function processChartDataForBoxplot(data: Record<string, unknown>[], config: ChartConfig): BoxplotData {
  const empty: BoxplotData = { groups: [], min: 0, max: 0, totalCount: 0 }
  const valField = config.yAxis?.field
  if (!valField || data.length === 0)
    return empty
  const groupField = config.xAxis?.field

  const buckets = new Map<string, number[]>()
  for (const row of data) {
    const v = toFiniteNumber(row[valField])
    if (v === null)
      continue
    const key = groupField ? String(row[groupField] ?? '(empty)') : formatFieldLabel(valField)
    const arr = buckets.get(key)
    if (arr)
      arr.push(v)
    else
      buckets.set(key, [v])
  }

  const groups: BoxplotGroup[] = []
  let globalMin = Infinity
  let globalMax = -Infinity
  let totalCount = 0

  for (const [label, values] of buckets) {
    if (values.length === 0)
      continue
    const sorted = [...values].sort((a, b) => a - b)
    const min = sorted[0]
    const max = sorted[sorted.length - 1]
    const q1 = quantileSorted(sorted, 0.25)
    const median = quantileSorted(sorted, 0.5)
    const q3 = quantileSorted(sorted, 0.75)
    const iqr = q3 - q1
    const lowFence = q1 - 1.5 * iqr
    const highFence = q3 + 1.5 * iqr
    const inliers = sorted.filter(v => v >= lowFence && v <= highFence)
    const whiskerLow = inliers.length ? inliers[0] : min
    const whiskerHigh = inliers.length ? inliers[inliers.length - 1] : max
    const outliers = sorted.filter(v => v < lowFence || v > highFence)
    const mean = sorted.reduce((a, b) => a + b, 0) / sorted.length
    const stride = Math.max(1, Math.ceil(sorted.length / 80))
    const points = sorted.filter((_, idx) => idx % stride === 0)

    globalMin = Math.min(globalMin, min)
    globalMax = Math.max(globalMax, max)
    totalCount += sorted.length
    groups.push({ label, count: sorted.length, min, q1, median, q3, max, mean, whiskerLow, whiskerHigh, outliers, points })
  }

  const sortOrder = config.options?.sortOrder ?? 'value-desc'
  if (sortOrder === 'value-desc')
    groups.sort((a, b) => b.median - a.median)
  else if (sortOrder === 'value-asc')
    groups.sort((a, b) => a.median - b.median)
  else if (sortOrder === 'label-asc')
    groups.sort((a, b) => a.label.localeCompare(b.label))
  else if (sortOrder === 'label-desc')
    groups.sort((a, b) => b.label.localeCompare(a.label))

  return {
    groups: groups.slice(0, 24),
    min: Number.isFinite(globalMin) ? globalMin : 0,
    max: Number.isFinite(globalMax) ? globalMax : 0,
    totalCount,
  }
}

// ---------------------------------------------------------------------------
// Bump Chart (Rank Over Time)
// ---------------------------------------------------------------------------

export interface BumpPoint {
  period: string
  periodIndex: number
  rank: number
  value: number
}

export interface BumpSeries {
  name: string
  points: BumpPoint[]
  startRank: number
  endRank: number
  /** Positive = improved (e.g. #4 -> #1 = +3). */
  rankGain: number
}

export interface BumpData {
  periods: string[]
  series: BumpSeries[]
  maxRank: number
}

export function processChartDataForBump(data: Record<string, unknown>[], config: ChartConfig): BumpData {
  const empty: BumpData = { periods: [], series: [], maxRank: 0 }
  if (!config.xAxis || !config.yAxis || !config.seriesField || data.length === 0)
    return empty
  const chart = processChartData(data, {
    ...config,
    options: { ...config.options, sortOrder: config.options?.sortOrder ?? 'label-asc' },
  })
  if (chart.categories.length < 2 || chart.series.length < 2)
    return empty

  const periods = chart.categories
  const pointsBySeries = new Map<string, BumpPoint[]>(chart.series.map(s => [s.name, []]))

  periods.forEach((period, pi) => {
    const ranked = chart.series
      .map(s => ({ name: s.name, value: s.data[pi] ?? 0 }))
      .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name))
    ranked.forEach((entry, idx) => {
      pointsBySeries.get(entry.name)?.push({
        period,
        periodIndex: pi,
        rank: idx + 1,
        value: entry.value,
      })
    })
  })

  const series: BumpSeries[] = [...pointsBySeries.entries()]
    .map(([name, points]) => {
      const startRank = points[0]?.rank ?? 1
      const endRank = points[points.length - 1]?.rank ?? startRank
      return { name, points, startRank, endRank, rankGain: startRank - endRank }
    })
    .sort((a, b) => a.endRank - b.endRank)
    .slice(0, 14)

  return { periods, series, maxRank: series.length }
}

// ---------------------------------------------------------------------------
// Calendar Heatmap (Daily Activity Grid & Gap Detection)
// ---------------------------------------------------------------------------

export interface CalendarCell {
  iso: string
  year: number
  month: number
  dayOfWeek: number
  weekIndex: number
  value: number
}

export interface CalendarYearData {
  year: number
  cells: CalendarCell[]
  weeks: number
  missingDays: number
}

export interface CalendarData {
  years: CalendarYearData[]
  min: number
  max: number
  totalDays: number
}

function parseIsoDay(raw: unknown): Date | null {
  if (raw instanceof Date && !Number.isNaN(raw.getTime()))
    return new Date(Date.UTC(raw.getUTCFullYear(), raw.getUTCMonth(), raw.getUTCDate()))
  const s = String(raw ?? '').trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s)
  if (m)
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  const parsed = Date.parse(s)
  if (!Number.isNaN(parsed)) {
    const d = new Date(parsed)
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  }
  return null
}

export function processChartDataForCalendar(data: Record<string, unknown>[], config: ChartConfig): CalendarData {
  const empty: CalendarData = { years: [], min: 0, max: 0, totalDays: 0 }
  const dateField = config.xAxis?.field
  const valField = config.yAxis?.field
  if (!dateField || !valField || data.length === 0)
    return empty

  const daily = new Map<string, { date: Date, sum: number, count: number }>()
  for (const row of data) {
    const d = parseIsoDay(row[dateField])
    const v = toFiniteNumber(row[valField])
    if (!d || v === null)
      continue
    const iso = d.toISOString().slice(0, 10)
    const cur = daily.get(iso)
    if (cur) {
      cur.sum += v
      cur.count += 1
    }
    else {
      daily.set(iso, { date: d, sum: v, count: 1 })
    }
  }
  if (daily.size === 0)
    return empty

  const agg = config.yAxis?.aggregation ?? 'sum'
  const byYear = new Map<number, CalendarCell[]>()
  let min = Infinity
  let max = -Infinity

  for (const [iso, entry] of daily) {
    const value = agg === 'avg' ? entry.sum / entry.count : agg === 'count' ? entry.count : entry.sum
    const year = entry.date.getUTCFullYear()
    const jan1 = new Date(Date.UTC(year, 0, 1))
    const jan1Dow = (jan1.getUTCDay() + 6) % 7 // Monday = 0
    const dayOfYear = Math.floor((entry.date.getTime() - jan1.getTime()) / 86_400_000)
    const weekIndex = Math.floor((dayOfYear + jan1Dow) / 7)
    const dayOfWeek = (entry.date.getUTCDay() + 6) % 7
    min = Math.min(min, value)
    max = Math.max(max, value)
    const list = byYear.get(year) ?? []
    list.push({ iso, year, month: entry.date.getUTCMonth(), dayOfWeek, weekIndex, value })
    byYear.set(year, list)
  }

  const years: CalendarYearData[] = [...byYear.entries()]
    .sort((a, b) => b[0] - a[0])
    .slice(0, 3)
    .map(([year, cells]) => {
      cells.sort((a, b) => a.iso.localeCompare(b.iso))
      const first = parseIsoDay(cells[0].iso)!
      const last = parseIsoDay(cells[cells.length - 1].iso)!
      const spanDays = Math.max(1, Math.round((last.getTime() - first.getTime()) / 86_400_000) + 1)
      const weeks = Math.max(...cells.map(c => c.weekIndex)) + 1
      return { year, cells, weeks, missingDays: Math.max(0, spanDays - cells.length) }
    })

  return {
    years,
    min: Number.isFinite(min) ? min : 0,
    max: Number.isFinite(max) ? max : 0,
    totalDays: daily.size,
  }
}

// ---------------------------------------------------------------------------
// Force-Directed Network Graph
// ---------------------------------------------------------------------------

export interface NetworkNodeData {
  id: string
  label: string
  degree: number
  weight: number
  group: number
}

export interface NetworkLinkData {
  source: string
  target: string
  value: number
}

export interface NetworkData {
  nodes: NetworkNodeData[]
  links: NetworkLinkData[]
  totalWeight: number
}

export function processChartDataForNetwork(data: Record<string, unknown>[], config: ChartConfig): NetworkData {
  const empty: NetworkData = { nodes: [], links: [], totalWeight: 0 }
  const srcField = config.xAxis?.field
  const tgtField = config.seriesField?.field ?? config.colorField?.field
  const valField = config.yAxis?.field
  if (!srcField || !tgtField || data.length === 0)
    return empty

  const edgeMap = new Map<string, NetworkLinkData>()
  for (const row of data) {
    const a = String(row[srcField] ?? '').trim()
    const b = String(row[tgtField] ?? '').trim()
    if (!a || !b || a === b)
      continue
    const w = valField ? (toFiniteNumber(row[valField]) ?? 1) : 1
    if (w <= 0)
      continue
    const [u, v] = a < b ? [a, b] : [b, a]
    const key = `${u}\u0000${v}`
    const cur = edgeMap.get(key)
    if (cur)
      cur.value += w
    else
      edgeMap.set(key, { source: a, target: b, value: w })
  }

  const links = [...edgeMap.values()].sort((a, b) => b.value - a.value).slice(0, 90)
  if (links.length === 0)
    return empty

  const stats = new Map<string, { degree: number, weight: number }>()
  for (const l of links) {
    for (const id of [l.source, l.target]) {
      const s = stats.get(id) ?? { degree: 0, weight: 0 }
      s.degree += 1
      s.weight += l.value
      stats.set(id, s)
    }
  }

  // Assign connected-component group IDs so clusters get cohesive colors.
  const adj = new Map<string, string[]>()
  for (const l of links) {
    adj.set(l.source, [...(adj.get(l.source) ?? []), l.target])
    adj.set(l.target, [...(adj.get(l.target) ?? []), l.source])
  }
  const groupByNode = new Map<string, number>()
  let nextGroup = 0
  for (const id of stats.keys()) {
    if (groupByNode.has(id))
      continue
    const queue = [id]
    groupByNode.set(id, nextGroup)
    while (queue.length > 0) {
      const cur = queue.shift()!
      for (const nb of adj.get(cur) ?? []) {
        if (!groupByNode.has(nb)) {
          groupByNode.set(nb, nextGroup)
          queue.push(nb)
        }
      }
    }
    nextGroup++
  }

  const nodes: NetworkNodeData[] = [...stats.entries()]
    .map(([id, s]) => ({ id, label: id, degree: s.degree, weight: s.weight, group: groupByNode.get(id) ?? 0 }))
    .sort((a, b) => b.weight - a.weight)

  return {
    nodes,
    links,
    totalWeight: links.reduce((sum, l) => sum + l.value, 0),
  }
}
