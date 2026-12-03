/**
 * Editorial layer for the D3 charts: a one-line takeaway headline, a dek that
 * says how to read the chart, and the marks worth calling out. Everything is
 * computed from the same aggregates the chart draws, so the words can be
 * checked against the picture (and the grid) — no model writes them.
 */
import type { ChartConfig } from '../types/index.js'
import {
  processChartDataForBoxplot,
  processChartDataForBullet,
  processChartDataForBump,
  processChartDataForCalendar,
  processChartDataForChoropleth,
  processChartDataForHierarchy,
  processChartDataForLollipop,
  processChartDataForMarimekko,
  processChartDataForNetwork,
  processChartDataForSankey,
  processChartDataForSlope,
  processChartDataForStreamgraph,
  processChartDataForWaterfall,
} from './d3-data.js'
import { formatCompactChartValue, inferChartValueFormat, resolveChartPercentScale } from './d3-theme.js'
import { regionDisplayName } from './geo.js'
import { formatFieldLabel, processChartData } from './index.js'

export interface ChartStory {
  /** Small label above the headline naming what is measured: "Bookings by country" */
  kicker: string
  headline: string
  dek: string
  /** How the numbers were computed, for the footnote: "Bookings: sum of bookings" */
  footnote: string
  /** Category / region labels the chart should annotate, most important first */
  callouts: string[]
}

/** Lowercase measure noun for sentences: "bookings", "revenue". */
function measureNoun(config: ChartConfig): string {
  const field = config.yAxis
  if (!field)
    return 'value'
  return (field.label || formatFieldLabel(field.field)).toLowerCase()
}

/** "products", "countries", "categories": the X field as a plural noun for counts in headlines. */
export function categoryNoun(config: ChartConfig, count: number): string {
  const field = config.xAxis
  const word = field ? (field.label || formatFieldLabel(field.field)).toLowerCase() : 'item'
  if (count === 1 || word.endsWith('s'))
    return word
  if (/[^aeiou]y$/.test(word))
    return `${word.slice(0, -1)}ies`
  return /(?:x|ch|sh)$/.test(word) ? `${word}es` : `${word}s`
}

function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : '0%'
}

let activeStoryPercentScale: 1 | 100 = 1

/** Compact numbers in the chart's own value format, so the headline matches the labels. */
function compact(config: ChartConfig, value: number): string {
  const fmt = config.options?.valueFormat ?? inferChartValueFormat(config.yAxis?.field, config.options?.title, config.yAxis?.aggregation)
  return formatCompactChartValue(value, fmt, fmt === 'percent' ? activeStoryPercentScale : 1)
}

/**
 * A shared leading word ("Acme ") that every label repeats, so charts can drop it
 * from tight labels. Needs 3+ labels and leaves every label non-empty.
 */
export function commonLabelPrefix(labels: string[]): string {
  if (labels.length < 3)
    return ''
  let prefix = labels[0]
  for (const label of labels.slice(1)) {
    while (prefix && !label.startsWith(prefix))
      prefix = prefix.slice(0, -1)
  }
  const cut = prefix.lastIndexOf(' ')
  if (cut <= 0)
    return ''
  const wordPrefix = prefix.slice(0, cut + 1)
  return labels.every(l => l.length > wordPrefix.length) ? wordPrefix : ''
}

/** Ranked category totals across series. */
function rankedTotals(data: Record<string, unknown>[], config: ChartConfig): Array<{ label: string, value: number }> {
  const chart = processChartData(data, config)
  return chart.categories
    .map((label, i) => ({ label, value: chart.series.reduce((sum, s) => sum + (s.data[i] ?? 0), 0) }))
    .sort((a, b) => b.value - a.value)
}

function choroplethStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const map = processChartDataForChoropleth(data, config)
  const ranked = [...map.regions].sort((a, b) => b.value - a.value)
  if (ranked.length === 0)
    return null
  const noun = measureNoun(config)
  const [top] = ranked
  const low = ranked.at(-1)!
  const topName = regionDisplayName(top)
  const total = ranked.reduce((sum, r) => sum + r.value, 0)
  const headline = ranked.length === 1
    ? `${topName}: ${compact(config, top.value)} ${noun}`
    : low.value > 0 && top.value / low.value >= 1.5
      ? `${topName} leads with ${compact(config, top.value)} ${noun}, ${(top.value / low.value).toFixed(1)}× ${regionDisplayName(low)}`
      : `${topName} leads with ${compact(config, top.value)} ${noun}, ${pct(top.value, total)} of the total`
  const place = map.geography === 'us-states' ? 'states' : ranked.some(r => r.kind === 'region') ? 'regions' : 'countries'
  return {
    headline,
    dek: `${ranked.length} ${place} shaded by ${noun}; darker means more.`,
    callouts: ranked.slice(0, 3).map(r => r.label),
  }
}

function bulletStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const bullet = processChartDataForBullet(data, config)
  if (bullet.rows.length === 0)
    return null
  const noun = measureNoun(config)
  const withTarget = bullet.rows.filter(r => r.target !== null && r.target > 0)
  if (withTarget.length === 0) {
    const [top] = bullet.rows
    return {
      headline: `${top.label} leads with ${compact(config, top.value)} ${noun}`,
      dek: 'Bands mark the bottom, middle and top thirds of all rows.',
      callouts: [top.label],
    }
  }
  const attainment = withTarget
    .map(r => ({ label: r.label, ratio: r.value / r.target! }))
    .sort((a, b) => b.ratio - a.ratio)
  const met = attainment.filter(a => a.ratio >= 1).length
  const best = attainment[0]
  const worst = attainment.at(-1)!
  const head = `${met} of ${attainment.length} beat target`
  const detail = attainment.length > 1
    ? `${best.label} leads at ${pct(best.ratio, 1)}; ${worst.label} trails at ${pct(worst.ratio, 1)}`
    : `${best.label} is at ${pct(best.ratio, 1)}`
  return {
    headline: `${head}. ${detail}`,
    dek: `Bars show ${noun}, ticks the target; bands mark under 80%, 80–100% and over target.`,
    callouts: attainment.length > 1 ? [best.label, worst.label] : [best.label],
  }
}

function radialBarStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const ranked = rankedTotals(data, config)
  if (ranked.length === 0)
    return null
  const total = ranked.reduce((sum, r) => sum + r.value, 0)
  const [top] = ranked
  return {
    headline: `${top.label} leads: ${pct(top.value, total)} of ${measureNoun(config)} across ${ranked.length} ${categoryNoun(config, ranked.length)}`,
    dek: config.seriesField ? `Each bar stacks ${formatFieldLabel(config.seriesField.field).toLowerCase()}; longer is more.` : 'Longer bars are larger; sorted clockwise from the top.',
    callouts: [top.label],
  }
}

function radialAreaStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const chart = processChartData(data, config)
  if (chart.categories.length < 3)
    return null
  const totals = chart.categories.map((label, i) => ({ label, value: chart.series.reduce((sum, s) => sum + (s.data[i] ?? 0), 0) }))
  const peak = totals.reduce((a, b) => (b.value > a.value ? b : a))
  const trough = totals.reduce((a, b) => (b.value < a.value ? b : a))
  const noun = measureNoun(config)
  const drop = peak.value > 0 ? Math.round((1 - trough.value / peak.value) * 100) : 0
  let dek = `Each spoke is a ${formatFieldLabel(config.xAxis!.field).toLowerCase()}; distance from the centre is ${noun}.`
  if (chart.series.length > 1)
    dek += ' Peak and low are for all series combined.'
  if (chart.series.length === 2) {
    const [a, b] = chart.series.map(s => s.data.reduce<number>((x, y) => x + (y ?? 0), 0))
    const change = b > 0 ? Math.round(((a - b) / b) * 100) : 0
    dek += ` ${chart.series[0].name} vs ${chart.series[1].name}: ${change >= 0 ? '+' : ''}${change}% overall.`
  }
  return {
    headline: `${formatFieldLabel(noun)} peak in ${peak.label} and bottom out in ${trough.label}, ${drop}% lower`,
    dek,
    callouts: [peak.label, trough.label],
  }
}

function hierarchyStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const { root } = processChartDataForHierarchy(data, config)
  const branches = root.children ?? []
  if (branches.length === 0)
    return null
  const noun = measureNoun(config)
  const sizeOf = (n: typeof branches[number]): number => n.value ?? (n.children ?? []).reduce((s, c) => s + (c.value ?? 0), 0)
  const total = branches.reduce((s, b) => s + sizeOf(b), 0)
  if (config.seriesField) {
    const top = [...branches].sort((a, b) => sizeOf(b) - sizeOf(a))[0]
    const leaf = [...(top.children ?? [])].sort((a, b) => (b.value ?? 0) - (a.value ?? 0))[0]
    return {
      headline: `${top.name} is ${pct(sizeOf(top), total)} of ${noun}${leaf ? `; ${leaf.name} alone is ${pct(leaf.value ?? 0, total)}` : ''}`,
      dek: `Area is ${noun}, grouped by ${formatFieldLabel(config.seriesField.field).toLowerCase()}.`,
      callouts: [top.name, ...(leaf ? [leaf.name] : [])],
    }
  }
  const ranked = [...branches].sort((a, b) => sizeOf(b) - sizeOf(a))
  const topN = Math.min(3, ranked.length)
  const share = pct(ranked.slice(0, topN).reduce((s, b) => s + sizeOf(b), 0), total)
  return {
    headline: `The top ${topN} of ${ranked.length} ${categoryNoun(config, ranked.length)} make up ${share} of ${noun}`,
    dek: `Area is ${noun}.`,
    callouts: ranked.slice(0, topN).map(b => b.name),
  }
}

function signedPct(change: number): string {
  const rounded = Math.round(change * 100)
  return `${rounded >= 0 ? '+' : ''}${rounded}%`
}

function slopeStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const slope = processChartDataForSlope(data, config)
  if (!slope || slope.rows.length === 0)
    return null
  const comparable = slope.rows.filter(r => r.change !== null)
  const grew = slope.rows.filter(r => r.end > r.start).length
  const ranked = [...comparable].sort((a, b) => b.change! - a.change!)
  const best = ranked[0]
  const worst = ranked.at(-1)
  let headline = `${grew} of ${slope.rows.length} grew from ${slope.from} to ${slope.to}`
  if (best && best.change! > 0)
    headline += `; ${best.label} rose most (${signedPct(best.change!)})`
  if (worst && worst !== best && worst.change! < 0)
    headline += `, ${worst.label} fell most (${signedPct(worst.change!)})`
  const skipped = slope.skippedPeriods.length ? ` ${slope.skippedPeriods.length} periods in between are not shown.` : ''
  return {
    headline,
    dek: `${formatFieldLabel(measureNoun(config))} in ${slope.from} (left) and ${slope.to} (right); rising lines are highlighted.${skipped}`,
    callouts: [...new Set([best?.label, worst?.label].filter((l): l is string => Boolean(l)))],
  }
}

function geoOverlayStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const base = choroplethStory(data, config)
  if (!base)
    return null
  const noun = measureNoun(config)
  const dek = config.type === 'geoSpike'
    ? `Spike height shows ${noun} from 0 at each region centroid.`
    : `Bubble area scales proportionally with ${noun} from 0.`
  return { ...base, dek }
}

function waterfallStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const wf = processChartDataForWaterfall(data, config)
  if (wf.steps.length === 0)
    return null
  const drivers = wf.steps.filter(s => s.kind === 'increase' || s.kind === 'decrease')
  const biggest = [...drivers].sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0]
  const noun = measureNoun(config)
  const headline = biggest
    ? `Net ${noun}: ${compact(config, wf.netTotal)}; largest move is ${biggest.label} (${biggest.delta >= 0 ? '+' : ''}${compact(config, biggest.delta)})`
    : `Net ${noun}: ${compact(config, wf.netTotal)}`
  return {
    headline,
    dek: 'Steps bridge from 0 to the final total; positive moves rise, negative moves step down.',
    callouts: biggest ? [biggest.label] : [],
  }
}

function lollipopStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const lol = processChartDataForLollipop(data, config)
  if (lol.rows.length === 0)
    return null
  const [top] = lol.rows
  const noun = measureNoun(config)
  if (lol.mode === 'dumbbell') {
    const byGap = [...lol.rows].filter(r => r.delta !== undefined).sort((a, b) => Math.abs(b.delta!) - Math.abs(a.delta!))
    const widest = byGap[0]
    return {
      headline: widest
        ? `${widest.label} shows the widest shift (${widest.delta! >= 0 ? '+' : ''}${compact(config, widest.delta!)}) between ${lol.compareLabel} and ${lol.primaryLabel}`
        : `${top.label} leads at ${compact(config, top.value)} ${noun}`,
      dek: `Stems connect ${lol.compareLabel} to ${lol.primaryLabel} on a zero-based scale.`,
      callouts: widest ? [widest.label] : [top.label],
    }
  }
  return {
    headline: `${top.label} leads at ${compact(config, top.value)} ${noun}`,
    dek: `Ranked stems starting from 0 across ${lol.rows.length} ${categoryNoun(config, lol.rows.length)}.`,
    callouts: lol.rows.slice(0, 2).map(r => r.label),
  }
}

function marimekkoStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const mk = processChartDataForMarimekko(data, config)
  if (mk.columns.length === 0)
    return null
  const [widest] = [...mk.columns].sort((a, b) => b.total - a.total)
  const noun = measureNoun(config)
  return {
    headline: `${widest.label} accounts for ${Math.round(widest.widthShare * 100)}% of total ${noun} (${compact(config, widest.total)})`,
    dek: `Column width is total ${noun}; stacked tile height shows 0–100% mix within each column.`,
    callouts: [widest.label],
  }
}

function sankeyStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const sk = processChartDataForSankey(data, config)
  if (sk.links.length === 0)
    return null
  const [top] = sk.links
  const pct = sk.totalFlow > 0 ? Math.round((top.value / sk.totalFlow) * 100) : 0
  return {
    headline: `Largest flow: ${top.source} → ${top.target} (${compact(config, top.value)}, ${pct}% of ${compact(config, sk.totalFlow)})`,
    dek: `Ribbon thickness is proportional to ${measureNoun(config)} across ${sk.stages} stages.`,
    callouts: [top.source, top.target],
  }
}

function streamgraphStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const sg = processChartDataForStreamgraph(data, config)
  if (sg.categories.length === 0 || sg.seriesNames.length === 0)
    return null
  const lastIdx = sg.categories.length - 1
  const lastTotal = sg.totals[lastIdx] || 1
  const ranked = sg.seriesNames
    .map(name => ({ name, val: sg.matrix[lastIdx]?.[name] ?? 0 }))
    .sort((a, b) => b.val - a.val)
  const top = ranked[0]
  const pct = Math.round((top.val / lastTotal) * 100)
  const modeDesc = sg.mode === 'normalize'
    ? 'Bands always sum to 100% of each period.'
    : sg.mode === 'wiggle'
      ? 'Symmetric stream silhouette showing volume and mix shifts over time.'
      : 'Stacked areas rise from 0 showing cumulative volume.'
  return {
    headline: `${top.name} holds ${pct}% share in ${sg.categories[lastIdx]}`,
    dek: modeDesc,
    callouts: [top.name],
  }
}

function boxplotStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const bp = processChartDataForBoxplot(data, config)
  if (bp.groups.length === 0)
    return null
  const [top] = bp.groups
  const outliers = bp.groups.reduce((s, g) => s + g.outliers.length, 0)
  return {
    headline: bp.groups.length === 1
      ? `Median ${measureNoun(config)}: ${compact(config, top.median)} (IQR ${compact(config, top.q1)}–${compact(config, top.q3)})`
      : `${top.label} has the highest median at ${compact(config, top.median)} (IQR ${compact(config, top.q1)}–${compact(config, top.q3)})`,
    dek: `Box shows 25th–75th percentile with median bar; ${outliers > 0 ? `${outliers} outlier${outliers === 1 ? '' : 's'} flagged outside 1.5×IQR` : 'whiskers span 1.5×IQR'}.`,
    callouts: [top.label],
  }
}

function bumpStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const bp = processChartDataForBump(data, config)
  if (bp.series.length === 0)
    return null
  const leader = bp.series[0]
  const riser = [...bp.series].sort((a, b) => b.rankGain - a.rankGain)[0]
  const headline = riser && riser.rankGain > 0 && riser.name !== leader.name
    ? `${leader.name} finishes #1; ${riser.name} climbed ${riser.rankGain} spot${riser.rankGain === 1 ? '' : 's'} to #${riser.endRank}`
    : `${leader.name} finishes #1 across ${bp.periods.length} periods`
  return {
    headline,
    dek: `Rank 1 sits at the top in each period (${bp.periods[0]} → ${bp.periods[bp.periods.length - 1]}).`,
    callouts: [leader.name, ...(riser && riser.rankGain > 0 ? [riser.name] : [])],
  }
}

function calendarStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const cal = processChartDataForCalendar(data, config)
  if (cal.years.length === 0)
    return null
  const allCells = cal.years.flatMap(y => y.cells)
  const peak = [...allCells].sort((a, b) => b.value - a.value)[0]
  const missing = cal.years.reduce((s, y) => s + y.missingDays, 0)
  return {
    headline: peak
      ? `Peak day: ${peak.iso} at ${compact(config, peak.value)} ${measureNoun(config)}`
      : `${cal.totalDays} active days plotted`,
    dek: missing > 0
      ? `Daily intensity across ${cal.totalDays} days; ${missing} gap day${missing === 1 ? '' : 's'} shown in light tint.`
      : `Daily intensity across ${cal.totalDays} days with no calendar gaps.`,
    callouts: peak ? [peak.iso] : [],
  }
}

function networkStory(data: Record<string, unknown>[], config: ChartConfig): StoryBody | null {
  const net = processChartDataForNetwork(data, config)
  if (net.nodes.length === 0)
    return null
  const hub = net.nodes[0]
  return {
    headline: `${hub.label} is the central hub (${hub.degree} connections)`,
    dek: `${net.nodes.length} nodes and ${net.links.length} weighted links; node size reflects total connection strength.`,
    callouts: [hub.label],
  }
}

const STORIES: Partial<Record<ChartConfig['type'], (data: Record<string, unknown>[], config: ChartConfig) => StoryBody | null>> = {
  choropleth: choroplethStory,
  geoSpike: geoOverlayStory,
  geoBubble: geoOverlayStory,
  waterfall: waterfallStory,
  lollipop: lollipopStory,
  marimekko: marimekkoStory,
  sankey: sankeyStory,
  streamgraph: streamgraphStory,
  boxplot: boxplotStory,
  bump: bumpStory,
  calendar: calendarStory,
  network: networkStory,
  bullet: bulletStory,
  radialBar: radialBarStory,
  radialArea: radialAreaStory,
  treemap: hierarchyStory,
  sunburst: hierarchyStory,
  slope: slopeStory,
}

