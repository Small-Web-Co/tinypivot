/**
 * TinyPivot Core - Chart Utilities
 * Framework-agnostic chart data processing and configuration
 */
import type {
  ChartAggregation,
  ChartConfig,
  ChartData,
  ChartFieldInfo,
  ChartMarkers,
  ChartSeries,
  ChartSortOrder,
  ChartThemePreset,
  ChartType,
  ChartValueTransform,
  FieldRole,
  FieldRoleOverrides,
} from '../types/index.js'
import { EXTENDED_THEMES } from '../theme/extended-themes.js'
import { looksLikeDate } from '../utils/index.js'
import { chartEngine, getChartTypeInfo } from './registry.js'

export * from './d3-data.js'
export * from './d3-theme.js'
export {
  detectGeography,
  matchRegion,
  matchRegions,
  normalizeRegionName,
  regionDisplayName,
  US_STATE_ROWS,
} from './geo.js'
export type { MatchedRegion, RegionKind, RegionMatch, RegionMatchResult, ResolvedGeography } from './geo.js'
export { resolveChartMarks, resolveHighlight } from './marks.js'
export type { BandMark, EventMark, PointMark, ResolvedMarks, TargetMark } from './marks.js'
export { formatPeriodLabel, periodAxisLabels } from './period.js'
export {
  CHART_CATEGORY_LABELS,
  CHART_CATEGORY_ORDER,
  CHART_TYPE_CATEGORIES,
  CHART_TYPE_IDS,
  CHART_TYPES,
  chartEngine,
  getChartRenderer,
  getChartTypeInfo,
  getChartZoneLabels,
  getEffectiveChartOptions,
  groupChartTypesByCategory,
  isD3ChartConfig,
  isD3ChartType,
  resolveChartType,
} from './registry.js'
export type { ChartTypeGroup } from './registry.js'
export { missingPeriods, reviewChart } from './review.js'
export type { ChartAdvice, ChartAdviceRule } from './review.js'
export { buildChartStory, categoryNoun, chartFootnote, chartKicker, commonLabelPrefix } from './story.js'

export type { ChartStory } from './story.js'

/** Dispatch on a chart's host before copying its SVG: clears the tooltip, crosshair and hover state at once. */
export const CHART_SETTLE_EVENT = 'vpg-chart-settle'

/**
 * Aggregation options for measures
 */
export const CHART_AGGREGATIONS: Array<{ value: ChartAggregation, label: string, symbol: string }> = [
  { value: 'sum', label: 'Sum', symbol: 'SUM' },
  { value: 'count', label: 'Count', symbol: 'COUNT' },
  { value: 'avg', label: 'Average', symbol: 'AVG' },
  { value: 'min', label: 'Minimum', symbol: 'MIN' },
  { value: 'max', label: 'Maximum', symbol: 'MAX' },
  { value: 'countDistinct', label: 'Count Distinct', symbol: 'DISTINCT' },
]

/**
 * Curated code-style & quantitative color palettes for charts and MCP views.
 */
export const CHART_THEME_PRESETS: Record<ChartThemePreset, { label: string, description: string, colors: string[] }> = {
  'code': {
    label: 'Code',
    description: 'Crisp IDE cyan, emerald, violet, and amber accents',
    colors: ['#38bdf8', '#34d399', '#a78bfa', '#fbbf24', '#fb7185', '#22d3ee', '#818cf8', '#f97316'],
  },
  'phosphor': {
    label: 'Phosphor',
    description: 'Terminal emerald primary with distinct high-contrast companion accents',
    colors: ['#22c55e', '#06b6d4', '#eab308', '#a855f7', '#f97316', '#ec4899', '#38bdf8', '#84cc16'],
  },
  'nord': {
    label: 'Nord',
    description: 'Calm frost, glacier, and aurora editorial palette',
    colors: ['#88c0d0', '#bf616a', '#a3be8c', '#ebcb8b', '#b48ead', '#d08770', '#5e81ac', '#8fbcbb'],
  },
  'thermal': {
    label: 'Thermal',
    description: 'High-contrast quantitative coral, rose, gold, and sky',
    colors: ['#f97316', '#e11d48', '#eab308', '#38bdf8', '#a855f7', '#10b981', '#06b6d4', '#ec4899'],
  },
  'mono': {
    label: 'Mono',
    description: 'Clean indigo lead with crisp muted-editorial secondary hues',
    colors: ['#6366f1', '#0d9488', '#d97706', '#e11d48', '#475569', '#0284c7', '#7c3aed', '#65a30d'],
  },
  'daylight': {
    label: 'Daylight',
    description: 'Clean white canvas, crisp slate ink, high-legibility blue & teal',
    colors: ['#2563eb', '#0d9488', '#d97706', '#e11d48', '#7c3aed', '#0891b2', '#65a30d', '#db2777'],
  },
  'sand': {
    label: 'Sand',
    description: 'Soft warm off-white surface to cut glare, calm cobalt & sage',
    colors: ['#1d4ed8', '#0f766e', '#c2410c', '#7c3aed', '#be123c', '#0284c7', '#4d7c0f', '#d97706'],
  },
  'graphite': {
    label: 'Graphite',
    description: 'Low-glare neutral charcoal dark mode with soft off-white text',
    colors: ['#60a5fa', '#34d399', '#fbbf24', '#fb7185', '#a78bfa', '#f97316', '#2dd4bf', '#e879f9'],
  },
  'paper': {
    label: 'Paper',
    description: 'Warm paper, black ink and one orange accent',
    colors: ['#e8502a', '#1c1c1c', '#2f855a', '#c98a1a', '#2b6cb0', '#9b2c6b', '#0d9488', '#6b46c1'],
  },
  'greenbar': {
    label: 'Greenbar',
    description: 'Ledger-paper greens with ink and brass accents',
    colors: ['#0f7a4f', '#17201a', '#c2410c', '#2563eb', '#b58a1a', '#9333ea', '#0891b2', '#be123c'],
  },
  'onebit': {
    label: '1-Bit',
    description: 'One ink, told apart by pattern instead of colour',
    colors: ['#111111', '#111111', '#111111', '#111111', '#111111', '#111111', '#111111', '#111111'],
  },
  'crt-amber': {
    label: 'Amber CRT',
    description: 'Glowing amber phosphor lead with distinct retro terminal accents',
    colors: ['#ffb000', '#ff5a3c', '#38d9a9', '#74c0fc', '#da77f2', '#a9e34b', '#ffe066', '#ff8787'],
  },
  'crt-green': {
    label: 'Green CRT',
    description: 'Glowing green phosphor lead with distinct retro terminal accents',
    colors: ['#35d689', '#38bdf8', '#facc15', '#f472b6', '#fb923c', '#a78bfa', '#2dd4bf', '#ef4444'],
  },
  ...(Object.fromEntries(
    Object.values(EXTENDED_THEMES).map(t => [
      t.id,
      {
        label: t.label,
        description: t.description ?? `${t.appearance === 'light' ? 'Light' : 'Dark'} standard palette`,
        colors: [...t.colors],
      },
    ]),
  ) as Record<keyof typeof EXTENDED_THEMES, { label: string, description: string, colors: string[] }>),
}

