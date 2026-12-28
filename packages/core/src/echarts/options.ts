/**
 * Turns a chart config into an ECharts option in the house style. Pure: no DOM apart from the
 * tooltip nodes ECharts asks for later, so it can be tested without drawing.
 */
import type { SeriesOption } from 'echarts'
import type { EChartsCoreOption } from 'echarts/core'
import type { D3ChartTheme } from '../chart/d3-theme.js'
import type { ResolvedMarks } from '../chart/marks.js'
import type { ChartStory } from '../chart/story.js'
import type { SwatchPaint } from '../d3/context.js'
import type { ChartPatternStyle } from '../theme/index.js'
import type { ChartConfig, ChartSeries } from '../types/index.js'
import { formatChartValue, formatCompactChartValue, inferChartValueFormat, mixColor, resolveChartPercentScale } from '../chart/d3-theme.js'
import {
  chartMarkers,
  expandDistinctPalette,
  extractSeriesYValues,
  formatFieldLabel,
  isTemporalCategories,
  processChartData,
  processChartDataForHeatmap,
  processChartDataForPie,
  processChartDataForScatter,
  shouldStartYAxisAtZero,
} from '../chart/index.js'
import { resolveChartMarks, resolveHighlight } from '../chart/marks.js'
import { formatPeriodLabel, periodAxisLabels } from '../chart/period.js'
import { linearTrend } from '../chart/story.js'
import { luminance, textWidth, truncate } from '../d3/context.js'
import { tooltipNode } from './tooltip.js'

export interface EChartInput {
  config: ChartConfig
  data: Record<string, unknown>[]
  theme: D3ChartTheme
  story: ChartStory | null
  width: number
  height: number
  animate: boolean
  /** Series or slices switched off in the key */
  hidden: ReadonlySet<string>
}

export interface EChartKeyEntry {
  /** Series or slice the entry switches; `null` for a scale step */
  name: string | null
  label: string
  /** Categories behind a combined slice */
  members?: string[]
  fill: string
  /** Draws the swatch where a flat `fill` would not tell the entries apart */
  paint?: SwatchPaint
}

export interface EChartBuild {
  option: EChartsCoreOption
  key: EChartKeyEntry[]
  notes: string[]
  /** The plotted numbers, header row first, for the CSV download */
  table: Array<Array<string | number | null>>
}

const FONT_SIZE = 11
/** Past this many coloured lines the leaders keep their colour and the rest step back. */
const MAX_COLOURED_LINES = 6
const MAX_SLICES = 8
/** Rows shorter than this stop being readable, so longer rankings scroll. */
const MIN_ROW_PX = 22

interface Context extends EChartInput {
  options: NonNullable<ChartConfig['options']>
  /** Tight value for axes and labels */
  short: (value: number) => string
  /** Full value for tooltips */
  full: (value: number) => string
  notes: string[]
}

// ---------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------

function palette(theme: D3ChartTheme, count: number): string[] {
  return count <= theme.palette.length ? theme.palette : expandDistinctPalette(theme.palette, count, theme.isDark)
}

function withAlpha(color: string, alpha: number): string {
  const hex = color.replace('#', '')
  if (!/^[0-9a-f]{6}$/i.test(hex))
    return color
  const [r, g, b] = [0, 2, 4].map(i => Number.parseInt(hex.slice(i, i + 2), 16))
  return `rgba(${r},${g},${b},${alpha})`
}

function gradient(from: string, to: string, horizontal = false): Record<string, unknown> {
  return {
    type: 'linear',
    ...(horizontal ? { x: 1, y: 0, x2: 0, y2: 0 } : { x: 0, y: 0, x2: 0, y2: 1 }),
    colorStops: [{ offset: 0, color: from }, { offset: 1, color: to }],
  }
}

const DECALS: Record<ChartPatternStyle, Record<string, unknown>> = {
  verticalLines: { symbol: 'rect', dashArrayX: [1, 0], dashArrayY: [2, 4], rotation: Math.PI / 2 },
  horizontalLines: { symbol: 'rect', dashArrayX: [1, 0], dashArrayY: [2, 4] },
  slantedLines: { symbol: 'rect', dashArrayX: [1, 0], dashArrayY: [2, 4], rotation: -Math.PI / 4 },
  squares: { symbol: 'rect', symbolSize: 0.8, dashArrayX: [[4, 4], [0, 4, 4, 0]], dashArrayY: [4, 0] },
  circles: { symbol: 'circle', symbolSize: 0.8, dashArrayX: [[6, 6], [0, 6, 6, 0]], dashArrayY: [6, 0] },
}

/** The same patterns for the key; the first series is solid ink. */
function patternSwatch(theme: D3ChartTheme, index: number): SwatchPaint | undefined {
  if (theme.fillMode !== 'pattern' || index === 0)
    return undefined
  const style = theme.patternStyles[(index - 1) % theme.patternStyles.length]
  return {
    width: 10,
    draw: (canvas, width, height) => {
      canvas.fillStyle = theme.surface
      canvas.fillRect(0, 0, width, height)
      canvas.fillStyle = canvas.strokeStyle = theme.ink
      canvas.beginPath()
      if (style === 'squares' || style === 'circles') {
        const gap = style === 'squares' ? 2.5 : 4
        for (let x = gap / 2; x < width; x += gap) {
          for (let y = gap / 2; y < height; y += gap)
            canvas.rect(x - gap / 4, y - gap / 4, gap / 2, gap / 2)
        }
        canvas.fill()
      }
      else {
        for (let at = 2.5; at < width * 2; at += 2.5) {
          canvas.moveTo(...(style === 'horizontalLines' ? [0, at] : [at, 0]) as [number, number])
          canvas.lineTo(...(style === 'horizontalLines' ? [width, at] : style === 'verticalLines' ? [at, height] : [at - height, height]) as [number, number])
        }
        canvas.stroke()
      }
      canvas.strokeRect(0.5, 0.5, width - 1, height - 1)
    },
  }
}

/** A short piece of the line, for looks that tell lines apart by their dashes. */
function dashSwatch(theme: D3ChartTheme, index: number, color: string): SwatchPaint | undefined {
  if (theme.lineDashes.length === 0)
    return undefined
  const dash = theme.lineDashes[index % theme.lineDashes.length]
  return {
    width: 22,
    draw: (canvas, width, height) => {
      canvas.strokeStyle = color
      canvas.lineWidth = 2
      canvas.setLineDash(dash > 0 ? [dash, dash] : [])
      canvas.beginPath()
      canvas.moveTo(0, height / 2)
      canvas.lineTo(width, height / 2)
      canvas.stroke()
    },
  }
}

const POINT_SHAPES = ['circle', 'rect', 'triangle', 'diamond'] as const

