/**
 * Theme tokens for the D3-rendered charts. Built from the same `ChartLook`
 * (surface from the grid theme, style from the chart preset) and palette that
 * drive the ApexCharts types, so both renderers read as one system.
 */
import type { ChartLook, ChartPatternStyle } from '../theme'
import type { ChartThemePreset } from '../types'
import { getChartThemeColors } from './index'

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
    fontMono: CHART_FONT_MONO,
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
 */
export function inferChartValueFormat(fieldName?: string, title?: string): 'number' | 'percent' | 'currency' {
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

/** Format a chart value the same way in every renderer. */
export function formatChartValue(val: unknown, format?: 'number' | 'percent' | 'currency', decimals?: number): string {
  if (val === null || val === undefined)
    return ''
  if (typeof val !== 'number')
    return String(val)
  if (Number.isNaN(val))
    return ''
  if (decimals === undefined && format !== 'percent' && Math.abs(val) >= 1_000_000)
    return formatCompactChartValue(val, format)
  const dec = decimals ?? 0
  if (format === 'percent')
    return `${val.toFixed(dec)}%`
  if (format === 'currency') {
    const sign = val < 0 ? '-' : ''
    return `${sign}$${Math.abs(val).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec })}`
  }
  if (Math.abs(val) >= 1000)
    return val.toLocaleString(undefined, { maximumFractionDigits: dec })
  return val.toFixed(dec)
}

/**
 * Compact value for tight labels: $4.24B, $1.3M, 34K, 950. Honours the chart's value
 * format so a deck reads "$4.24B" or "12.5%" everywhere, not just in tooltips.
 */
export function formatCompactChartValue(val: number, format?: 'number' | 'percent' | 'currency'): string {
  if (format === 'percent')
    return `${Number.isInteger(val) ? val : val.toFixed(1)}%`
  const abs = Math.abs(val)
  let text: string
  if (abs >= 1e12)
    text = `${Number((abs / 1e12).toFixed(2))}T`
  else if (abs >= 1e9)
    text = `${Number((abs / 1e9).toFixed(abs >= 100e9 ? 1 : 2))}B`
  else if (abs >= 1e6)
    text = `${(abs / 1e6).toFixed(1)}M`
  else if (abs >= 1e3)
    text = `${(abs / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}K`
  else
    text = Number.isInteger(abs) ? String(abs) : abs.toFixed(1)
  const sign = val < 0 ? '-' : ''
  return format === 'currency' ? `${sign}$${text}` : `${sign}${text}`
}