/** Every chart preset id, in menu order. */
export const CHART_THEME_IDS = Object.keys(CHART_THEME_PRESETS) as ChartThemePreset[]

interface HslColor {
  h: number
  s: number
  l: number
}

function hexToHsl(color: string): HslColor | null {
  const hex = color.trim().replace(/^#/, '')
  if (!/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(hex))
    return null
  const full = hex.length === 3 ? hex.split('').map(c => c + c).join('') : hex
  const r = Number.parseInt(full.slice(0, 2), 16) / 255
  const g = Number.parseInt(full.slice(2, 4), 16) / 255
  const b = Number.parseInt(full.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0)
    return { h: 0, s: 0, l: l * 100 }
  const s = d / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (max === r)
    h = ((g - b) / d + (g < b ? 6 : 0)) * 60
  else if (max === g)
    h = ((b - r) / d + 2) * 60
  else
    h = ((r - g) / d + 4) * 60
  return { h, s: s * 100, l: l * 100 }
}

function hslToHex(h: number, s: number, l: number): string {
  const hh = ((h % 360) + 360) % 360
  const ss = Math.max(0, Math.min(100, s)) / 100
  const ll = Math.max(0, Math.min(100, l)) / 100
  const c = (1 - Math.abs(2 * ll - 1)) * ss
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1))
  const m = ll - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (hh < 60)
    [r, g, b] = [c, x, 0]
  else if (hh < 120)
    [r, g, b] = [x, c, 0]
  else if (hh < 180)
    [r, g, b] = [0, c, x]
  else if (hh < 240)
    [r, g, b] = [0, x, c]
  else if (hh < 300)
    [r, g, b] = [x, 0, c]
  else
    [r, g, b] = [c, 0, x]
  const toHex = (v: number) => Math.round((v + m) * 255).toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function hueDistance(a: number, b: number): number {
  const diff = Math.abs(a - b) % 360
  return diff > 180 ? 360 - diff : diff
}

function colorSeparation(a: HslColor, b: HslColor): number {
  const aChromatic = a.s >= 14
  const bChromatic = b.s >= 14
  if (!aChromatic && !bChromatic)
    return Math.abs(a.l - b.l) * 1.6
  if (!aChromatic || !bChromatic)
    return 40 + Math.abs(a.l - b.l)
  const dh = hueDistance(a.h, b.h)
  const dl = Math.abs(a.l - b.l)
  const ds = Math.abs(a.s - b.s)
  return dh + dl * 1.35 + ds * 0.2
}

const DARK_CHART_PRESETS = new Set<string>([
  'code',
  'phosphor',
  'nord',
  'thermal',
  'graphite',
  'crt-amber',
  'crt-green',
  ...Object.values(EXTENDED_THEMES).filter(t => t.appearance === 'dark').map(t => t.id),
])

/**
 * Expands a theme's anchor colors into a perceptually differentiated categorical palette
 * of `targetCount` distinct colors so multi-category charts & legends do not repeat hues.
 */
