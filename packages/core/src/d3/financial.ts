/**
 * Financial & stock-analysis D3 charts:
 * - `candlestick`: OHLC price action on trading-day bands (no weekend/holiday distortion),
 *   synced bottom volume bars, moving-average overlays, latest-close pill, period high/low
 *   annotations, and hover crosshair + OHLCV readout.
 */
import type { ChartConfig } from '../types/index.js'
import type { DrawContext, Group } from './context.js'
import { scaleBand, scaleLinear } from 'd3-scale'
import { curveMonotoneX, line as d3Line } from 'd3-shape'
import { formatChartValue, formatCompactChartValue } from '../chart/d3-theme.js'
import { parseNumericCell } from '../chart/index.js'
import {
  applyGlow,
  bindTooltip,
  haloText,
  styleText,
  TRANSITION_MS,
} from './context.js'

export interface OhlcBar {
  label: string
  open: number
  high: number
  low: number
  close: number
  volume: number | null
  up: boolean
  change: number
  changePct: number | null
}

export interface SmaSeries {
  window: number
  values: Array<number | null>
}

export interface OhlcDataset {
  bars: OhlcBar[]
  minLow: number
  maxHigh: number
  maxVolume: number
  hasVolume: boolean
  movingAverages: SmaSeries[]
  currencyLike: boolean
}

const OPEN_NAMES = ['open', 'open_price', 'openprice', 'o']
const HIGH_NAMES = ['high', 'high_price', 'highprice', 'h']
const LOW_NAMES = ['low', 'low_price', 'lowprice', 'l']
const CLOSE_NAMES = ['close', 'adj_close', 'adjusted_close', 'close_price', 'closeprice', 'price', 'c']
const VOLUME_NAMES = ['volume', 'vol', 'shares', 'turnover', 'trade_volume']
const DATE_NAMES = ['date', 'timestamp', 'datetime', 'trading_date', 'day', 'time', 'period']
const ISO_DATE_RE = /^\d{4}-(\d{2})-(\d{2})(?:[T\s].*)?$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function findColumn(keys: string[], explicit: string | undefined, candidates: readonly string[]): string | undefined {
  if (explicit) {
    const exact = keys.find(k => k === explicit) ?? keys.find(k => k.toLowerCase() === explicit.toLowerCase())
    if (exact)
      return exact
  }
  const lowerMap = new Map(keys.map(k => [k.toLowerCase().trim(), k]))
  for (const name of candidates) {
    const hit = lowerMap.get(name)
    if (hit)
      return hit
  }
  return undefined
}

/** Simple moving average over numeric close series (`null` until `window` bars are available). */
export function computeSma(values: readonly number[], window: number): Array<number | null> {
  const w = Math.max(2, Math.floor(window))
  const out: Array<number | null> = []
  let running = 0
  for (let i = 0; i < values.length; i++) {
    running += values[i]
    if (i >= w)
      running -= values[i - w]
    out.push(i >= w - 1 ? running / w : null)
  }
  return out
}

function defaultMovingAverages(barCount: number, configured?: number[]): number[] {
  if (configured !== undefined) {
    return configured
      .map(n => Math.floor(n))
      .filter(n => Number.isFinite(n) && n >= 2 && n < barCount)
  }
  if (barCount >= 60)
    return [20, 50]
  if (barCount >= 22)
    return [10, 20]
  if (barCount >= 10)
    return [5]
  return []
}

function formatTradingDate(raw: string): string {
  const match = ISO_DATE_RE.exec(raw.trim())
  if (!match)
    return raw.length > 12 ? `${raw.slice(0, 11)}…` : raw
  const monthIdx = Number(match[1]) - 1
  const day = Number(match[2])
  const month = MONTHS[monthIdx] ?? match[1]
  return `${month} ${day}`
}

function formatPrice(value: number, currencyLike: boolean): string {
  const format = currencyLike ? 'currency' : 'number'
  const abs = Math.abs(value)
  const decimals = abs >= 1000 ? 0 : abs >= 10 ? 2 : abs >= 1 ? 2 : 4
  return formatChartValue(value, format, decimals)
}

function formatVolume(value: number): string {
  return formatCompactChartValue(value, 'number')
}

