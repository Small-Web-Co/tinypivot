/**
 * Theme tokens for the D3-rendered charts. Built from the same `ChartLook`
 * (surface from the grid theme, style from the chart preset) and palette that
 * drive the ApexCharts types, so both renderers read as one system.
 */
import type { ChartLook, ChartPatternStyle } from '../theme/index.js'
import type { ChartThemePreset } from '../types/index.js'
import { isModernTheme } from '../theme/extended-themes.js'
import { getChartThemeColors } from './index.js'

export const CHART_FONT_MONO = 'ui-monospace, SFMono-Regular, "JetBrains Mono", Menlo, Monaco, Consolas, monospace'
export const CHART_FONT_SANS = 'var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif)'
export const CHART_FONT_SERIF = '"Iowan Old Style", "Charter", "Source Serif Pro", Georgia, "Times New Roman", serif'

/** Print looks set headlines in a serif, like a newspaper graphic; screens keep their own face. */
const SERIF_DISPLAY_PRESETS: ReadonlySet<ChartThemePreset> = new Set(['paper', 'onebit'])

/** Presets whose labels are set in the monospace face, like their grids. */
const MONO_LABEL_PRESETS: ReadonlySet<ChartThemePreset> = new Set(['greenbar', 'onebit', 'crt-amber', 'crt-green'])

export interface D3ChartTheme {
  isDark: boolean
  /** Font for numbers and axis ticks */
  fontMono: string
  /** Font for category labels */
  fontLabel: string
  /** Font for the headline above the chart */
  fontDisplay: string
  ink: string
  muted: string
  title: string
  grid: string
  gridDash: number
  surface: string
  palette: string[]
  accent: string
  /** Muted fills for marks outside the highlight, strongest first */
  quiet: [string, string, string]
  /** Five steps, light to strong, for sequential colour scales */
  sequential: string[]
  /** Fill for shapes with no data */
  noData: string
  /** Bullet bands, poor → good (strongest first, as in Few's design) */
  bands: [string, string, string]
  fillMode: ChartLook['fillMode']
  /** Pattern per series index from 1 (series 0 stays solid); empty unless `fillMode` is `'pattern'` */
  patternStyles: ChartPatternStyle[]
  markStroke: string
  markStrokeWidth: number
  radius: number
  curve: 'monotone' | 'step'
  lineWidth: number
  lineDashes: number[]
  areaOpacity: number
  glow: { blur: number, opacity: number } | null
}