export function expandDistinctPalette(baseColors: readonly string[], targetCount = 16, isDark = false): string[] {
  const wanted = Math.max(1, Math.round(targetCount))
  if (baseColors.length === 0)
    return Array.from({ length: wanted }, (_, i) => hslToHex((i * 137.508) % 360, 68, isDark ? 62 : 44))

  // Preserve intentional single-ink themes (e.g. 1-Bit pattern mode)
  const uniqueBase = new Set(baseColors.map(c => c.toLowerCase()))
  if (uniqueBase.size === 1)
    return Array.from<string>({ length: wanted }).fill(baseColors[0])

  const out: string[] = []
  const hsls: HslColor[] = []
  const seen = new Set<string>()

  // Keep signature lead colors when distinct, then subsequent anchors only if visually distinct
  baseColors.forEach((hex, idx) => {
    const key = hex.trim().toLowerCase()
    const parsed = hexToHsl(hex)
    if (!parsed || seen.has(key))
      return
    if ((idx === 0 || (idx === 1 && colorSeparation(parsed, hsls[0]) >= 10)) || hsls.every(prev => colorSeparation(parsed, prev) >= 28)) {
      seen.add(key)
      out.push(hex)
      hsls.push(parsed)
    }
  })

  const bands: Array<{ s: number, l: number }> = isDark
    ? [
        { s: 74, l: 62 },
        { s: 80, l: 76 },
        { s: 66, l: 47 },
        { s: 58, l: 69 },
      ]
    : [
        { s: 68, l: 43 },
        { s: 74, l: 31 },
        { s: 66, l: 55 },
        { s: 52, l: 38 },
      ]

  const minBandGap = [36, 26, 20, 14]

  while (out.length < wanted) {
    let bestHex = ''
    let bestHsl: HslColor | null = null
    let bestScore = -1

    for (let bIdx = 0; bIdx < bands.length; bIdx++) {
      const band = bands[bIdx]
      let bandBestScore = -1
      let bandBestHsl: HslColor | null = null
      for (let h = 0; h < 360; h += 5) {
        const candHex = hslToHex(h, band.s, band.l).toLowerCase()
        if (seen.has(candHex))
          continue
        const cand: HslColor = { h, s: band.s, l: band.l }
        const minSep = hsls.reduce((acc, prev) => Math.min(acc, colorSeparation(cand, prev)), Number.POSITIVE_INFINITY)
        if (minSep > bandBestScore) {
          bandBestScore = minSep
          bandBestHsl = cand
        }
      }
      if (bandBestHsl && bandBestScore >= minBandGap[bIdx]) {
        bestScore = bandBestScore
        bestHsl = bandBestHsl
        bestHex = hslToHex(bandBestHsl.h, bandBestHsl.s, bandBestHsl.l)
        break
      }
      if (bandBestHsl && bandBestScore > bestScore) {
        bestScore = bandBestScore
        bestHsl = bandBestHsl
        bestHex = hslToHex(bandBestHsl.h, bandBestHsl.s, bandBestHsl.l)
      }
    }

    if (!bestHsl || !bestHex)
      break
    seen.add(bestHex.toLowerCase())
    out.push(bestHex)
    hsls.push(bestHsl)
  }

  return out.slice(0, wanted)
}

const EXPANDED_PALETTE_CACHE = new Map<string, string[]>()

/**
 * Resolve palette colors for a named chart theme preset (defaults to 'code').
 * Returns at least 16 perceptually distinct theme-harmonized colors (or `count` if higher)
 * so multi-category charts and legends avoid repeating colors.
 */
export function getChartThemeColors(preset: ChartThemePreset = 'code', count = 16): string[] {
  const wanted = Math.max(8, Math.round(count))
  const cacheKey = `${preset}:${wanted}`
  const cached = EXPANDED_PALETTE_CACHE.get(cacheKey)
  if (cached)
    return cached
  const base = CHART_THEME_PRESETS[preset]?.colors ?? CHART_THEME_PRESETS.code.colors
  const expanded = expandDistinctPalette(base, wanted, DARK_CHART_PRESETS.has(preset))
  EXPANDED_PALETTE_CACHE.set(cacheKey, expanded)
  return expanded
}

/**
 * Default color palette for charts (Code IDE preset — works in light and dark mode)
 */
export const CHART_COLORS = CHART_THEME_PRESETS.code.colors

/** Longest series that still gets a point on every value when markers are `auto`. */
export const AUTO_MARKER_MAX_POINTS = 12

export const CHART_MARKER_OPTIONS: Array<{ value: ChartMarkers, label: string }> = [
  { value: 'auto', label: 'Points: auto' },
  { value: 'none', label: 'Points: off' },
  { value: 'all', label: 'Points: on' },
]

/** Point markers for a chart: points on scatter, radar, line, and area charts. */
export function chartMarkers(
  type: ChartType,
  pointCount: number,
  setting: ChartMarkers = 'auto',
  surfaceColor = '#ffffff',
): { size: number, strokeWidth?: number, strokeColors?: string, hover?: { size?: number, sizeOffset?: number } } {
  if (type === 'scatter') {
    return {
      size: pointCount > 120 ? 4 : 6,
      strokeWidth: 1.5,
      strokeColors: surfaceColor,
      hover: { sizeOffset: 2 },
    }
  }
  if (type === 'radar') {
    return {
      size: setting === 'none' ? 0 : 4,
      strokeWidth: 1.5,
      strokeColors: surfaceColor,
      hover: { size: setting === 'none' ? 0 : 6 },
    }
  }
  if (type !== 'line' && type !== 'area')
    return { size: 0 }
  const show = setting === 'all' || (setting === 'auto' && pointCount <= AUTO_MARKER_MAX_POINTS)
  return {
    size: show ? 3 : 0,
    strokeWidth: 2,
    strokeColors: surfaceColor,
    hover: { size: setting === 'none' ? 0 : 5 },
  }
}

/**
 * Detect the role of a field based on its data.
 *
 * When values are native JS `number` types (not numeric strings), they are
 * treated as measures regardless of cardinality — the consumer has already
 * signaled intent by providing typed numeric data.
 *
 * Pass `overrides` to explicitly set a field's role, bypassing auto-detection.
 */
export function detectFieldRole(
  data: Record<string, unknown>[],
  field: string,
  overrides?: FieldRoleOverrides,
): FieldRole {
  // Explicit override takes priority over any heuristic
  if (overrides?.[field]) {
    return overrides[field]
  }

  if (data.length === 0)
    return 'dimension'

  const sample = data.slice(0, 100)
  const values = sample.map(row => row[field]).filter(v => v !== null && v !== undefined)

  if (values.length === 0)
    return 'dimension'

  // Check if numeric
  let numericCount = 0
  let jsNumberCount = 0
  let dateCount = 0

  for (const val of values) {
    if (typeof val === 'number' || (!Number.isNaN(Number(val)) && val !== '' && typeof val !== 'boolean')) {
      numericCount++
      if (typeof val === 'number') {
        jsNumberCount++
      }
    }
    if (looksLikeDate(val)) {
      dateCount++
    }
  }

  const threshold = values.length * 0.8

  // Temporal detection (date fields)
  if (dateCount >= threshold) {
    return 'temporal'
  }

  // Measure detection (numeric with sufficient cardinality OR native JS numbers)
  if (numericCount >= threshold) {
    // If every numeric value is a native JS number, the consumer has already
    // typed the data — trust it as a measure regardless of cardinality.
    const allJSNumbers = jsNumberCount >= numericCount
    if (allJSNumbers) {
      return 'measure'
    }

    const uniqueCount = new Set(values.map(String)).size
    // If high cardinality relative to count, it's a measure
    // If low cardinality (like "1, 2, 3" categories), treat as dimension
    if (uniqueCount > Math.min(values.length * 0.3, 20)) {
      return 'measure'
    }
  }

  return 'dimension'
}