/** The point shape, for looks that tell groups of points apart by it. */
function shapeSwatch(theme: D3ChartTheme, index: number): SwatchPaint | undefined {
  if (theme.fillMode !== 'pattern')
    return undefined
  return {
    width: 10,
    draw: (canvas, width, height) => {
      const shape = POINT_SHAPES[index % POINT_SHAPES.length]
      const [right, bottom] = [width - 1, height - 1]
      canvas.beginPath()
      if (shape === 'circle') {
        canvas.arc(width / 2, height / 2, width / 2 - 1, 0, Math.PI * 2)
      }
      else {
        const corners = shape === 'rect'
          ? [[1, 1], [right, 1], [right, bottom], [1, bottom]]
          : shape === 'triangle' ? [[width / 2, 1], [right, bottom], [1, bottom]] : [[width / 2, 1], [right, height / 2], [width / 2, bottom], [1, height / 2]]
        for (const [x, y] of corners)
          canvas.lineTo(x, y)
        canvas.closePath()
      }
      canvas.fillStyle = index === 0 ? theme.ink : theme.surface
      canvas.strokeStyle = theme.ink
      canvas.fill()
      canvas.stroke()
    },
  }
}

/** Fill for a bar, slice or cell: a soft gradient, or ink and patterns on the 1-bit look. */
function markFill(ctx: Context, color: string, index: number, horizontal = false): Record<string, unknown> {
  const { theme } = ctx
  if (theme.fillMode === 'pattern') {
    const style = theme.patternStyles[(index - 1) % theme.patternStyles.length]
    return index === 0
      ? { color: theme.ink, borderColor: theme.ink, borderWidth: theme.markStrokeWidth }
      : { color: theme.surface, borderColor: theme.ink, borderWidth: theme.markStrokeWidth, decal: { color: theme.ink, ...DECALS[style] } }
  }
  return {
    color: gradient(color, mixColor(color, theme.surface, 0.28), horizontal),
    ...(theme.glow ? { shadowBlur: theme.glow.blur * 2, shadowColor: withAlpha(color, theme.glow.opacity * 1.6) } : {}),
  }
}