/** Extract OHLC (+ optional Volume & SMAs) from tabular rows. */
export function extractOhlcData(data: Record<string, unknown>[], config: ChartConfig): OhlcDataset {
  if (data.length === 0)
    return { bars: [], minLow: 0, maxHigh: 0, maxVolume: 0, hasVolume: false, movingAverages: [], currencyLike: true }

  const keys = Object.keys(data[0] ?? {})
  const dateField = findColumn(keys, config.xAxis?.field, DATE_NAMES) ?? keys[0]
  const openField = findColumn(keys, config.openField, OPEN_NAMES)
  const highField = findColumn(keys, config.highField, HIGH_NAMES)
  const lowField = findColumn(keys, config.lowField, LOW_NAMES)
  const closeField = findColumn(keys, config.closeField ?? config.yAxis?.field, CLOSE_NAMES)
  const volumeField = findColumn(keys, config.volumeField ?? config.sizeField?.field, VOLUME_NAMES)

  if (!dateField || !openField || !highField || !lowField || !closeField)
    return { bars: [], minLow: 0, maxHigh: 0, maxVolume: 0, hasVolume: false, movingAverages: [], currencyLike: true }

  const bars: OhlcBar[] = []
  let minLow = Number.POSITIVE_INFINITY
  let maxHigh = Number.NEGATIVE_INFINITY
  let maxVolume = 0
  let hasVolume = false

  for (const row of data) {
    const label = String(row[dateField] ?? '').trim()
    const open = parseNumericCell(row[openField])
    const high = parseNumericCell(row[highField])
    const low = parseNumericCell(row[lowField])
    const close = parseNumericCell(row[closeField])
    if (!label || !Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close))
      continue

    const rawVol = volumeField ? parseNumericCell(row[volumeField]) : Number.NaN
    const volume = Number.isFinite(rawVol) && rawVol >= 0 ? rawVol : null
    if (volume !== null && volume > 0) {
      hasVolume = true
      if (volume > maxVolume)
        maxVolume = volume
    }

    const prevClose = bars.length > 0 ? bars[bars.length - 1].close : open
    const change = close - prevClose
    const changePct = prevClose !== 0 ? (change / Math.abs(prevClose)) * 100 : null

    const trueHigh = Math.max(high, open, close)
    const trueLow = Math.min(low, open, close)
    if (trueLow < minLow)
      minLow = trueLow
    if (trueHigh > maxHigh)
      maxHigh = trueHigh

    bars.push({
      label,
      open,
      high: trueHigh,
      low: trueLow,
      close,
      volume,
      up: close >= open,
      change,
      changePct,
    })
  }

  if (bars.length === 0)
    return { bars: [], minLow: 0, maxHigh: 0, maxVolume: 0, hasVolume: false, movingAverages: [], currencyLike: true }

  const closes = bars.map(b => b.close)
  const windows = defaultMovingAverages(bars.length, config.options?.movingAverages)
  const movingAverages = windows.map(window => ({ window, values: computeSma(closes, window) }))
  const currencyLike = (config.options?.valueFormat ?? 'currency') !== 'number'

  return { bars, minLow, maxHigh, maxVolume, hasVolume, movingAverages, currencyLike }
}

function candlestickPalette(ctx: DrawContext): { up: string, down: string, ma: string[] } {
  const isPattern = ctx.theme.fillMode === 'pattern'
  if (isPattern)
    return { up: ctx.theme.surface, down: ctx.theme.ink, ma: [ctx.theme.ink, ctx.theme.muted] }
  if (ctx.theme.isDark)
    return { up: '#22c55e', down: '#f43f5e', ma: ['#f59e0b', '#38bdf8', '#a855f7'] }
  return { up: '#0f8a5f', down: '#d63638', ma: ['#d97706', '#2563eb', '#7c3aed'] }
}

function drawMovingAverages(
  root: Group,
  ctx: DrawContext,
  ohlc: OhlcDataset,
  x: ReturnType<typeof scaleBand<string>>,
  yPrice: ReturnType<typeof scaleLinear<number, number>>,
  maColors: string[],
): void {
  const bw = x.bandwidth()
  ohlc.movingAverages.forEach((ma, idx) => {
    const stroke = maColors[idx % maColors.length] ?? ctx.theme.accent
    const pathGen = d3Line<number | null>()
      .defined(v => v !== null && Number.isFinite(v))
      .x((_, i) => (x(ohlc.bars[i].label) ?? 0) + bw / 2)
      .y(v => yPrice(v ?? 0))
      .curve(curveMonotoneX)

    const d = pathGen(ma.values)
    if (!d)
      return
    root.append('path')
      .attr('fill', 'none')
      .attr('stroke', stroke)
      .attr('stroke-width', 1.65)
      .attr('stroke-opacity', 0.92)
      .attr('stroke-dasharray', idx === 0 ? null : '4 2.5')
      .attr('pointer-events', 'none')
      .attr('d', d)
  })
}