/**
 * Analyze all fields in a dataset for chart building.
 *
 * Pass `overrides` to explicitly set field roles, bypassing auto-detection
 * for specific columns.
 */
export function analyzeFieldsForChart(
  data: Record<string, unknown>[],
  overrides?: FieldRoleOverrides,
): ChartFieldInfo[] {
  if (data.length === 0)
    return []

  const fields = Object.keys(data[0])
  const result: ChartFieldInfo[] = []

  for (const field of fields) {
    const values = data.map(row => row[field]).filter(v => v !== null && v !== undefined)
    const role = detectFieldRole(data, field, overrides)
    const uniqueSet = new Set(values.map(String))

    let dataType: 'string' | 'number' | 'date' | 'boolean' = 'string'
    let min: number | undefined
    let max: number | undefined

    if (role === 'measure') {
      dataType = 'number'
      const nums = values.map(v => Number(v)).filter(n => !Number.isNaN(n))
      if (nums.length > 0) {
        min = Math.min(...nums)
        max = Math.max(...nums)
      }
    }
    else if (role === 'temporal') {
      dataType = 'date'
    }
    else {
      // Check for boolean
      const boolCount = values.filter(v => typeof v === 'boolean' || v === 'true' || v === 'false').length
      if (boolCount >= values.length * 0.8) {
        dataType = 'boolean'
      }
    }

    result.push({
      field,
      label: formatFieldLabel(field),
      role,
      dataType,
      uniqueCount: uniqueSet.size,
      sampleValues: Array.from(uniqueSet).slice(0, 5),
      min,
      max,
    })
  }

  return result
}

/**
 * Format field name as label
 */
export function formatFieldLabel(field: string): string {
  return field
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ')
}

/** Extracts all finite numeric Y values from axis series (`number[]`, `{ x, y }[]`, or `[x, y, z?][]`). */
export function extractSeriesYValues(series: unknown): number[] {
  if (!Array.isArray(series))
    return []
  const values: number[] = []
  for (const entry of series) {
    if (typeof entry === 'number' && Number.isFinite(entry)) {
      values.push(entry)
      continue
    }
    const pts = (entry as { data?: unknown[] } | null)?.data
    if (!Array.isArray(pts))
      continue
    for (const pt of pts) {
      if (typeof pt === 'number' && Number.isFinite(pt)) {
        values.push(pt)
      }
      else if (Array.isArray(pt) && typeof pt[1] === 'number' && Number.isFinite(pt[1])) {
        values.push(pt[1])
      }
      else if (pt && typeof pt === 'object' && typeof (pt as { y?: unknown }).y === 'number' && Number.isFinite((pt as { y: number }).y)) {
        values.push((pt as { y: number }).y)
      }
    }
  }
  return values
}

/**
 * Best-practice Y-axis baseline: start at 0 by default whenever all finite values are non-negative,
 * unless the caller explicitly sets `startAtZero: false`. Negative values naturally include 0.
 */
export function shouldStartYAxisAtZero(values: number[], startAtZeroOption?: boolean): boolean {
  if (startAtZeroOption === false)
    return false
  for (const v of values) {
    if (Number.isFinite(v) && v < 0)
      return false
  }
  return true
}

/**
 * Check if a chart configuration is valid/complete
 */
export function isChartConfigValid(config: ChartConfig): boolean {
  if (!getChartTypeInfo(config.type))
    return false
  if (config.type === 'custom')
    return Boolean(chartEngine(config) === 'infographic' || config.options?.customSpec?.layers?.length || (config.xAxis && config.yAxis))
  if (config.type === 'boxplot')
    return Boolean(config.yAxis)
  if (config.type === 'network')
    return Boolean(config.xAxis && (config.seriesField || config.colorField))
  if (config.type === 'sankey')
    return Boolean(config.xAxis && config.yAxis && (config.seriesField || config.colorField))
  if (config.type === 'bump')
    return Boolean(config.xAxis && config.yAxis && config.seriesField)
  if (!config.xAxis || !config.yAxis)
    return false
  // Heatmap needs a measure for colour intensity; a slope chart needs periods to compare
  if (config.type === 'heatmap')
    return !!config.colorField
  if (config.type === 'slope')
    return !!config.seriesField
  return true
}

/**
 * Get guidance message for current chart state
 */