function parseHex(color: string): [number, number, number] | null {
  const hex = color.trim().replace(/^#/, '')
  if (!/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(hex))
    return null
  const full = hex.length === 3 ? hex.split('').map(c => c + c).join('') : hex
  return [0, 2, 4].map(i => Number.parseInt(full.slice(i, i + 2), 16)) as [number, number, number]
}

/** Mix two hex colours: `t = 0` gives `from`, `t = 1` gives `to`. Non-hex input returns `to`. */
export function mixColor(from: string, to: string, t: number): string {
  const a = parseHex(from)
  const b = parseHex(to)
  if (!a || !b)
    return to
  const clamped = Math.min(1, Math.max(0, t))
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * clamped).toString(16).padStart(2, '0')).join('')}`
}

const SEQUENTIAL_STEPS = [0.14, 0.34, 0.55, 0.77, 1]

/**
 * Resolve D3 tokens for a chart. `colors` overrides the preset palette
 * (`ChartOptions.colors`), as it does for ApexCharts.
 */
export function getD3ChartTheme(look: ChartLook, preset: ChartThemePreset, colors?: string[]): D3ChartTheme {
  const palette = colors && colors.length > 0 ? colors : getChartThemeColors(preset, 16)
  const accent = palette[0]
  const surface = look.surfaceColor
  const ink = look.foreColor
  return {
    isDark: look.isDark,
    fontMono: isModernTheme(preset) ? CHART_FONT_SANS : CHART_FONT_MONO,
    fontLabel: MONO_LABEL_PRESETS.has(preset) ? CHART_FONT_MONO : CHART_FONT_SANS,
    fontDisplay: SERIF_DISPLAY_PRESETS.has(preset) ? CHART_FONT_SERIF : MONO_LABEL_PRESETS.has(preset) ? CHART_FONT_MONO : CHART_FONT_SANS,
    ink,
    muted: look.mutedColor,
    title: look.titleColor,
    grid: look.hairlineColor,
    gridDash: look.gridDash,
    surface,
    palette,
    accent,
    // Muted series sit between the surface and the ink, so they read as context on any theme.
    quiet: [mixColor(surface, ink, 0.42), mixColor(surface, ink, 0.3), mixColor(surface, ink, 0.2)],
    sequential: SEQUENTIAL_STEPS.map(t => mixColor(surface, accent, t)),
    noData: mixColor(surface, ink, 0.08),
    bands: [mixColor(surface, ink, 0.22), mixColor(surface, ink, 0.13), mixColor(surface, ink, 0.06)],
    fillMode: look.fillMode,
    patternStyles: look.patternStyles,
    markStroke: look.markStrokeWidth > 0 ? ink : surface,
    markStrokeWidth: look.markStrokeWidth,
    radius: look.barRadius,
    curve: look.curve === 'stepline' ? 'step' : 'monotone',
    lineWidth: look.lineWidth,
    lineDashes: look.lineDashes,
    // A 1-bit look has no translucency: areas are solid ink or pattern.
    areaOpacity: look.fillMode === 'pattern' ? 1 : Math.min(0.6, look.areaOpacityFrom + 0.1),
    // Legacy dark looks glow on lines only; D3 marks are fills, so only the CRT bloom carries over.
    glow: look.glow && !look.glow.lineOnly ? { blur: look.glow.blur, opacity: look.glow.opacity } : null,
  }
}

const PERCENT_FIELD_RE = /%|(?:^|[\s_-])(?:pct|percent|percentage|share|rate|ratio|margin|growth|yoy|mom|qoq|ctr|cvr|roi|retention|churn|conversion|attainment|penetration)(?:$|[\s_-])/i
const CURRENCY_FIELD_RE = /\$|(?:^|[\s_-])(?:rev|revenue|sales|net[\s_-]?sales|gross[\s_-]?sales|gtn|mrr|arr|gmv|spend|cost|costs|price|amount|amt|usd|dollar|dollars|rebate|rebates|discount|discounts|profit|ebitda|income|expense|expenses|budget|payout|charge|charges|fee|fees|billing|invoice|invoices|ltv|cac|arpu|acv|tcv|bookings|payroll|salary|wage|wages|wac|asp|net[\s_-]?rev|gross[\s_-]?rev|net[\s_-]?amt|gross[\s_-]?amt|gross[\s_-]?to[\s_-]?net)(?:$|[\s_-])/i
const COUNT_EXCLUSION_RE = /(?:^|[\s_-])(?:count|cnt|num|number|qty|quantity|units|packs|claims|patients|rx|scripts|orders|users|customers|rows|items|volume|trx|nrx)(?:$|[\s_-])/i

/**
 * Infers `'currency'`, `'percent'`, or `'number'` from a chart's Y-axis column name (or title)
 * when `options.valueFormat` is not explicitly set.
 * Count aggregations (`count` / `countDistinct`) always format as plain numbers.
 */
export function inferChartValueFormat(
  fieldName?: string,
  title?: string,
  aggregation?: string,
): 'number' | 'percent' | 'currency' {
  if (aggregation === 'count' || aggregation === 'countDistinct')
    return 'number'
  const field = fieldName?.trim() ?? ''
  const cleanField = field.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  if (cleanField) {
    if (PERCENT_FIELD_RE.test(cleanField) && !CURRENCY_FIELD_RE.test(cleanField))
      return 'percent'
    if (CURRENCY_FIELD_RE.test(cleanField))
      return 'currency'
    if (COUNT_EXCLUSION_RE.test(cleanField))
      return 'number'
  }
  const cleanTitle = title?.trim() ?? ''
  if (cleanTitle) {
    if (/%|\bpercent|\bshare\b|\brate\b/i.test(cleanTitle) && !/\$|\busd\b|\brevenue\b|\bsales\b/i.test(cleanTitle))
      return 'percent'
    if (/\$|\busd\b|\bdollars?\b|\brevenue\b|\bnet sales\b|\bgross sales\b|\bspend\b|\bprofit\b|\bmrr\b|\barr\b/i.test(cleanTitle))
      return 'currency'
  }
  return 'number'
}

/**
 * Detects whether a percent-formatted series stores decimal proportions (`0..1` / `-1..1`, e.g.
 * `0.68` -> `68%`, `1.0` -> `100%`) or percentage points (`0..100`, e.g. `68` -> `68%`, `100` -> `100%`).
 * Returns `100` when values should be multiplied by 100 for display, or `1` when already scaled.
 */
export function detectPercentScale(values: Iterable<unknown>): 1 | 100 {
  let maxAbs = 0
  let hasNonZero = false
  for (const raw of values) {
    if (raw === null || raw === undefined || raw === '')
      continue
    if (typeof raw === 'string' && raw.trim().endsWith('%'))
      return 1
    const num = typeof raw === 'number' ? raw : Number(String(raw).replace(/[,$%\s]/g, ''))
    if (!Number.isFinite(num))
      continue
    const abs = Math.abs(num)
    if (abs > 0)
      hasNonZero = true
    if (abs > maxAbs)
      maxAbs = abs
  }
  return hasNonZero && maxAbs <= 1 + 1e-6 ? 100 : 1
}

/**
 * Resolves the percent display multiplier (`1` or `100`) for a chart given its raw rows,
 * Y-axis field, and optional plotted numeric values.
 */
export function resolveChartPercentScale(
  data: readonly Record<string, unknown>[],
  fieldName?: string,
  plottedValues?: Iterable<unknown>,
): 1 | 100 {
  if (fieldName) {
    for (const row of data) {
      const raw = row[fieldName]
      if (typeof raw === 'string' && raw.trim().endsWith('%'))
        return 1
    }
  }
  if (plottedValues) {
    const collected: unknown[] = []
    for (const v of plottedValues) {
      if (v !== null && v !== undefined && v !== '')
        collected.push(v)
    }
    if (collected.length > 0)
      return detectPercentScale(collected)
  }
  if (!fieldName)
    return 1
  return detectPercentScale(data.map(row => row[fieldName]))
}

function formatPercentNumber(val: number, decimals?: number, percentScale: 1 | 100 = 1): string {
  const scaled = val * percentScale
  const clean = Math.abs(scaled - Math.round(scaled)) < 1e-6 ? Math.round(scaled) : scaled
  if (decimals !== undefined)
    return `${clean.toFixed(decimals)}%`
  if (Number.isInteger(clean))
    return `${clean}%`
  if (Math.abs(clean) < 1)
    return `${Number(clean.toFixed(2))}%`
  return `${Number(clean.toFixed(1))}%`
}

/** Format a chart value the same way in every renderer. */
export function formatChartValue(
  val: unknown,
  format?: 'number' | 'percent' | 'currency',
  decimals?: number,
  percentScale: 1 | 100 = 1,
): string {
  if (val === null || val === undefined)
    return ''
  if (typeof val !== 'number')
    return String(val)
  if (Number.isNaN(val))
    return ''
  if (decimals === undefined && format !== 'percent' && Math.abs(val) >= 1_000_000)
    return formatCompactChartValue(val, format, percentScale)
  if (format === 'percent')
    return formatPercentNumber(val, decimals, percentScale)
  const clean = Math.abs(val - Math.round(val)) < 1e-6 ? Math.round(val) : val
  if (format === 'currency') {
    const sign = clean < 0 ? '-' : ''
    const abs = Math.abs(clean)
    if (decimals !== undefined) {
      return `${sign}$${abs.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`
    }
    if (Number.isInteger(abs))
      return `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
    if (abs < 100)
      return `${sign}$${abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    return `${sign}$${abs.toLocaleString(undefined, { maximumFractionDigits: 2 })}`
  }
  if (decimals !== undefined) {
    if (Math.abs(clean) >= 1000)
      return clean.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    return clean.toFixed(decimals)
  }
  if (Number.isInteger(clean)) {
    return Math.abs(clean) >= 1000 ? clean.toLocaleString(undefined, { maximumFractionDigits: 0 }) : String(clean)
  }
  const abs = Math.abs(clean)
  const maxFrac = abs < 1 ? 3 : abs < 100 ? 2 : 1
  if (abs >= 1000)
    return clean.toLocaleString(undefined, { maximumFractionDigits: maxFrac })
  return String(Number(clean.toFixed(maxFrac)))
}

/**
 * Compact value for tight labels: $4.24B, $1.3M, 34K, 950. Honours the chart's value
 * format so a deck reads "$4.24B" or "12.5%" everywhere, not just in tooltips.
 */
export function formatCompactChartValue(
  val: number,
  format?: 'number' | 'percent' | 'currency',
  percentScale: 1 | 100 = 1,
): string {
  if (format === 'percent')
    return formatPercentNumber(val, undefined, percentScale)
  const abs = Math.abs(val)
  const cleanAbs = Math.abs(abs - Math.round(abs)) < 1e-6 ? Math.round(abs) : abs
  let text: string
  if (cleanAbs >= 1e12)
    text = `${Number((cleanAbs / 1e12).toFixed(2))}T`
  else if (cleanAbs >= 1e9)
    text = `${Number((cleanAbs / 1e9).toFixed(cleanAbs >= 100e9 ? 1 : 2))}B`
  else if (cleanAbs >= 1e6)
    text = `${(cleanAbs / 1e6).toFixed(1)}M`
  else if (cleanAbs >= 1e3)
    text = `${(cleanAbs / 1e3).toFixed(cleanAbs >= 1e4 ? 0 : 1)}K`
  else if (Number.isInteger(cleanAbs))
    text = String(cleanAbs)
  else if (cleanAbs < 0.1)
    text = String(Number(cleanAbs.toFixed(3)))
  else if (cleanAbs < 10)
    text = format === 'currency' ? cleanAbs.toFixed(2) : String(Number(cleanAbs.toFixed(2)))
  else
    text = String(Number(cleanAbs.toFixed(1)))
  const sign = val < 0 ? '-' : ''
  return format === 'currency' ? `${sign}$${text}` : `${sign}${text}`
}