function drawPeriodAnnotations(
  root: Group,
  ctx: DrawContext,
  ohlc: OhlcDataset,
  x: ReturnType<typeof scaleBand<string>>,
  yPrice: ReturnType<typeof scaleLinear<number, number>>,
  innerW: number,
  colors: { up: string, down: string },
): void {
  const bw = x.bandwidth()
  let hiIdx = 0
  let loIdx = 0
  for (let i = 1; i < ohlc.bars.length; i++) {
    if (ohlc.bars[i].high > ohlc.bars[hiIdx].high)
      hiIdx = i
    if (ohlc.bars[i].low < ohlc.bars[loIdx].low)
      loIdx = i
  }

  const hiBar = ohlc.bars[hiIdx]
  const loBar = ohlc.bars[loIdx]
  const hiX = (x(hiBar.label) ?? 0) + bw / 2
  const loX = (x(loBar.label) ?? 0) + bw / 2

  const clampAnchor = (px: number): 'start' | 'middle' | 'end' => {
    if (px < 56)
      return 'start'
    if (px > innerW - 56)
      return 'end'
    return 'middle'
  }

  haloText(root, ctx, hiX, Math.max(8, yPrice(hiBar.high) - 10), `H ${formatPrice(hiBar.high, ohlc.currencyLike)}`, {
    anchor: clampAnchor(hiX),
    size: 10,
    weight: 600,
    mono: true,
    color: ctx.theme.muted,
  })
  haloText(root, ctx, loX, yPrice(loBar.low) + 12, `L ${formatPrice(loBar.low, ohlc.currencyLike)}`, {
    anchor: clampAnchor(loX),
    size: 10,
    weight: 600,
    mono: true,
    color: ctx.theme.muted,
  })

  // Latest close horizontal reference line + right-hand price badge
  const latest = ohlc.bars[ohlc.bars.length - 1]
  const latestY = yPrice(latest.close)
  const badgeColor = latest.up ? colors.up : colors.down
  const badgeBg = ctx.theme.fillMode === 'pattern' ? ctx.theme.ink : badgeColor
  const badgeInk = ctx.theme.fillMode === 'pattern' ? ctx.theme.surface : '#ffffff'

  root.append('line')
    .attr('x1', 0)
    .attr('x2', innerW)
    .attr('y1', latestY)
    .attr('y2', latestY)
    .attr('stroke', badgeBg)
    .attr('stroke-width', 1)
    .attr('stroke-opacity', 0.65)
    .attr('stroke-dasharray', '3 3')
    .attr('pointer-events', 'none')

  const badge = root.append('g')
    .attr('transform', `translate(${innerW + 4}, ${latestY - 9})`)
    .attr('pointer-events', 'none')
  badge.append('rect')
    .attr('width', 58)
    .attr('height', 18)
    .attr('rx', 3)
    .attr('fill', badgeBg)
  styleText(badge.append('text'), ctx, { mono: true, size: 10, weight: 700, color: badgeInk })
    .attr('x', 29)
    .attr('y', 9.5)
    .attr('text-anchor', 'middle')
    .attr('dominant-baseline', 'central')
    .text(formatPrice(latest.close, ohlc.currencyLike))
}