export function getChartGuidance(config: ChartConfig): string {
  const typeInfo = getChartTypeInfo(config.type)
  if (!typeInfo)
    return 'Select a chart type to begin'

  if (!config.xAxis && !config.yAxis) {
    return typeInfo.guidance
  }

  switch (config.type) {
    case 'bar':
    case 'line':
    case 'area':
      if (!config.xAxis)
        return 'Drag a category field to the X-axis'
      if (!config.yAxis)
        return 'Drag a number field to the Y-axis'
      if (!config.seriesField)
        return 'Optionally add a field to Color for grouped series'
      return 'Chart is ready! Adjust options as needed.'

    case 'stackedBar':
      if (!config.xAxis)
        return 'Drag a category field to the X-axis'
      if (!config.yAxis)
        return 'Drag a number field to the Y-axis'
      if (!config.seriesField)
        return 'Add a field to Series to define stacked segments'
      return 'Chart is ready! Each series is stacked within the bar.'

    case 'pie':
    case 'donut':
      if (!config.xAxis)
        return 'Drag a category field (slices)'
      if (!config.yAxis)
        return 'Drag a number field (values)'
      return 'Chart is ready!'

    case 'radar':
      if (!config.xAxis)
        return 'Drag a category field for axes'
      if (!config.yAxis)
        return 'Drag a number field for values'
      return 'Chart is ready!'

    case 'scatter':
      if (!config.xAxis)
        return 'Drag a number field to X-axis'
      if (!config.yAxis)
        return 'Drag a number field to Y-axis'
      if (!config.seriesField)
        return 'Optionally add a category to color points by group'
      return 'Tip: Filter data first for clearer visualizations'

    case 'bubble':
      if (!config.xAxis)
        return 'Drag a number field to X-axis'
      if (!config.yAxis)
        return 'Drag a number field to Y-axis'
      if (!config.sizeField)
        return 'Drag a number field to Size for bubble size'
      return 'Tip: Filter to fewer records for readable bubbles'

    case 'heatmap':
      if (!config.xAxis)
        return 'Drag a category field to X-axis'
      if (!config.yAxis)
        return 'Drag a category field to Y-axis'
      if (!config.colorField)
        return 'Drag a number field to Value for color intensity'
      return 'Chart is ready!'

    default:
      return getZoneGuidance(config)
  }
}

/** Chart types drawn as connected lines, where a missing value is a gap rather than a zero. */
const GAPPED_CHART_TYPES: ReadonlySet<ChartType> = new Set<ChartType>(['line', 'area'])

/** Parses a numeric cell value, including formatted strings like `"100%"`, `"$1,250.50"`, or `"1,200"`. */
export function parseNumericCell(raw: unknown): number {
  if (typeof raw === 'number')
    return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed)
      return Number.NaN
    const direct = Number(trimmed)
    if (!Number.isNaN(direct))
      return direct
    const cleaned = trimmed.replace(/^([+-]?)[$€£¥]\s*/, '$1').replace(/,/g, '').replace(/\s*%$/, '')
    return cleaned ? Number(cleaned) : Number.NaN
  }
  return Number(raw)
}

/**
 * Reads the number a row contributes to a measure. Counting works on any column, so text is
 * kept: a plain count only needs a placeholder, and a distinct count gets one id per value.
 * Every other aggregation needs a real number, and text reads as NaN so the row is skipped.
 */
export function createMeasureReader(aggregation: ChartAggregation): (raw: unknown) => number {
  if (aggregation === 'count')
    return () => 1
  if (aggregation === 'countDistinct') {
    const ids = new Map<string, number>()
    return (raw) => {
      const key = String(raw)
      if (!ids.has(key))
        ids.set(key, ids.size)
      return ids.get(key) as number
    }
  }
  return parseNumericCell
}

/** Guidance from the type's drop-zone labels, for types without a hand-written script. */
function getZoneGuidance(config: ChartConfig): string {
  const info = getChartTypeInfo(config.type)!
  if (!config.xAxis)
    return `Drag a field to ${info.zones.xAxis}`
  if (!config.yAxis)
    return `Drag a field to ${info.zones.yAxis}`
  const size = info.zones.size
  if (size && !config[size.slot])
    return `Optionally drag a field to ${size.label}`
  const extra = info.zones.extra
  if (extra && !config[extra.slot])
    return `Optionally drag a field to ${extra.label}`
  return 'Chart is ready!'
}

/**
 * Apply aggregation to values
 */
export function aggregateValues(values: number[], aggregation: ChartAggregation): number {
  if (values.length === 0)
    return 0

  switch (aggregation) {
    case 'sum':
      return values.reduce((a, b) => a + b, 0)
    case 'count':
      return values.length
    case 'avg':
      return values.reduce((a, b) => a + b, 0) / values.length
    case 'min':
      return Math.min(...values)
    case 'max':
      return Math.max(...values)
    case 'countDistinct':
      return new Set(values).size
    default:
      return values.reduce((a, b) => a + b, 0)
  }
}

const TEMPORAL_CATEGORY_RE = /^(?:\d{4}(?:-\d{2}(?:-\d{2})?)?|Q[1-4](?:\s*\d{4})?|\d{4}\s*Q[1-4]|FY\d{2,4}|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/i

/** Whether the X axis runs over time: a temporal field, or labels that read as periods. */
export function isTemporalCategories(config: ChartConfig, categories: string[]): boolean {
  if (config.xAxis?.role === 'temporal')
    return true
  if (categories.length === 0)
    return false
  const matches = categories.filter(c => TEMPORAL_CATEGORY_RE.test(c.trim())).length
  return matches / categories.length >= 0.7
}

export function resolveChartSortOrder(config: ChartConfig, categories: string[]): ChartSortOrder {
  if (config.options?.sortOrder)
    return config.options.sortOrder
  if (isTemporalCategories(config, categories))
    return 'label-asc'
  return getChartTypeInfo(config.type)?.defaults?.sortOrder ?? 'label-asc'
}

const MONTH_INDEX: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
}

function parseTemporalSortKey(label: string): number | null {
  const trimmed = label.trim()

  // Quarter formats: "Q1", "Q2 2026", "2026 Q3", "2026-Q4"
  const qFirst = /^Q([1-4])(?:\s*[-/]?\s*(\d{4}))?$/i.exec(trimmed)
  if (qFirst) {
    const year = qFirst[2] ? Number.parseInt(qFirst[2], 10) : 0
    return year * 10 + Number.parseInt(qFirst[1], 10)
  }
  const yFirst = /^(\d{4})\s*[-/]?\s*Q([1-4])$/i.exec(trimmed)
  if (yFirst) {
    return Number.parseInt(yFirst[1], 10) * 10 + Number.parseInt(yFirst[2], 10)
  }

  // Month formats: "Jan", "January", "Jan 2026", "2026 Jan"
  const mFirst = /^([a-z]+)(?:\s+(\d{4}))?$/i.exec(trimmed)
  if (mFirst) {
    const mIdx = MONTH_INDEX[mFirst[1].toLowerCase()]
    if (mIdx !== undefined) {
      const year = mFirst[2] ? Number.parseInt(mFirst[2], 10) : 0
      return year * 100 + mIdx
    }
  }
  const ymMatch = /^(\d{4})\s+([a-z]+)$/i.exec(trimmed)
  if (ymMatch) {
    const mIdx = MONTH_INDEX[ymMatch[2].toLowerCase()]
    if (mIdx !== undefined) {
      return Number.parseInt(ymMatch[1], 10) * 100 + mIdx
    }
  }

  return null
}