type StoryBody = Omit<ChartStory, 'kicker' | 'footnote'>

const fieldName = (field: ChartConfig['xAxis']): string => (field ? field.label || formatFieldLabel(field.field) : '')

/** "Bookings by product", "Bookings vs quota by rep", "Bookings by category and product". */
export function chartKicker(config: ChartConfig): string {
  const measure = fieldName(config.yAxis)
  const dimension = fieldName(config.xAxis).toLowerCase()
  if (config.facetField)
    return `${measure || 'Values'} by ${dimension || 'category'} · faceted by ${fieldName(config.facetField).toLowerCase()}`
  if (config.type === 'network')
    return `${fieldName(config.xAxis)} ↔ ${fieldName(config.seriesField ?? config.colorField)}`
  if (config.type === 'sankey')
    return `${fieldName(config.xAxis)} → ${fieldName(config.seriesField ?? config.colorField)} (${measure.toLowerCase()})`
  if (config.type === 'boxplot' && !config.xAxis)
    return `${measure} distribution`
  if (config.type === 'bullet' && config.targetField)
    return `${measure} vs ${fieldName(config.targetField).toLowerCase()} by ${dimension}`
  if ((config.type === 'treemap' || config.type === 'sunburst') && config.seriesField)
    return `${measure} by ${fieldName(config.seriesField).toLowerCase()} and ${dimension}`
  return dimension ? `${measure} by ${dimension}` : measure
}

/** How the numbers were computed, in one line: "Bookings: sum of bookings · Quota: sum of quota". */
export function chartFootnote(config: ChartConfig): string {
  const parts: string[] = []
  const describe = (field: ChartConfig['yAxis']): string => `${fieldName(field)}: ${field!.aggregation ?? 'sum'} of ${field!.field}`
  if (config.yAxis)
    parts.push(describe(config.yAxis))
  if (config.targetField)
    parts.push(describe(config.targetField))
  return parts.join(' · ')
}

/**
 * The takeaway for a chart, or `null` when the type has no story or there is
 * nothing to say. A user-set title replaces the computed headline (an action
 * title in deck terms); the kicker and footnote stay computed.
 */
export function buildChartStory(data: Record<string, unknown>[], config: ChartConfig): ChartStory | null {
  if (data.length === 0)
    return null
  if (config.facetField) {
    const facets = new Set(data.map(r => String(r[config.facetField!.field] ?? '(empty)')))
    const headline = config.options?.title || `${fieldName(config.yAxis) || 'Metric'} across ${facets.size} ${fieldName(config.facetField).toLowerCase()} panels`
    return {
      kicker: chartKicker(config),
      headline,
      dek: config.options?.sharedYAxis === false
        ? 'Each panel uses its own vertical scale.'
        : 'All panels share an identical vertical scale starting at 0 for direct visual comparison.',
      footnote: chartFootnote(config),
      callouts: [],
    }
  }
  const hasMinFields = config.type === 'boxplot'
    ? Boolean(config.yAxis)
    : config.type === 'network'
      ? Boolean(config.xAxis && (config.seriesField || config.colorField))
      : Boolean(config.xAxis && config.yAxis)
  if (!hasMinFields)
    return null
  const fmt = config.options?.valueFormat ?? inferChartValueFormat(config.yAxis?.field, config.options?.title, config.yAxis?.aggregation)
  activeStoryPercentScale = fmt === 'percent' ? resolveChartPercentScale(data, config.yAxis?.field) : 1
  let body: StoryBody | null
  try {
    body = STORIES[config.type]?.(data, config) ?? null
  }
  finally {
    activeStoryPercentScale = 1
  }
  if (!body)
    return null
  return {
    ...body,
    headline: config.options?.title || body.headline,
    kicker: chartKicker(config),
    footnote: chartFootnote(config),
  }
}