/** The colour furthest in hue terms from the accent, for values below zero. */
function opposite(theme: D3ChartTheme): string {
  const rgb = (c: string): number[] => [1, 3, 5].map(i => Number.parseInt(c.slice(i, i + 2), 16))
  const from = rgb(theme.accent)
  const distance = (c: string): number => rgb(c).reduce((sum, v, i) => sum + (v - from[i]) ** 2, 0)
  return theme.palette.slice(1, 8).reduce((best, c) => (distance(c) > distance(best) ? c : best), theme.palette[1] ?? theme.accent)
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

function text(theme: D3ChartTheme, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { color: theme.muted, fontFamily: theme.fontLabel, fontSize: FONT_SIZE, ...over }
}

/** Label with a halo in the surface colour, so it reads over marks and grid lines. */
function halo(theme: D3ChartTheme, over: Record<string, unknown> = {}): Record<string, unknown> {
  return text(theme, { color: theme.ink, fontWeight: 600, textBorderColor: theme.surface, textBorderWidth: 3, ...over })
}

function valueAxis(ctx: Context, plotted: number[], length: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  const { theme, options } = ctx
  return {
    type: 'value',
    ...(shouldStartYAxisAtZero(plotted, options.startAtZero) ? { min: 0 } : { scale: true }),
    splitNumber: length < 110 ? 2 : length < 180 ? 3 : 4,
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: text(theme, { formatter: ctx.short, hideOverlap: true }),
    splitLine: { show: options.showGrid ?? true, lineStyle: { color: theme.grid, type: theme.gridDash > 0 ? [theme.gridDash, theme.gridDash] : 'solid' } },
    ...over,
  }
}

function axisName(ctx: Context, axis: 'x' | 'y', fallback: boolean, valueRoom = 46): Record<string, unknown> {
  const { config, options, theme } = ctx
  const field = axis === 'x' ? config.xAxis : config.yAxis
  const title = (axis === 'x' ? options.xAxisTitle : options.yAxisTitle) || (fallback && field ? field.label || formatFieldLabel(field.field) : '')
  if (!title)
    return {}
  return { name: title, nameLocation: 'middle', nameGap: axis === 'x' ? 28 : valueRoom, nameTextStyle: text(theme, { fontWeight: 600 }) }
}

function baseOption(ctx: Context): EChartsCoreOption {
  const { theme } = ctx
  return {
    animation: ctx.animate,
    animationDuration: 850,
    animationEasing: 'cubicOut',
    animationDurationUpdate: 480,
    animationEasingUpdate: 'cubicInOut',
    backgroundColor: 'transparent',
    textStyle: { fontFamily: theme.fontLabel, color: theme.ink },
    tooltip: {
      confine: true,
      backgroundColor: mixColor(theme.surface, theme.ink, theme.isDark ? 0.07 : 0),
      borderColor: theme.grid,
      borderWidth: 1,
      padding: 0,
      textStyle: { color: theme.ink, fontFamily: theme.fontLabel, fontSize: 12 },
      className: 'vpg-ec-tooltip',
      transitionDuration: 0.12,
    },
  }
}

/** Entry i of n starts a little after the one before it; the whole sweep stays under half a second. */
function stagger(count: number): (index: number) => number {
  const each = Math.min(45, 450 / Math.max(1, count))
  return index => index * each
}

/** Names that stay in full colour, or `null` when every one does. */
function litNames(ctx: Context, names: string[], fallback: () => string[] | null): Set<string> | null {
  const named = resolveHighlight(ctx.config, names)
  if (named.length > 0)
    return new Set(named)
  if (ctx.options.emphasis === 'palette')
    return null
  const computed = fallback()
  return computed ? new Set(computed) : null
}

// ---------------------------------------------------------------------------
// Marks
// ---------------------------------------------------------------------------

function signed(change: number): string {
  const rounded = Math.round(change * 100)
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${Math.abs(rounded)}%`
}

/** The caller's events, ranges, targets and notes, drawn on whichever series is first. */
function markOptions(ctx: Context, marks: ResolvedMarks, at: (index: number) => string | number, count: number, horizontal = false): Record<string, unknown> {
  const { theme } = ctx
  const cat = horizontal ? 'yAxis' : 'xAxis'
  const val = horizontal ? 'xAxis' : 'yAxis'
  const point = (index: number, value: number): Array<string | number> => (horizontal ? [value, at(index)] : [at(index), value])
  const lines: unknown[] = []
  marks.events.forEach((event, i) => {
    const change = event.impact?.change ?? null
    // Flip the name to the other side of its line when it would run off the plot.
    const words = change === null ? event.label : `${event.label}  ${signed(change)}`
    const late = (1 - event.index / Math.max(1, count - 1)) * (ctx.width - 70) < textWidth(words, FONT_SIZE)
    lines.push({
      [cat]: at(event.index),
      lineStyle: { color: theme.ink, width: 1.25, type: 'solid', opacity: 0.75 },
      label: {
        show: true,
        position: horizontal ? 'insideEndTop' : 'end',
        align: horizontal ? undefined : late ? 'right' : 'left',
        // Neighbouring events take turns on two rows so their names do not collide.
        distance: horizontal ? 4 : [0, 4 + (i % 2) * 15],
        formatter: change === null ? event.label : `{name|${event.label}}  {${change >= 0 ? 'up' : 'down'}|${signed(change)}}`,
        ...halo(theme),
        rich: {
          name: halo(theme),
          up: halo(theme, { fontWeight: 700 }),
          down: halo(theme, { fontWeight: 700 }),
        },
      },
    })
  })
  // One event on one series: the level before and after shows the shift itself.
  const only = marks.events.length === 1 ? marks.events[0] : null
  if (only?.impact) {
    const level = (from: number, to: number, value: number): unknown => [
      { coord: point(from, value), symbol: 'none', lineStyle: { color: theme.ink, width: 1.5, type: [2, 3], opacity: 0.8 }, label: { show: true, position: 'insideStartTop', formatter: `avg ${ctx.short(value)}`, ...halo(theme, { fontWeight: 500 }) } },
      { coord: point(to, value), symbol: 'none' },
    ]
    lines.push(level(0, only.index, only.impact.before), level(only.index, count - 1, only.impact.after))
  }
  for (const target of marks.targets) {
    lines.push({
      [val]: target.value,
      lineStyle: { color: theme.ink, width: 1.25, type: [5, 4], opacity: 0.85 },
      label: { show: true, position: horizontal ? 'end' : 'insideStartTop', formatter: `${target.label} ${ctx.short(target.value)}`, ...halo(theme) },
    })
  }
  return {
    markLine: { silent: true, symbol: 'none', animation: ctx.animate, data: lines },
    markArea: {
      silent: true,
      itemStyle: { color: withAlpha(theme.ink.startsWith('#') ? theme.ink : theme.accent, theme.isDark ? 0.1 : 0.07) },
      label: { show: true, position: horizontal ? 'insideTopRight' : 'insideTop', ...halo(theme, { fontWeight: 600 }) },
      data: marks.bands.map(band => [{ name: band.label, [cat]: at(band.from) }, { [cat]: at(band.to) }]),
    },
    markPoint: {
      silent: true,
      symbol: 'circle',
      symbolSize: 11,
      itemStyle: { color: theme.surface, borderColor: theme.ink, borderWidth: 2 },
      label: { show: true, position: 'top', distance: 7, ...halo(theme) },
      data: marks.points.map(p => ({ coord: point(p.index, p.value), label: { formatter: p.label } })),
    },
  }
}

// ---------------------------------------------------------------------------
// Bar, line, area
// ---------------------------------------------------------------------------

function categoryTable(categories: string[], series: ChartSeries[], first: string): EChartBuild['table'] {
  return [[first, ...series.map(s => s.name)], ...categories.map((c, i) => [c, ...series.map(s => s.data[i] ?? null)])]
}

/** Tooltip for one category: every series, largest first, and the change since the period before. */
function categoryTooltip(ctx: Context, categories: string[], shown: ChartSeries[], fills: Map<string, string>, total: boolean, temporal: boolean) {
  return (params: unknown): HTMLElement | string => {
    const first = (Array.isArray(params) ? params[0] : params) as { dataIndex?: number } | undefined
    const index = first?.dataIndex
    if (index === undefined || categories[index] === undefined)
      return ''
    const rows = shown
      .flatMap(s => (typeof s.data[index] === 'number' ? [{ name: s.name, value: s.data[index]! }] : []))
      .sort((a, b) => b.value - a.value)
    const lines = rows.slice(0, 8).map(r => ({ label: r.name, value: ctx.full(r.value), color: fills.get(r.name) }))
    const notes: string[] = []
    if (rows.length > 8)
      notes.push(`and ${rows.length - 8} more`)
    if (total && rows.length > 1)
      notes.push(`Total ${ctx.full(rows.reduce((sum, r) => sum + r.value, 0))}`)
    const before = shown.length === 1 ? shown[0].data[index - 1] : null
    if (temporal && rows.length === 1 && typeof before === 'number' && before > 0)
      notes.push(`${signed((rows[0].value - before) / before)} vs ${formatPeriodLabel(categories[index - 1])}`)
    return tooltipNode(formatPeriodLabel(categories[index]), lines, notes)
  }
}

interface Cartesian {
  categories: string[]
  all: ChartSeries[]
  shown: ChartSeries[]
  colorOf: (name: string) => string
  indexOf: (name: string) => number
  temporal: boolean
  marks: ResolvedMarks
}

function readCartesian(ctx: Context): Cartesian {
  const { categories, series } = processChartData(ctx.data, ctx.config)
  const colors = palette(ctx.theme, series.length)
  const order = new Map(series.map((s, i) => [s.name, i]))
  const shown = series.filter(s => !ctx.hidden.has(s.name))
  const marks = resolveChartMarks(ctx.config, categories, shown)
  ctx.notes.push(...marks.missed)
  return {
    categories,
    all: series,
    shown,
    colorOf: name => colors[(order.get(name) ?? 0) % colors.length],
    indexOf: name => order.get(name) ?? 0,
    temporal: isTemporalCategories(ctx.config, categories),
    marks,
  }
}

function seriesKey(ctx: Context, chart: Cartesian, fill: (name: string) => string, paint: (index: number, color: string) => SwatchPaint | undefined): EChartKeyEntry[] {
  return ctx.config.seriesField
    ? chart.all.map((s, i) => ({ name: s.name, label: formatPeriodLabel(s.name), fill: fill(s.name), paint: paint(i, fill(s.name)) }))
    : []
}

/** Category axis below the plot, thinned so labels never touch. */
function categoryAxis(ctx: Context, chart: Cartesian, plotWidth: number, boundaryGap: boolean): Record<string, unknown> {
  const { theme } = ctx
  const { categories } = chart
  const widest = Math.max(...periodAxisLabels(categories, 1).map(l => textWidth(l.split('\n')[0], FONT_SIZE)), 1)
  const slot = plotWidth / Math.max(1, categories.length)
  const step = chart.temporal ? Math.max(1, Math.ceil((widest + 14) / slot)) : Math.max(1, Math.ceil(36 / slot))
  const labels = periodAxisLabels(categories, step)
  return {
    type: 'category',
    data: categories,
    boundaryGap,
    axisTick: { show: false },
    axisLine: { lineStyle: { color: theme.grid } },
    axisLabel: text(theme, {
      margin: 10,
      lineHeight: 15,
      interval: (index: number) => index % step === 0,
      formatter: (_: string, index: number) => (chart.temporal ? labels[index] : truncate(categories[index], slot * step - 6, FONT_SIZE)),
      hideOverlap: true,
    }),
    ...axisName(ctx, 'x', !ctx.story),
  }
}

/** Sideways bars once names would be cut off below them; ordered scales such as "0-9" stay upright. */
function isHorizontal(ctx: Context, chart: Cartesian): boolean {
  const { orientation = 'auto' } = ctx.options
  if (orientation !== 'auto')
    return orientation === 'horizontal'
  const { categories } = chart
  if (chart.temporal || categories.every(c => /^[<>≤≥]?\s*[\d$]/.test(c)))
    return false
  const slot = (ctx.width - 60) / Math.max(1, categories.length)
  return categories.length > 12 || categories.some(c => textWidth(c, FONT_SIZE) > slot - 6)
}

function buildBar(ctx: Context): EChartBuild {
  const { theme, options } = ctx
  const chart = readCartesian(ctx)
  const { categories, shown } = chart
  const stacked = ctx.config.type === 'stackedBar' || Boolean(options.stacked)
  const horizontal = isHorizontal(ctx, chart)
  const single = !ctx.config.seriesField
  const lit = single
    ? litNames(ctx, categories, () => (chart.temporal || !ctx.story?.callouts.length ? null : ctx.story.callouts))
    : litNames(ctx, chart.all.map(s => s.name), () => null)
  const negative = opposite(theme)
  const soft = mixColor(theme.surface, theme.accent, theme.isDark ? 0.42 : 0.38)
  const radius = theme.radius > 0 ? Math.max(theme.radius, 5) : 0
  const quiet = theme.quiet[2]
  const seriesColor = (name: string): string => (lit && !single && !lit.has(name) ? quiet : chart.colorOf(name))

  // The outer end of each stack is the last non-zero segment on its side of zero.
  const outer = categories.map((_, i) => {
    const last = (sign: 1 | -1): string | undefined => shown.filter(s => (s.data[i] ?? 0) * sign > 0).at(-1)?.name
    return { up: last(1), down: last(-1) }
  })
  const totals = categories.map((_, i) => shown.reduce((sum, s) => sum + (s.data[i] ?? 0), 0))
  const corner = (value: number): number[] => {
    const ends = value >= 0 ? (horizontal ? [0, radius, radius, 0] : [radius, radius, 0, 0]) : horizontal ? [radius, 0, 0, radius] : [0, 0, radius, radius]
    return ends
  }

  const slot = horizontal ? 0 : (ctx.width - 60) / Math.max(1, categories.length)
  const widestValue = Math.max(...totals.map(t => textWidth(ctx.short(t), FONT_SIZE)), 1)
  const roomForAll = horizontal || slot > widestValue + 6
  const labelled = (value: number, i: number): boolean =>
    (stacked || single) && value !== 0 && (roomForAll || Boolean(options.showDataLabels) || Boolean(ctx.story?.callouts.includes(categories[i])))

  const series = shown.map((s, seriesIndex) => ({
    type: 'bar',
    id: single ? 'main' : s.name,
    name: s.name,
    ...(stacked ? { stack: 'all' } : {}),
    barMaxWidth: horizontal ? 26 : 64,
    barCategoryGap: horizontal ? '30%' : '34%',
    barGap: '10%',
    animationDelay: stagger(categories.length),
    emphasis: { focus: single ? 'none' : 'series', itemStyle: { shadowBlur: 10, shadowColor: withAlpha(chart.colorOf(s.name), 0.35) } },
    blur: { itemStyle: { opacity: 0.22 } },
    data: s.data.map((raw, i) => {
      const value = raw ?? 0
      const isOuter = !stacked || (value >= 0 ? outer[i].up : outer[i].down) === s.name
      const color = !single ? seriesColor(s.name) : value < 0 ? negative : !lit || lit.has(categories[i]) ? theme.accent : soft
      const patternIndex = single ? (lit && !lit.has(categories[i]) ? 1 : 0) : chart.indexOf(s.name)
      const total = stacked && !single ? totals[i] : value
      const strong = single && lit?.has(categories[i])
      return {
        value,
        itemStyle: {
          ...markFill(ctx, color, patternIndex, horizontal),
          ...(stacked && theme.fillMode !== 'pattern' ? { color, borderColor: theme.surface, borderWidth: 1 } : {}),
          borderRadius: isOuter ? corner(value) : 0,
        },
        label: {
          show: isOuter && labelled(total, i),
          position: value >= 0 ? (horizontal ? 'right' : 'top') : horizontal ? 'left' : 'bottom',
          distance: 6,
          formatter: ctx.short(total),
          ...text(theme, { color: strong || !lit ? theme.ink : theme.muted, fontWeight: strong ? 700 : 500 }),
        },
      }
    }),
    ...(seriesIndex === 0 ? markOptions(ctx, chart.marks, i => categories[i], categories.length, horizontal) : {}),
  }))

  const plotted = stacked ? totals : extractSeriesYValues(shown)
  const key = seriesKey(ctx, chart, seriesColor, i => patternSwatch(theme, i))
  const tooltip = {
    trigger: 'axis',
    axisPointer: { type: 'shadow', shadowStyle: { color: withAlpha(theme.accent, 0.07) } },
    formatter: categoryTooltip(ctx, categories, shown, new Map(shown.map(s => [s.name, seriesColor(s.name)])), stacked, chart.temporal),
  }
  const base = baseOption(ctx)
  const eventRoom = chart.marks.events.length > 1 ? 40 : chart.marks.events.length === 1 ? 26 : 0
  const table = categoryTable(categories, chart.all, ctx.config.xAxis?.field ?? 'category')

  if (!horizontal) {
    const value = valueAxis(ctx, plotted, ctx.height, axisName(ctx, 'y', !ctx.story))
    return {
      option: {
        ...base,
        tooltip: { ...base.tooltip as object, ...tooltip },
        grid: { left: 4, right: 12, top: 22 + eventRoom, bottom: 4, outerBoundsMode: 'same', outerBoundsContain: 'all' },
        xAxis: categoryAxis(ctx, chart, ctx.width - 56, true),
        yAxis: value,
        series,
      },
      key,
      notes: ctx.notes,
      table,
    }
  }

  const rowPx = MIN_ROW_PX * (stacked || single ? 1 : Math.max(1, shown.length * 0.6))
  const capacity = Math.max(3, Math.floor((ctx.height - 16) / rowPx))
  const scrolls = categories.length > capacity
  if (scrolls)
    ctx.notes.push(`Showing ${capacity} of ${categories.length}; drag the bar on the right for the rest.`)
  const labelPx = Math.min(ctx.width * 0.34, 200)
  return {
    option: {
      ...base,
      tooltip: { ...base.tooltip as object, ...tooltip },
      grid: { left: 4, right: (scrolls ? 26 : 8) + (stacked || single ? widestValue + 6 : 8), top: chart.marks.targets.length ? 22 : 6, bottom: 4, outerBoundsMode: 'same', outerBoundsContain: 'axisLabel' },
      xAxis: valueAxis(ctx, plotted, ctx.width / 2, stacked || single
        ? { axisLabel: { show: false }, splitLine: { show: false }, ...axisName(ctx, 'y', false) }
        : axisName(ctx, 'y', false)),
      yAxis: {
        type: 'category',
        data: categories,
        inverse: true,
        axisTick: { show: false },
        axisLine: { show: false },
        axisLabel: text(theme, {
          margin: 10,
          interval: 0,
          formatter: (name: string) => (lit?.has(name) && single ? `{lit|${truncate(name, labelPx, FONT_SIZE)}}` : truncate(name, labelPx, FONT_SIZE)),
          color: theme.ink,
          rich: { lit: text(theme, { color: theme.ink, fontWeight: 700 }) },
        }),
      },
      dataZoom: scrolls
        ? [{ type: 'slider', yAxisIndex: 0, startValue: 0, endValue: capacity - 1, zoomLock: true, width: 8, right: 2, showDetail: false, brushSelect: false, borderColor: 'transparent', backgroundColor: theme.noData, fillerColor: withAlpha(theme.accent, 0.45), handleSize: 0, moveHandleSize: 0, showDataShadow: false }]
        : [],
      series,
    },
    key,
    notes: ctx.notes,
    table,
  }
}

function buildLine(ctx: Context): EChartBuild {
  const { theme, options, config } = ctx
  const chart = readCartesian(ctx)
  const { categories, shown } = chart
  const isArea = config.type === 'area'
  const stacked = isArea && Boolean(options.stacked)
  const single = !config.seriesField
  const lastValue = (s: ChartSeries): number => [...s.data].reverse().find((v): v is number => typeof v === 'number') ?? Number.NEGATIVE_INFINITY
  const lit = single
    ? null
    : litNames(ctx, chart.all.map(s => s.name), () => (chart.all.length > MAX_COLOURED_LINES && !stacked
        ? [...chart.all].sort((a, b) => lastValue(b) - lastValue(a)).slice(0, MAX_COLOURED_LINES - 1).map(s => s.name)
        : null))
  const isLit = (name: string): boolean => !lit || lit.has(name)
  const colorOf = (name: string): string => (isLit(name) ? chart.colorOf(name) : theme.quiet[2])
  if (lit && !resolveHighlight(config, chart.all.map(s => s.name)).length)
    ctx.notes.push(`The ${lit.size} series that end highest are in colour; the other ${chart.all.length - lit.size} are grey.`)

  const litShown = shown.filter(s => isLit(s.name))
  const markers = chartMarkers(config.type, categories.length, options.markers, theme.surface)
  const endLabels = ctx.width >= 460 && litShown.length <= MAX_COLOURED_LINES && !stacked
  const endText = (s: ChartSeries): string => (single ? ctx.short(lastValue(s)) : `${truncate(s.name, 110, FONT_SIZE)} ${ctx.short(lastValue(s))}`)
  const endRoom = endLabels ? Math.max(0, ...litShown.map(s => textWidth(endText(s), FONT_SIZE))) + 14 : 14
  const glows = theme.fillMode !== 'pattern' && (theme.isDark || Boolean(theme.glow)) && litShown.length <= 4 && categories.length <= 200

  const series = shown.map((s, seriesIndex) => {
    const color = colorOf(s.name)
    const strong = isLit(s.name)
    const dash = theme.lineDashes[chart.indexOf(s.name) % Math.max(1, theme.lineDashes.length)] ?? 0
    // A value with gaps on both sides has no line through it, so it always gets a point.
    const alone = s.data.map((v, i) => v !== null && (s.data[i - 1] ?? null) === null && (s.data[i + 1] ?? null) === null)
    const needsPoints = markers.size === 0 && alone.includes(true)
    const fade = isArea ? (stacked ? 0.8 : litShown.length > 2 ? theme.areaOpacity * 0.55 : theme.areaOpacity) : 0.16
    const wash = theme.fillMode === 'pattern' ? isArea : isArea || (single && theme.areaOpacity > 0)
    return {
      type: 'line',
      id: single ? 'main' : s.name,
      name: s.name,
      ...(stacked ? { stack: 'all' } : {}),
      z: strong ? 3 : 2,
      ...(theme.curve === 'step' ? { step: 'middle' } : { smooth: 0.32, smoothMonotone: 'x' }),
      symbol: options.markers === 'none' ? 'none' : 'circle',
      symbolSize: markers.size > 0 ? 7 : 9,
      showSymbol: (markers.size > 0 && strong && !stacked) || needsPoints,
      showAllSymbol: true,
      ...(categories.length > 2000 ? { sampling: 'lttb' } : {}),
      itemStyle: { color, borderColor: theme.surface, borderWidth: 1.5 },
      lineStyle: {
        color,
        width: strong ? theme.lineWidth : 1.25,
        ...(dash > 0 ? { type: [dash, dash] } : {}),
        ...(glows && strong ? { shadowBlur: 14, shadowColor: withAlpha(color, 0.5), shadowOffsetY: 5 } : {}),
      },
      ...(wash && strong
        ? {
            areaStyle: theme.fillMode === 'pattern'
              ? { color: withAlpha(theme.ink, 0.1) }
              : { color: stacked ? withAlpha(color, fade) : gradient(withAlpha(color, fade), withAlpha(color, 0.01)) },
          }
        : {}),
      emphasis: { focus: single ? 'none' : 'series', lineStyle: { width: theme.lineWidth + 0.75 }, scale: 1.5 },
      blur: { lineStyle: { opacity: 0.18 }, areaStyle: { opacity: 0.05 }, itemStyle: { opacity: 0.18 }, endLabel: { opacity: 0.3 } },
      endLabel: { show: endLabels && strong, distance: 8, formatter: endText(s), ...text(theme, { color: theme.ink, fontWeight: 600, lineHeight: 15 }) },
      labelLayout: { moveOverlap: 'shiftY' },
      data: s.data.map((value, i) => (needsPoints ? { value, symbol: alone[i] ? 'circle' : 'none' } : value)),
      ...(seriesIndex === 0 ? lineMarks(ctx, chart, s, single) : {}),
    }
  })

  const base = baseOption(ctx)
  const eventRoom = chart.marks.events.length > 1 ? 34 : chart.marks.events.length === 1 ? 18 : 0
  return {
    option: {
      ...base,
      tooltip: {
        ...base.tooltip as object,
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: theme.muted, width: 1, type: [3, 3] } },
        formatter: categoryTooltip(ctx, categories, shown, new Map(shown.map(s => [s.name, colorOf(s.name)])), stacked, chart.temporal),
      },
      grid: { left: 4, right: endRoom, top: 22 + eventRoom, bottom: options.enableZoom ? 34 : 4, outerBoundsMode: 'same', outerBoundsContain: 'all' },
      xAxis: categoryAxis(ctx, chart, ctx.width - 50 - endRoom, false),
      yAxis: valueAxis(ctx, stacked
        ? categories.map((_, i) => shown.reduce((sum, s) => sum + (s.data[i] ?? 0), 0))
        : extractSeriesYValues(shown), ctx.height, axisName(ctx, 'y', !ctx.story)),
      dataZoom: options.enableZoom ? [zoomSlider(theme)] : [],
      series,
    },
    key: seriesKey(ctx, chart, colorOf, (i, color) => dashSwatch(theme, i, color)),
    notes: ctx.notes,
    table: categoryTable(categories, chart.all, config.xAxis?.field ?? 'category'),
  }
}

function zoomSlider(theme: D3ChartTheme): Record<string, unknown> {
  return {
    type: 'slider',
    height: 14,
    bottom: 4,
    showDetail: false,
    brushSelect: false,
    borderColor: 'transparent',
    backgroundColor: theme.noData,
    fillerColor: withAlpha(theme.accent, 0.22),
    handleStyle: { color: theme.accent, borderColor: theme.accent },
    showDataShadow: false,
  }
}

/** The caller's marks, plus the peak of a single line unless the marks already speak for it. */
function lineMarks(ctx: Context, chart: Cartesian, s: ChartSeries, single: boolean): Record<string, unknown> {
  const options = markOptions(ctx, chart.marks, i => chart.categories[i], chart.categories.length)
  const { events, points, bands } = chart.marks
  if (!single || !ctx.story || events.length + points.length + bands.length > 0)
    return options
  const index = chart.categories.indexOf(ctx.story.callouts[0])
  const value = s.data[index]
  // The end label already names the last point.
  if (typeof value !== 'number' || index === chart.categories.length - 1 || index === 0)
    return options
  const { theme } = ctx
  return {
    ...options,
    markPoint: {
      ...options.markPoint as object,
      itemStyle: { color: theme.accent, borderColor: theme.surface, borderWidth: 2 },
      data: [{
        coord: [chart.categories[index], value],
        label: { formatter: `Peak ${ctx.short(value)}`, ...(index / chart.categories.length > 0.85 ? { align: 'right', offset: [8, 0] } : {}) },
      }],
    },
  }
}

// ---------------------------------------------------------------------------
// Pie, donut, radar
// ---------------------------------------------------------------------------

function buildPie(ctx: Context): EChartBuild {
  const { theme, options, config } = ctx
  const chart = processChartDataForPie(ctx.data, config)
  const values = chart.series[0]?.data ?? []
  const every = chart.categories.map((name, i) => ({ name, value: values[i] }))
  const positive = every.filter(s => s.value > 0)
  if (positive.length < every.length)
    ctx.notes.push(`${every.length - positive.length} left out: a slice needs a value above zero.`)
  let slices: Array<{ name: string, value: number, members?: string[] }> = positive
  if (positive.length > MAX_SLICES) {
    const kept = new Set([...positive].sort((a, b) => b.value - a.value).slice(0, MAX_SLICES - 1).map(s => s.name))
    const rest = positive.filter(s => !kept.has(s.name))
    slices = [...positive.filter(s => kept.has(s.name)), { name: `Other (${rest.length})`, value: rest.reduce((sum, s) => sum + s.value, 0), members: rest.map(s => s.name) }]
  }
  const colors = palette(theme, slices.length)
  const lit = litNames(ctx, slices.map(s => s.name), () => null)
  const isOther = (i: number): boolean => positive.length > MAX_SLICES && i === slices.length - 1
  const colorOf = (i: number): string => (isOther(i) || (lit && !lit.has(slices[i].name)) ? theme.quiet[2] : colors[i % colors.length])
  const visible = slices.filter(s => !ctx.hidden.has(s.name))
  const total = visible.reduce((sum, s) => sum + s.value, 0)
  const share = (value: number): string => (total > 0 ? `${Number(((value / total) * 100).toFixed(1))}%` : '')
  const donut = config.type === 'donut'
  const outside = ctx.width >= 440
  const aggregation = config.yAxis?.aggregation ?? 'sum'
  const adds = aggregation === 'sum' || aggregation === 'count'
  const focus = lit?.size === 1 ? visible.find(s => lit.has(s.name)) : undefined
  const base = baseOption(ctx)
  // The centre text has to fit the hole, which is 55% of the shorter side.
  const hole = Math.min(ctx.width, ctx.height) * 0.55
  const headline = focus ? share(focus.value) : ctx.short(total)
  return {
    option: {
      ...base,
      tooltip: {
        ...base.tooltip as object,
        trigger: 'item',
        formatter: (p: { dataIndex: number }) => {
          const slice = visible[p.dataIndex]
          return slice ? tooltipNode(slice.name, [{ label: share(slice.value), value: ctx.full(slice.value), color: colorOf(slices.indexOf(slice)) }]) : ''
        },
      },
      title: donut && (focus || adds)
        ? {
            left: 'center',
            top: 'center',
            itemGap: 4,
            text: headline,
            subtext: hole < 90 ? '' : truncate(focus ? focus.name : config.yAxis ? config.yAxis.label || formatFieldLabel(config.yAxis.field) : 'Total', hole * 0.8, 12),
            textStyle: { color: theme.title, fontFamily: theme.fontDisplay, fontSize: Math.max(12, Math.min(34, hole * 0.2, (hole * 0.75) / (headline.length * 0.6))), fontWeight: 700 },
            subtextStyle: text(theme, { fontSize: 12 }),
          }
        : { show: false },
      series: [{
        type: 'pie',
        id: 'main',
        radius: donut ? ['55%', outside ? '78%' : '92%'] : ['0%', outside ? '78%' : '92%'],
        padAngle: visible.length > 1 && theme.fillMode !== 'pattern' ? (donut ? 1.6 : 0.8) : 0,
        startAngle: 90,
        avoidLabelOverlap: true,
        animationType: 'expansion',
        emphasis: { scaleSize: 6, focus: 'self' },
        blur: { itemStyle: { opacity: 0.3 } },
        label: { show: outside || Boolean(options.showDataLabels), formatter: (p: { dataIndex: number }) => `{name|${truncate(visible[p.dataIndex].name, 130, 12)}}\n{share|${share(visible[p.dataIndex].value)}}`, rich: { name: text(theme, { color: theme.ink, fontSize: 12, fontWeight: 600, lineHeight: 17 }), share: text(theme, { fontSize: 12, lineHeight: 16 }) } },
        labelLine: { show: outside, length: 10, length2: 10, smooth: 0.2, lineStyle: { color: theme.grid } },
        data: visible.map((s) => {
          const i = slices.indexOf(s)
          return { name: s.name, value: s.value, itemStyle: { ...markFill(ctx, colorOf(i), i), borderRadius: theme.radius > 0 ? (donut ? 6 : 4) : 0 } }
        }),
      }],
    },
    // Slices named beside the ring need no key, and the ring can use the room.
    key: outside ? [] : slices.map((s, i) => ({ name: s.name, members: s.members, label: `${s.name} ${ctx.hidden.has(s.name) ? '' : share(s.value)}`.trim(), fill: colorOf(i), paint: patternSwatch(theme, i) })),
    notes: ctx.notes,
    table: [[config.xAxis?.field ?? 'category', config.yAxis?.field ?? 'value'], ...every.map(s => [s.name, s.value])],
  }
}

function buildRadar(ctx: Context): EChartBuild {
  const { theme, options, config } = ctx
  const chart = readCartesian(ctx)
  const { categories, shown } = chart
  const names = chart.all.map(s => s.name)
  const lit = litNames(ctx, names, () => null)
  const colorOf = (name: string): string => (lit && !lit.has(name) ? theme.quiet[2] : chart.colorOf(name))
  const values = extractSeriesYValues(shown)
  const max = Math.max(...values, 0) * 1.06 || 1
  const min = Math.min(...values, 0)
  const markers = chartMarkers('radar', categories.length, options.markers, theme.surface)
  const base = baseOption(ctx)
  return {
    option: {
      ...base,
      tooltip: {
        ...base.tooltip as object,
        trigger: 'item',
        formatter: (p: { name: string }) => {
          const s = shown.find(item => item.name === p.name)
          return s ? tooltipNode(s.name, categories.map((c, i) => ({ label: formatPeriodLabel(c), value: ctx.full(s.data[i] ?? 0) }))) : ''
        },
      },
      radar: {
        indicator: categories.map(name => ({ name: truncate(formatPeriodLabel(name), 110, FONT_SIZE), max, min })),
        // Room above and below for the names
        radius: Math.max(20, Math.min(ctx.width * 0.36, ctx.height / 2 - 34)),
        splitNumber: 4,
        axisName: text(theme, { color: theme.ink, fontWeight: 500 }),
        axisLine: { lineStyle: { color: theme.grid } },
        splitLine: { lineStyle: { color: theme.grid } },
        splitArea: { show: false },
      },
      series: [{
        type: 'radar',
        id: 'main',
        symbol: markers.size > 0 ? 'circle' : 'none',
        symbolSize: 7,
        emphasis: { focus: 'self', areaStyle: { opacity: 0.4 } },
        blur: { lineStyle: { opacity: 0.15 }, areaStyle: { opacity: 0.03 }, itemStyle: { opacity: 0.15 } },
        data: shown.map((s) => {
          const color = colorOf(s.name)
          const dash = theme.lineDashes[chart.indexOf(s.name) % Math.max(1, theme.lineDashes.length)] ?? 0
          return {
            name: s.name,
            value: s.data.map(v => v ?? 0),
            itemStyle: { color, borderColor: theme.surface, borderWidth: 1.5 },
            lineStyle: { color, width: 2.25, ...(dash > 0 ? { type: [dash, dash] } : {}) },
            areaStyle: { color, opacity: theme.fillMode === 'pattern' ? 0.06 : shown.length > 3 ? 0.08 : 0.2 },
          }
        }),
      }],
    },
    key: seriesKey(ctx, chart, colorOf, (i, color) => dashSwatch(theme, i, color)),
    notes: ctx.notes,
    table: categoryTable(categories, chart.all, config.xAxis?.field ?? 'category'),
  }
}

// ---------------------------------------------------------------------------
// Scatter, bubble, heatmap
// ---------------------------------------------------------------------------

/** Marks on a numeric X axis: positions are values, so nothing has to be looked up. */
function numericMarks(ctx: Context, xs: number[]): Record<string, unknown> {
  const numbers = (ctx.options.marks ?? []).flatMap(m => [m.at, m.to].filter(v => v !== undefined).map(Number))
  const axis = [...new Set(numbers.filter(Number.isFinite))].sort((a, b) => a - b)
  const marks = resolveChartMarks(ctx.config, axis.map(String), [])
  ctx.notes.push(...marks.missed)
  const middle = (Math.min(...xs) + Math.max(...xs)) / 2
  const built = markOptions(ctx, marks, i => axis[i], 1)
  const lines = (built.markLine as { data: Array<{ xAxis?: number, label?: object }> }).data
  return {
    ...built,
    markLine: { ...built.markLine as object, data: lines.map(l => (l.xAxis === undefined ? l : { ...l, label: { ...l.label, align: l.xAxis > middle ? 'right' : 'left' } })) },
  }
}

function buildScatter(ctx: Context): EChartBuild {
  const { theme, config, options } = ctx
  const groups = processChartDataForScatter(ctx.data, config).series
  const colors = palette(theme, groups.length)
  const names = groups.map(g => g.name)
  const lit = litNames(ctx, names, () => null)
  const colorOf = (name: string): string => (lit && !lit.has(name) ? theme.quiet[2] : colors[names.indexOf(name) % colors.length])
  const shown = groups.filter(g => !ctx.hidden.has(g.name))
  const points = shown.flatMap(g => g.data)
  const bubble = config.type === 'bubble' && Boolean(config.sizeField)
  const largest = Math.max(...groups.flatMap(g => g.data.map(p => Math.abs(p.z ?? 0))), 1e-9)
  const biggest = Math.max(24, Math.min(64, Math.min(ctx.width, ctx.height) * 0.14))
  const sizeOf = (z: number | undefined): number => Math.max(6, Math.sqrt(Math.abs(z ?? 0) / largest) * biggest)
  const dot = points.length > 400 ? 6 : points.length > 120 ? 8 : 11
  const xFormat = options.valueFormat && config.xAxis?.field === config.yAxis?.field ? options.valueFormat : inferChartValueFormat(config.xAxis?.field)
  const xScale = xFormat === 'percent' ? resolveChartPercentScale(ctx.data, config.xAxis?.field) : 1
  const title = (field: typeof config.xAxis): string => (field ? field.label || formatFieldLabel(field.field) : '')
  const trend = ctx.story ? linearTrend(points) : null
  const xs = points.map(p => p.x)
  const ends = trend ? [Math.min(...xs), Math.max(...xs)] : []
  const base = baseOption(ctx)
  const marksRoom = options.marks?.some(m => m.at !== undefined && m.y === undefined) ? 24 : 0
  const pattern = theme.fillMode === 'pattern'
  return {
    option: {
      ...base,
      tooltip: {
        ...base.tooltip as object,
        trigger: 'item',
        formatter: (p: { seriesName: string, value: number[] }) => tooltipNode(config.seriesField ? p.seriesName : ctx.story?.kicker ?? p.seriesName, [
          { label: title(config.xAxis), value: formatChartValue(p.value[0], xFormat, options.decimals, xScale) },
          { label: title(config.yAxis), value: ctx.full(p.value[1]) },
          ...(bubble ? [{ label: title(config.sizeField), value: formatChartValue(p.value[2], inferChartValueFormat(config.sizeField?.field)) }] : []),
        ]),
      },
      grid: { left: 4, right: 16, top: 12 + marksRoom, bottom: 4, outerBoundsMode: 'same', outerBoundsContain: 'all' },
      xAxis: { ...valueAxis(ctx, [-1], ctx.width / 2, axisName(ctx, 'x', true)), axisLabel: text(theme, { hideOverlap: true, formatter: (v: number) => formatCompactChartValue(v, xFormat, xScale) }), axisLine: { show: true, onZero: false, lineStyle: { color: theme.grid } } },
      yAxis: valueAxis(ctx, options.startAtZero === true ? points.map(p => p.y) : [-1], ctx.height, axisName(ctx, 'y', true, Math.max(...points.map(p => textWidth(ctx.short(p.y), FONT_SIZE)), 1) + 14)),
      series: [
        ...shown.map((g, i) => {
          const color = colorOf(g.name)
          const data = bubble ? [...g.data].sort((a, b) => Math.abs(b.z ?? 0) - Math.abs(a.z ?? 0)) : g.data
          return {
            type: 'scatter',
            id: g.name,
            name: g.name,
            large: points.length > 3000,
            symbol: pattern ? POINT_SHAPES[names.indexOf(g.name) % POINT_SHAPES.length] : 'circle',
            symbolSize: bubble ? (value: number[]) => sizeOf(value[2]) : dot,
            itemStyle: { color: pattern && names.indexOf(g.name) > 0 ? theme.surface : color, opacity: pattern ? 1 : bubble ? 0.62 : points.length > 400 ? 0.5 : 0.78, borderColor: pattern ? theme.ink : bubble ? color : theme.surface, borderWidth: 1 },
            animationDelay: stagger(data.length),
            emphasis: { focus: config.seriesField ? 'series' : 'none', scale: 1.25, itemStyle: { opacity: 1 } },
            blur: { itemStyle: { opacity: 0.12 } },
            data: data.map(p => (bubble ? [p.x, p.y, p.z ?? 0] : [p.x, p.y])),
            ...(i === 0 ? numericMarks(ctx, xs) : {}),
          }
        }),
        ...(trend
          ? [{ type: 'line', id: '__trend', name: 'Trend', silent: true, symbol: 'none', z: 1, tooltip: { show: false }, lineStyle: { color: theme.ink, opacity: 0.45, width: 1.5, type: [5, 5] }, data: ends.map(x => [x, trend.intercept + trend.slope * x]) }]
          : []),
      ],
    },
    key: config.seriesField ? groups.map((g, i) => ({ name: g.name, label: g.name, fill: colorOf(g.name), paint: shapeSwatch(theme, i) })) : [],
    notes: ctx.notes,
    table: [
      ['series', config.xAxis?.field ?? 'x', config.yAxis?.field ?? 'y', ...(bubble ? [config.sizeField!.field] : [])],
      ...groups.flatMap(g => g.data.map(p => [g.name, p.x, p.y, ...(bubble ? [p.z ?? null] : [])])),
    ],
  }
}

function buildHeatmap(ctx: Context): EChartBuild {
  const { theme, config, options } = ctx
  const { series: rows } = processChartDataForHeatmap(ctx.data, config)
  const columns = rows[0]?.data.map(cell => cell.x) ?? []
  const values = rows.flatMap(r => r.data.map(c => c.y))
  const max = Math.max(...values, 0)
  const min = Math.min(...values, 0)
  const low = mixColor(theme.surface, theme.accent, 0.1)
  const cold = opposite(theme)
  const fill = (v: number): string => (v >= 0 ? mixColor(low, theme.accent, max > 0 ? v / max : 0) : mixColor(mixColor(theme.surface, cold, 0.1), cold, min < 0 ? v / min : 0))
  const contrast = (a: string, b: string): number => {
    const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y)
    return (light + 0.05) / (dark + 0.05)
  }
  const readable = (color: string): string => (contrast(color, theme.ink) >= contrast(color, theme.surface) ? theme.ink : theme.surface)
  const rowPx = Math.min(ctx.width * 0.3, Math.max(...rows.map(r => textWidth(r.name, FONT_SIZE)), 1))
  const cellW = (ctx.width - rowPx - 20) / Math.max(1, columns.length)
  const cellH = (ctx.height - 40) / Math.max(1, rows.length)
  const labelled = cellH >= 18 && cellW >= Math.max(...values.map(v => textWidth(ctx.short(v), FONT_SIZE)), 1) + 4
  const step = Math.max(1, Math.ceil((Math.max(...periodAxisLabels(columns).map(l => textWidth(l.split('\n')[0], FONT_SIZE)), 1) + 8) / cellW))
  const shownStep = Math.min(step, Math.max(1, Math.ceil(44 / cellW)))
  const isPeriods = columns.some(c => formatPeriodLabel(c) !== c)
  const every = isPeriods ? step : shownStep
  const axisLabels = periodAxisLabels(columns, every)
  const base = baseOption(ctx)
  const outline = ctx.story && options.emphasis !== 'palette' ? max : null
  const measure = config.colorField ? config.colorField.label || formatFieldLabel(config.colorField.field) : 'Value'
  const cells = rows.flatMap((row, y) => row.data.map((cell, x) => {
    const color = fill(cell.y)
    const isPeak = outline !== null && cell.y === outline && max > min
    return {
      value: [x, y, cell.y],
      itemStyle: { color, borderRadius: theme.radius > 0 ? Math.min(6, cellH / 4) : 0, borderWidth: isPeak ? 2 : Math.min(3, cellW / 10), borderColor: isPeak ? theme.ink : theme.surface },
      label: { show: labelled, formatter: ctx.short(cell.y), ...text(theme, { color: readable(color), fontWeight: isPeak ? 700 : 500 }) },
      isPeak,
    }
  }))
  // Cells are painted in order, so a peak drawn last keeps its whole outline.
  cells.sort((a, b) => Number(a.isPeak) - Number(b.isPeak))
  return {
    option: {
      ...base,
      tooltip: {
        ...base.tooltip as object,
        trigger: 'item',
        formatter: (p: { value: number[] }) => tooltipNode(`${formatPeriodLabel(rows[p.value[1]].name)} · ${formatPeriodLabel(columns[p.value[0]])}`, [{ label: measure, value: ctx.full(p.value[2]), color: fill(p.value[2]) }]),
      },
      grid: { left: 4, right: 4, top: 4, bottom: 4, outerBoundsMode: 'same', outerBoundsContain: 'all' },
      xAxis: {
        type: 'category',
        data: columns,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: text(theme, { lineHeight: 15, interval: (i: number) => i % every === 0, formatter: (_: string, i: number) => (isPeriods ? axisLabels[i] : truncate(columns[i], cellW * every - 6, FONT_SIZE)) }),
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: rows.map(r => r.name),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: text(theme, { color: theme.ink, formatter: (name: string) => truncate(formatPeriodLabel(name), rowPx + 8, FONT_SIZE) }),
      },
      // Cells carry their own colours; ECharts still wants a scale before it will draw a heatmap.
      visualMap: { show: false, min, max, inRange: { opacity: 1 }, dimension: 2 },
      series: [{ type: 'heatmap', id: 'main', data: cells, animationDelay: stagger(cells.length), emphasis: { itemStyle: { borderColor: theme.ink, borderWidth: 2 } } }],
    },
    key: max > min ? [min, max].map(v => ({ name: null, label: ctx.short(v), fill: fill(v) })) : [],
    notes: ctx.notes,
    table: [[config.yAxis?.field ?? 'row', ...columns], ...rows.map(r => [r.name, ...r.data.map(c => c.y)])],
  }
}

// ---------------------------------------------------------------------------

const BUILDERS: Partial<Record<ChartConfig['type'], (ctx: Context) => EChartBuild>> = {
  bar: buildBar,
  stackedBar: buildBar,
  line: buildLine,
  area: buildLine,
  pie: buildPie,
  donut: buildPie,
  radar: buildRadar,
  scatter: buildScatter,
  bubble: buildScatter,
  heatmap: buildHeatmap,
}

/** Whether `mountEChart` can draw this type. */
export function canDrawWithECharts(type: ChartConfig['type']): boolean {
  return type in BUILDERS
}

export function buildEChart(input: EChartInput): EChartBuild {
  const { config, data } = input
  const options = config.options ?? {}
  const measure = config.type === 'heatmap' ? config.colorField : config.yAxis
  const transform = config.type === 'line' || config.type === 'area' ? options.valueTransform ?? 'none' : 'none'
  const relative = transform === 'pctChange' || transform === 'drawdown'
  const format = relative
    ? 'percent'
    : transform === 'indexed100'
      ? 'number'
      : options.valueFormat ?? inferChartValueFormat(measure?.field, options.title, measure?.aggregation)
  const scale = format === 'percent' && !relative ? resolveChartPercentScale(data, measure?.field) : 1
  const ctx: Context = {
    ...input,
    options,
    short: v => (format === 'percent' || Math.abs(v) < 1000 ? formatChartValue(v, format, options.decimals, scale) : formatCompactChartValue(v, format, scale)),
    full: v => formatChartValue(v, format, options.decimals, scale),
    notes: [],
  }
  const build = BUILDERS[config.type]
  if (!build)
    return { option: { series: [] as SeriesOption[] }, key: [], notes: [`"${config.type}" is not drawn by ECharts.`], table: [] }
  return build(ctx)
}