export function compareLabels(a: string, b: string): number {
  const numA = Number.parseFloat(a)
  const numB = Number.parseFloat(b)
  if (!Number.isNaN(numA) && !Number.isNaN(numB) && String(numA) === a.trim() && String(numB) === b.trim()) {
    return numA - numB
  }
  const tempA = parseTemporalSortKey(a)
  const tempB = parseTemporalSortKey(b)
  if (tempA !== null && tempB !== null) {
    return tempA - tempB
  }
  return a.localeCompare(b)
}

/**
 * Process raw data into chart-ready format
 */
export function processChartData(
  data: Record<string, unknown>[],
  config: ChartConfig,
): ChartData {
  if (!config.xAxis || !config.yAxis || data.length === 0) {
    return { categories: [], series: [] }
  }

  const xField = config.xAxis.field
  const yField = config.yAxis.field
  const yAggregation = config.yAxis.aggregation || 'sum'
  const readMeasure = createMeasureReader(yAggregation)
  const seriesField = config.seriesField?.field

  // Group data by x-axis values (preserving Map insertion order for 'data' sort mode)
  const grouped = new Map<string, Map<string, number[]>>()

  for (const row of data) {
    const rawY = row[yField]
    if (rawY === null || rawY === undefined || rawY === '')
      continue

    const xValue = String(row[xField] ?? '(blank)')
    const yValue = readMeasure(rawY)
    const seriesValue = seriesField ? String(row[seriesField] ?? '(blank)') : '_default'

    if (Number.isNaN(yValue))
      continue

    if (!grouped.has(xValue)) {
      grouped.set(xValue, new Map())
    }
    const xGroup = grouped.get(xValue)!

    if (!xGroup.has(seriesValue)) {
      xGroup.set(seriesValue, [])
    }
    xGroup.get(seriesValue)!.push(yValue)
  }

  // Get all series names
  const seriesNames = new Set<string>()
  for (const xGroup of grouped.values()) {
    for (const seriesName of xGroup.keys()) {
      seriesNames.add(seriesName)
    }
  }

  // Determine effective category order (value-desc, value-asc, label-asc, label-desc, or data/grid order)
  const rawCategories = Array.from(grouped.keys())
  const sortOrder = resolveChartSortOrder(config, rawCategories)

  let categories: string[]
  if (sortOrder === 'data') {
    categories = rawCategories
  }
  else if (sortOrder === 'value-desc' || sortOrder === 'value-asc') {
    const totals = new Map<string, number>()
    for (const category of rawCategories) {
      const xGroup = grouped.get(category)!
      let sum = 0
      for (const seriesName of seriesNames) {
        const values = xGroup.get(seriesName) || []
        sum += aggregateValues(values, yAggregation)
      }
      totals.set(category, sum)
    }
    const dir = sortOrder === 'value-desc' ? -1 : 1
    categories = [...rawCategories].sort((a, b) => {
      const diff = ((totals.get(a) ?? 0) - (totals.get(b) ?? 0)) * dir
      return diff !== 0 ? diff : compareLabels(a, b)
    })
  }
  else {
    const dir = sortOrder === 'label-desc' ? -1 : 1
    categories = [...rawCategories].sort((a, b) => compareLabels(a, b) * dir)
  }

  // Build series data
  const series: ChartSeries[] = []

  // A line has no value where a series has no rows, so it breaks there instead of dropping to
  // zero. Bars stay zero-filled: an empty bar and a zero bar look the same, and stacked totals
  // need a number in every slot.
  const missingValue = GAPPED_CHART_TYPES.has(config.type) ? null : 0

  for (const seriesName of seriesNames) {
    const seriesData = categories.map((category) => {
      const values = grouped.get(category)?.get(seriesName)
      return values ? aggregateValues(values, yAggregation) : missingValue
    })

    series.push({
      name: seriesName === '_default'
        ? formatFieldLabel(yField)
        : seriesName,
      data: seriesData,
    })
  }

  const transform = config.options?.valueTransform
  if ((config.type === 'line' || config.type === 'area') && transform && transform !== 'none')
    return { categories, series: applySeriesValueTransform(series, transform) }

  return { categories, series }
}

/**
 * Applies a financial / relative-performance transform per series:
 * - `indexed100`: rebases each series to `100` at its first non-zero point
 * - `pctChange`: percentage return relative to each series's first non-zero point (in percentage points)
 * - `drawdown`: percentage decline from each series's running peak (always <= 0, in percentage points)
 */
export function applySeriesValueTransform(
  series: ChartSeries[],
  transform: ChartValueTransform,
): ChartSeries[] {
  if (transform === 'none')
    return series

  return series.map((s) => {
    const first = s.data.find((v): v is number => typeof v === 'number' && Number.isFinite(v) && v !== 0)
    let peak = Number.NEGATIVE_INFINITY
    const transformed = s.data.map((v) => {
      if (typeof v !== 'number' || !Number.isFinite(v))
        return v
      if (transform === 'indexed100')
        return first !== undefined ? Number(((v / first) * 100).toFixed(2)) : null
      if (transform === 'pctChange')
        return first !== undefined ? Number((((v - first) / Math.abs(first)) * 100).toFixed(2)) : null
      if (v > peak)
        peak = v
      if (!Number.isFinite(peak) || peak <= 0)
        return 0
      return Number((((v - peak) / peak) * 100).toFixed(2))
    })
    return { ...s, data: transformed }
  })
}