export function drawCandlestick(ctx: DrawContext): void {
  const ohlc = extractOhlcData(ctx.data, ctx.config)
  if (ohlc.bars.length === 0) {
    ctx.notes.push('Candlestick requires open, high, low, and close columns (plus date).')
    return
  }

  const showVol = ohlc.hasVolume && ctx.config.options?.showVolume !== false
  const pad = { top: 20, right: 66, bottom: 32, left: 60 }
  const innerW = Math.max(100, ctx.width - pad.left - pad.right)
  const innerH = Math.max(120, ctx.height - pad.top - pad.bottom)
  const volGap = showVol ? 14 : 0
  const volH = showVol ? Math.max(36, Math.round(innerH * 0.22)) : 0
  const priceH = Math.max(80, innerH - volH - volGap)

  const colors = candlestickPalette(ctx)
  ctx.key.push(
    { label: 'Up', fill: ctx.theme.fillMode === 'pattern' ? ctx.theme.ink : colors.up },
    { label: 'Down', fill: colors.down },
    ...ohlc.movingAverages.map((ma, idx) => ({
      label: `SMA ${ma.window}`,
      fill: colors.ma[idx % colors.ma.length] ?? ctx.theme.accent,
    })),
  )

  const x = scaleBand<string>()
    .domain(ohlc.bars.map(b => b.label))
    .range([0, innerW])
    .paddingInner(0.32)
    .paddingOuter(0.18)

  const priceSpan = Math.max(1e-6, ohlc.maxHigh - ohlc.minLow)
  const yPrice = scaleLinear()
    .domain([ohlc.minLow - priceSpan * 0.08, ohlc.maxHigh + priceSpan * 0.1])
    .nice()
    .range([priceH, 0])

  const yVol = showVol
    ? scaleLinear().domain([0, ohlc.maxVolume * 1.15]).range([innerH, priceH + volGap])
    : null

  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)

  // Horizontal price gridlines & Y ticks
  for (const tick of yPrice.ticks(5)) {
    const ty = yPrice(tick)
    root.append('line')
      .attr('x1', 0)
      .attr('x2', innerW)
      .attr('y1', ty)
      .attr('y2', ty)
      .attr('stroke', ctx.theme.grid)
      .attr('stroke-opacity', 0.72)
      .attr('stroke-dasharray', '2 3')
    styleText(root.append('text'), ctx, { mono: true, size: 10 })
      .attr('x', -8)
      .attr('y', ty + 3)
      .attr('text-anchor', 'end')
      .text(formatPrice(tick, ohlc.currencyLike))
  }

  // Volume sub-panel divider & axis
  if (showVol && yVol) {
    const volTop = priceH + volGap
    root.append('line')
      .attr('x1', 0)
      .attr('x2', innerW)
      .attr('y1', volTop - 4)
      .attr('y2', volTop - 4)
      .attr('stroke', ctx.theme.grid)
      .attr('stroke-opacity', 0.85)
    styleText(root.append('text'), ctx, { mono: true, size: 9, weight: 600, color: ctx.theme.muted })
      .attr('x', -8)
      .attr('y', volTop + 6)
      .attr('text-anchor', 'end')
      .text(formatVolume(ohlc.maxVolume))
    styleText(root.append('text'), ctx, { mono: true, size: 9, weight: 600, color: ctx.theme.muted })
      .attr('x', 2)
      .attr('y', volTop + 6)
      .text('VOL')
  }

  // Volume bars (drawn behind crosshair)
  const bw = x.bandwidth()
  if (showVol && yVol) {
    const volLayer = root.append('g')
    for (const bar of ohlc.bars) {
      if (bar.volume === null)
        continue
      const bx = x(bar.label) ?? 0
      const top = yVol(bar.volume)
      const bh = Math.max(1, innerH - top)
      volLayer.append('rect')
        .attr('x', bx)
        .attr('y', top)
        .attr('width', Math.max(1.5, bw))
        .attr('height', bh)
        .attr('rx', bw >= 6 ? 1 : 0)
        .attr('fill', bar.up ? (ctx.theme.fillMode === 'pattern' ? ctx.theme.muted : colors.up) : colors.down)
        .attr('fill-opacity', 0.42)
    }
  }

  // Candles (wicks + bodies)
  const candleLayer = applyGlow(ctx, root.append('g'))
  const bodyWidth = Math.max(2, bw)
  const candleRadius = bodyWidth >= 6 ? 1.2 : 0.4

  const groups = candleLayer.selectAll('g.vpg-candle')
    .data(ohlc.bars)
    .join('g')
    .attr('class', 'vpg-candle')

  groups.append('line')
    .attr('x1', d => (x(d.label) ?? 0) + bw / 2)
    .attr('x2', d => (x(d.label) ?? 0) + bw / 2)
    .attr('y1', d => yPrice(d.high))
    .attr('y2', d => yPrice(d.low))
    .attr('stroke', d => (ctx.theme.fillMode === 'pattern' ? ctx.theme.ink : (d.up ? colors.up : colors.down)))
    .attr('stroke-width', Math.min(1.6, Math.max(1, bw * 0.14)))

  const bodies = groups.append('rect')
    .attr('x', d => (x(d.label) ?? 0) + (bw - bodyWidth) / 2)
    .attr('width', bodyWidth)
    .attr('rx', candleRadius)
    .attr('fill', d => (d.up ? colors.up : colors.down))
    .attr('stroke', d => (ctx.theme.fillMode === 'pattern' ? ctx.theme.ink : (d.up ? colors.up : colors.down)))
    .attr('stroke-width', ctx.theme.fillMode === 'pattern' ? 1.2 : 0.6)

  if (ctx.animate) {
    bodies
      .attr('y', d => yPrice((d.open + d.close) / 2))
      .attr('height', 1)
      .transition()
      .duration(TRANSITION_MS)
      .attr('y', d => Math.min(yPrice(d.open), yPrice(d.close)))
      .attr('height', d => Math.max(1.5, Math.abs(yPrice(d.close) - yPrice(d.open))))
  }
  else {
    bodies
      .attr('y', d => Math.min(yPrice(d.open), yPrice(d.close)))
      .attr('height', d => Math.max(1.5, Math.abs(yPrice(d.close) - yPrice(d.open))))
  }

  // Moving averages & period high/low + latest price pill
  if (ohlc.movingAverages.length > 0)
    drawMovingAverages(root, ctx, ohlc, x, yPrice, colors.ma)

  if (ctx.config.options?.annotations !== false)
    drawPeriodAnnotations(root, ctx, ohlc, x, yPrice, innerW, colors)

  // Anti-overlap X-axis trading-date ticks
  const stride = Math.max(1, Math.ceil((ohlc.bars.length * 68) / innerW))
  const lastIdx = ohlc.bars.length - 1
  for (let i = 0; i < ohlc.bars.length; i++) {
    const isLast = i === lastIdx
    if (i % stride !== 0 && !isLast)
      continue
    if (!isLast && lastIdx - i < stride * 0.55)
      continue
    const bar = ohlc.bars[i]
    const tx = (x(bar.label) ?? 0) + bw / 2
    styleText(root.append('text'), ctx, { mono: true, size: 10 })
      .attr('x', tx)
      .attr('y', innerH + 18)
      .attr('text-anchor', i === 0 ? 'start' : isLast ? 'end' : 'middle')
      .text(formatTradingDate(bar.label))
  }

  // Hover crosshair + OHLCV tooltip hit strips
  const crosshair = root.append('line')
    .attr('class', 'vpg-d3-crosshair')
    .attr('y1', 0)
    .attr('y2', innerH)
    .attr('stroke', ctx.theme.muted)
    .attr('stroke-width', 1)
    .attr('stroke-dasharray', '3 3')
    .attr('opacity', 0)
    .attr('pointer-events', 'none')

  const stepW = innerW / Math.max(1, ohlc.bars.length)
  const hits = root.append('g').selectAll('rect').data(ohlc.bars.map((bar, idx) => ({ bar, idx }))).join('rect').attr('x', d => (x(d.bar.label) ?? 0) + bw / 2 - stepW / 2).attr('y', 0).attr('width', stepW).attr('height', innerH).attr('fill', 'transparent').style('cursor', 'crosshair')

  bindTooltip(hits, ctx, ({ bar, idx }) => {
    const pctStr = bar.changePct !== null
      ? `${bar.changePct >= 0 ? '+' : ''}${bar.changePct.toFixed(2)}%`
      : '—'
    const lines = [
      `Open: ${formatPrice(bar.open, ohlc.currencyLike)} · High: ${formatPrice(bar.high, ohlc.currencyLike)}`,
      `Low: ${formatPrice(bar.low, ohlc.currencyLike)} · Close: ${formatPrice(bar.close, ohlc.currencyLike)} (${pctStr})`,
      ...(bar.volume !== null ? [`Volume: ${formatVolume(bar.volume)}`] : []),
      ...ohlc.movingAverages
        .map(ma => (ma.values[idx] !== null ? `SMA ${ma.window}: ${formatPrice(ma.values[idx]!, ohlc.currencyLike)}` : null))
        .filter((line): line is string => line !== null),
    ]
    return { title: bar.label, lines }
  })

  hits
    .on('mouseenter.crosshair', (_event, d) => {
      crosshair
        .attr('x1', (x(d.bar.label) ?? 0) + bw / 2)
        .attr('x2', (x(d.bar.label) ?? 0) + bw / 2)
        .attr('opacity', 0.7)
    })
    .on('mouseleave.crosshair', () => {
      crosshair.attr('opacity', 0)
    })
}