/** One aggregated value per category, in first-seen order. */
export interface CategoryEntry {
  category: string
  value: number
}

/**
 * Aggregate a measure per category value, skipping blank measures and, except
 * for counts, non-numeric ones. Categories keep first-seen order (the grid's order).
 */
export function aggregateByCategory(
  data: Record<string, unknown>[],
  categoryField: string,
  measureField: string,
  aggregation: ChartAggregation = 'sum',
): CategoryEntry[] {
  const readMeasure = createMeasureReader(aggregation)
  const grouped = new Map<string, number[]>()
  for (const row of data) {
    const raw = row[measureField]
    if (raw === null || raw === undefined || raw === '')
      continue
    const value = readMeasure(raw)
    if (Number.isNaN(value))
      continue
    const category = String(row[categoryField] ?? '(blank)')
    const bucket = grouped.get(category)
    if (bucket)
      bucket.push(value)
    else
      grouped.set(category, [value])
  }
  return Array.from(grouped, ([category, values]) => ({ category, value: aggregateValues(values, aggregation) }))
}

/** Order entries by the chart's effective sort order. */
export function sortCategoryEntries<T extends CategoryEntry>(config: ChartConfig, entries: T[]): T[] {
  const sortOrder = resolveChartSortOrder(config, entries.map(e => e.category))
  switch (sortOrder) {
    case 'value-desc':
      return [...entries].sort((a, b) => b.value - a.value || compareLabels(a.category, b.category))
    case 'value-asc':
      return [...entries].sort((a, b) => a.value - b.value || compareLabels(a.category, b.category))
    case 'label-asc':
      return [...entries].sort((a, b) => compareLabels(a.category, b.category))
    case 'label-desc':
      return [...entries].sort((a, b) => compareLabels(b.category, a.category))
    default:
      return entries
  }
}

/**
 * Process data for pie/donut charts
 */
export function processChartDataForPie(
  data: Record<string, unknown>[],
  config: ChartConfig,
): ChartData<number> {
  if (!config.xAxis || !config.yAxis || data.length === 0) {
    return { categories: [], series: [] }
  }
  const entries = sortCategoryEntries(config, aggregateByCategory(data, config.xAxis.field, config.yAxis.field, config.yAxis.aggregation))
  return {
    categories: entries.map(e => e.category),
    series: [{
      name: formatFieldLabel(config.yAxis.field),
      data: entries.map(e => e.value),
    }],
  }
}

/** Point data for scatter/bubble charts */
export interface ScatterPoint {
  x: number
  y: number
  z?: number
  label?: string
}

/** Grouped scatter data with multiple series */
export interface ScatterSeriesData {
  series: Array<{
    name: string
    data: ScatterPoint[]
  }>
}

/**
 * Process data for scatter/bubble charts
 * Returns grouped series when seriesField is provided for color-coding
 */
export function processChartDataForScatter(
  data: Record<string, unknown>[],
  config: ChartConfig,
): ScatterSeriesData {
  if (!config.xAxis || !config.yAxis || data.length === 0) {
    return { series: [] }
  }

  const xField = config.xAxis.field
  const yField = config.yAxis.field
  const sizeField = config.sizeField?.field
  const seriesField = config.seriesField?.field

  // Group by series field if provided
  const grouped = new Map<string, ScatterPoint[]>()

  for (const row of data) {
    const x = parseNumericCell(row[xField])
    const y = parseNumericCell(row[yField])

    if (Number.isNaN(x) || Number.isNaN(y))
      continue

    const point: ScatterPoint = { x, y }

    if (sizeField) {
      const z = parseNumericCell(row[sizeField])
      if (!Number.isNaN(z)) {
        point.z = z
      }
    }

    // Group by series field or use default
    const seriesName = seriesField
      ? String(row[seriesField] ?? '(blank)')
      : '_default'

    if (!grouped.has(seriesName)) {
      grouped.set(seriesName, [])
    }
    grouped.get(seriesName)!.push(point)
  }

  // Convert to series array
  const series = Array.from(grouped.entries()).map(([name, points]) => ({
    name: name === '_default' ? (config.yAxis?.label || 'Data') : name,
    data: points,
  }))

  return { series }
}

/** Heatmap series data format */
export interface HeatmapSeriesData {
  series: Array<{
    name: string
    data: Array<{ x: string, y: number }>
  }>
}

/**
 * Process data for heatmap charts
 * Heatmaps need: series[] where each series is a Y category
 * containing data[] of {x: X category, y: value}
 */
export function processChartDataForHeatmap(
  data: Record<string, unknown>[],
  config: ChartConfig,
): HeatmapSeriesData {
  if (!config.xAxis || !config.yAxis || !config.colorField || data.length === 0) {
    return { series: [] }
  }

  const xField = config.xAxis.field
  const yField = config.yAxis.field
  const colorField = config.colorField.field
  const colorAggregation = config.colorField.aggregation || 'sum'
  const readColor = createMeasureReader(colorAggregation)

  // Group data by Y category, then by X category
  // Structure: Map<yValue, Map<xValue, number[]>>
  const grouped = new Map<string, Map<string, number[]>>()
  const allXCategories = new Set<string>()

  for (const row of data) {
    const rawColor = row[colorField]
    if (rawColor === null || rawColor === undefined || rawColor === '')
      continue
    const xValue = String(row[xField] ?? '(blank)')
    const yValue = String(row[yField] ?? '(blank)')
    const colorValue = readColor(rawColor)

    if (Number.isNaN(colorValue))
      continue

    allXCategories.add(xValue)

    if (!grouped.has(yValue)) {
      grouped.set(yValue, new Map())
    }
    const yGroup = grouped.get(yValue)!

    if (!yGroup.has(xValue)) {
      yGroup.set(xValue, [])
    }
    yGroup.get(xValue)!.push(colorValue)
  }

  // Sort X categories
  const sortedXCategories = Array.from(allXCategories).sort((a, b) => {
    const numA = Number.parseFloat(a)
    const numB = Number.parseFloat(b)
    if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
      return numA - numB
    }
    return a.localeCompare(b)
  })

  // Sort Y categories (series names)
  const sortedYCategories = Array.from(grouped.keys()).sort((a, b) => {
    const numA = Number.parseFloat(a)
    const numB = Number.parseFloat(b)
    if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
      return numA - numB
    }
    return a.localeCompare(b)
  })

  // Build series - each Y category becomes a series
  const series = sortedYCategories.map((yCategory) => {
    const yGroup = grouped.get(yCategory)!
    const seriesData = sortedXCategories.map((xCategory) => {
      const values = yGroup.get(xCategory) || []
      const aggregatedValue = values.length > 0 ? aggregateValues(values, colorAggregation) : 0
      return { x: xCategory, y: aggregatedValue }
    })

    return {
      name: yCategory,
      data: seriesData,
    }
  })

  return { series }
}

export interface CategoryAxisLayout {
  tickAmount?: number
  rotate: number
  rotateAlways: boolean
  hideOverlappingLabels: boolean
  trim: boolean
  minHeight?: number
  maxHeight: number
  /** Extra left grid padding (px) so the leftmost slanted label is never clipped. */
  leftPadding: number
  /** Maximum characters to display on a rotated axis label before graceful ellipsis. */
  maxLabelChars?: number
}

const ROTATED_MAX_LABEL_CHARS = 28

/**
 * Gracefully caps a category X-axis label without chopping bucket ranges mid-token.
 * Full category text remains intact in tooltips and `<title>` attributes.
 */
export function formatCategoryAxisLabel(label: unknown, maxChars = ROTATED_MAX_LABEL_CHARS): string {
  const text = String(label ?? '').trim()
  if (!maxChars || text.length <= maxChars)
    return text
  const slice = text.slice(0, maxChars - 1)
  // Prefer breaking at a clean space/delimiter when it preserves at least 65% of the budget.
  const lastSpace = slice.lastIndexOf(' ')
  if (lastSpace >= Math.floor(maxChars * 0.65))
    return `${slice.slice(0, lastSpace).trimEnd()}…`
  return `${slice.trimEnd()}…`
}

/**
 * Computes anti-crowding X-axis label settings for category charts so dense time series
 * or long bucket/category names never overlap or get prematurely chopped by the chart's
 * height-based rotated trim bug.
 */
export function computeCategoryAxisLayout(categories: readonly string[]): CategoryAxisLayout {
  const count = categories.length
  const maxLen = categories.reduce((acc, label) => Math.max(acc, String(label ?? '').trim().length), 0)
  const shouldRotate = (count >= 5 && maxLen > 14) || (count >= 8 && maxLen > 9) || count > 10
  const tickAmount = count > 12 ? Math.min(count, maxLen > 10 ? 8 : 10) : undefined

  if (!shouldRotate) {
    return {
      ...(tickAmount !== undefined ? { tickAmount } : {}),
      rotate: 0,
      rotateAlways: false,
      hideOverlappingLabels: true,
      trim: true,
      maxHeight: 60,
      leftPadding: 6,
    }
  }

  // A chart library may trim rotated labels using vertical `xAxisLabelsHeight - 10`
  // as a horizontal pixel limit, chopping 20-char buckets down to ~8 chars, and divide
  // rotated label bbox height by 1.5. Turn trimming off for rotated labels, reserve
  // real geometric height via `minHeight`/`maxHeight`, and pad left for the first label.
  const angleRad = (35 * Math.PI) / 180
  const effectiveMaxChars = Math.min(maxLen, ROTATED_MAX_LABEL_CHARS)
  const firstChars = Math.min(String(categories[0] ?? '').trim().length, ROTATED_MAX_LABEL_CHARS)
  const approxCharPx = 6.6
  const neededHeight = Math.ceil(effectiveMaxChars * approxCharPx * Math.sin(angleRad) + 28)
  const minHeight = Math.min(136, Math.max(68, neededHeight))
  const leftProjection = firstChars * approxCharPx * Math.cos(angleRad)
  const leftPadding = Math.max(6, Math.min(72, Math.ceil(leftProjection - 42)))

  return {
    ...(tickAmount !== undefined ? { tickAmount } : {}),
    rotate: -35,
    rotateAlways: false,
    hideOverlappingLabels: true,
    trim: false,
    minHeight,
    maxHeight: 152,
    leftPadding,
    maxLabelChars: ROTATED_MAX_LABEL_CHARS,
  }
}

/**
 * Create a default chart config
 */
export function createDefaultChartConfig(): ChartConfig {
  return {
    type: 'bar',
    options: {
      chartTheme: 'code',
      showDataLabels: false,
      showLegend: true,
      legendPosition: 'top',
      animated: true,
      showGrid: true,
      enableZoom: false,
      stacked: false,
    },
  }
}

/**
 * Storage key for chart config
 */
export function generateChartStorageKey(prefix = 'tinypivot'): string {
  return `${prefix}_chart_config`
}

/**
 * Save chart config to localStorage
 */
export function saveChartConfig(config: ChartConfig, key?: string): void {
  try {
    localStorage.setItem(key || generateChartStorageKey(), JSON.stringify(config))
  }
  catch {
    // localStorage might be unavailable
  }
}

/**
 * Load chart config from localStorage
 */
export function loadChartConfig(key?: string): ChartConfig | null {
  try {
    const stored = localStorage.getItem(key || generateChartStorageKey())
    if (stored) {
      return JSON.parse(stored)
    }
  }
  catch {
    // localStorage might be unavailable or invalid JSON
  }
  return null
}
