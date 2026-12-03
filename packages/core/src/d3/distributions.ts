/**
 * Distribution, Composition & Temporal D3 Renderers:
 * - `streamgraph`: 100% normalized stacked area (default), stacked area (`zero`), or wiggle silhouette
 * - `boxplot`: Tukey quartile boxes + whiskers + mean diamond + outliers + subtle beeswarm points
 * - `bump`: Rank trajectories over time with `curveBumpX` and direct entity labels
 * - `calendar`: Daily calendar heatmap grid highlighting seasonality, peaks, and missing feed days
 */
import type { DrawContext } from './context.js'
import { scaleBand, scaleLinear, scalePoint, scaleQuantize } from 'd3-scale'
import { curveBumpX, curveMonotoneX, area as d3Area, line as d3Line, stack as d3Stack, stackOffsetExpand, stackOffsetNone, stackOffsetWiggle } from 'd3-shape'
import {
  processChartDataForBoxplot,
  processChartDataForBump,
  processChartDataForCalendar,
  processChartDataForStreamgraph,
} from '../chart/d3-data.js'
import { applyGlow, bindTooltip, compact, emphasisFill, formatValue, labelColorOn, sequentialFill, seriesFill, styleText, TRANSITION_MS, truncate } from './context.js'

// ---------------------------------------------------------------------------
// Streamgraph / 100% Stacked Area
// ---------------------------------------------------------------------------

export function drawStreamgraph(ctx: DrawContext): void {
  const sg = processChartDataForStreamgraph(ctx.data, ctx.config)
  if (sg.categories.length === 0 || sg.seriesNames.length === 0)
    return

  const pad = { top: 14, right: 20, bottom: 32, left: sg.mode === 'wiggle' ? 16 : 48 }
  const innerW = Math.max(100, ctx.width - pad.left - pad.right)
  const innerH = Math.max(90, ctx.height - pad.top - pad.bottom)

  const offset = sg.mode === 'normalize'
    ? stackOffsetExpand
    : sg.mode === 'wiggle'
      ? stackOffsetWiggle
      : stackOffsetNone

  const stacked = d3Stack<Record<string, number>>()
    .keys(sg.seriesNames)
    .offset(offset)(sg.matrix)

  const minY = sg.mode === 'normalize' ? 0 : Math.min(0, ...stacked.flatMap(s => s.map(p => p[0])))
  const maxY = sg.mode === 'normalize' ? 1 : Math.max(1e-9, ...stacked.flatMap(s => s.map(p => p[1])))

  const x = scalePoint<string>().domain(sg.categories).range([0, innerW]).padding(0.05)
  const y = scaleLinear().domain([minY, maxY]).range([innerH, 0])

  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)

  if (sg.mode !== 'wiggle') {
    const ticks = sg.mode === 'normalize' ? [0, 0.25, 0.5, 0.75, 1] : y.ticks(5)
    for (const t of ticks) {
      const ty = y(t)
      root.append('line')
        .attr('x1', 0)
        .attr('x2', innerW)
        .attr('y1', ty)
        .attr('y2', ty)
        .attr('stroke', t === 0 ? ctx.theme.ink : ctx.theme.grid)
        .attr('stroke-opacity', t === 0 ? 0.5 : 0.65)
        .attr('stroke-dasharray', t === 0 ? null : '2 3')
      styleText(root.append('text'), ctx, { mono: true, size: 10 })
        .attr('x', -8)
        .attr('y', ty + 3)
        .attr('text-anchor', 'end')
        .text(sg.mode === 'normalize' ? `${Math.round(t * 100)}%` : compact(ctx, t))
    }
  }

  const areaGen = d3Area<readonly [number, number]>()
    .x((_, i) => x(sg.categories[i]) ?? 0)
    .y0(d => y(d[0]))
    .y1(d => y(d[1]))
    .curve(curveMonotoneX)

  const layerGroup = applyGlow(ctx, root.append('g').attr('class', 'vpg-d3-stream'))
  const paths = layerGroup.selectAll('path')
    .data(stacked)
    .join('path')
    .attr('class', 'vpg-d3-mark')
    .attr('d', d => areaGen(d as unknown as Array<readonly [number, number]>))
    .attr('fill', (_, i) => seriesFill(ctx, i))
    .attr('fill-opacity', 0.85)
    .attr('stroke', ctx.theme.surface)
    .attr('stroke-width', 1)

  bindTooltip(
    paths,
    ctx,
    (d) => {
      const first = sg.matrix[0]?.[d.key] ?? 0
      const last = sg.matrix[sg.categories.length - 1]?.[d.key] ?? 0
      const firstPct = sg.totals[0] ? `${((first / sg.totals[0]) * 100).toFixed(1)}%` : '0%'
      const lastPct = sg.totals[sg.categories.length - 1] ? `${((last / sg.totals[sg.categories.length - 1]) * 100).toFixed(1)}%` : '0%'
      return {
        title: d.key,
        lines: [
          `${sg.categories[0]}: ${formatValue(ctx, first)} (${firstPct})`,
          `${sg.categories[sg.categories.length - 1]}: ${formatValue(ctx, last)} (${lastPct})`,
        ],
      }
    },
    d => d.key,
  )

  // Place inline band label at each series' widest point if tall enough.
  const labels = root.append('g').attr('class', 'vpg-d3-stream-labels')
  stacked.forEach((series, si) => {
    let bestIdx = 0
    let bestSpan = 0
    series.forEach((pt, idx) => {
      const pxSpan = Math.abs(y(pt[0]) - y(pt[1]))
      if (pxSpan > bestSpan) {
        bestSpan = pxSpan
        bestIdx = idx
      }
    })
    if (bestSpan >= 20) {
      const pt = series[bestIdx]
      const rawX = x(sg.categories[bestIdx]) ?? innerW / 2
      const cy = (y(pt[0]) + y(pt[1])) / 2
      const fill = seriesFill(ctx, si)
      const isLeft = bestIdx === 0
      const isRight = bestIdx === sg.categories.length - 1
      const lx = isLeft ? 10 : isRight ? innerW - 10 : Math.max(60, Math.min(innerW - 60, rawX))
      const anchor = isLeft ? 'start' : isRight ? 'end' : 'middle'
      styleText(labels.append('text'), ctx, { size: 10.5, weight: 600, color: labelColorOn(ctx, fill) })
        .attr('x', lx)
        .attr('y', cy + 3.5)
        .attr('text-anchor', anchor)
        .attr('pointer-events', 'none')
        .text(truncate(series.key, 130, 10.5))
    }
  })

  // X-axis labels (collision-free spacing, keeping first and last ticks legible)
  const minGapPx = 68
  const xLabelPositions = sg.categories.map((cat, idx) => ({ cat, idx, px: x(cat) ?? 0 }))
  const lastPx = xLabelPositions.at(-1)?.px ?? 0
  let prevShownPx = Number.NEGATIVE_INFINITY
  for (const { cat, idx, px } of xLabelPositions) {
    const isLast = idx === sg.categories.length - 1
    if (!isLast && px - prevShownPx < minGapPx)
      continue
    if (!isLast && lastPx - px < minGapPx * 0.85)
      continue
    if (isLast && px - prevShownPx < minGapPx * 0.55)
      continue
    prevShownPx = px
    styleText(root.append('text'), ctx, { mono: true, size: 10 })
      .attr('x', px)
      .attr('y', innerH + 18)
      .attr('text-anchor', isLast ? 'end' : idx === 0 ? 'start' : 'middle')
      .text(truncate(cat, 66, 10))
  }

  ctx.key = sg.seriesNames.slice(0, 16).map((label, i) => ({ label, fill: seriesFill(ctx, i) }))
}

// ---------------------------------------------------------------------------
// Box Plot + Beeswarm / Strip Points
// ---------------------------------------------------------------------------

export function drawBoxplot(ctx: DrawContext): void {
  const bp = processChartDataForBoxplot(ctx.data, ctx.config)
  if (bp.groups.length === 0)
    return

  const pad = { top: 18, right: 20, bottom: 38, left: 56 }
  const innerW = Math.max(100, ctx.width - pad.left - pad.right)
  const innerH = Math.max(90, ctx.height - pad.top - pad.bottom)

  const x = scaleBand<string>().domain(bp.groups.map(g => g.label)).range([0, innerW]).padding(0.32)
  const startAtZero = ctx.config.options?.startAtZero !== false
  const domainMin = startAtZero && bp.min >= 0 ? 0 : bp.min - Math.abs(bp.max - bp.min) * 0.06
  const domainMax = bp.max <= domainMin ? domainMin + 1 : bp.max + Math.abs(bp.max - domainMin) * 0.08
  const y = scaleLinear().domain([domainMin, domainMax]).nice().range([innerH, 0])

  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)

  for (const tick of y.ticks(5)) {
    const ty = y(tick)
    root.append('line')
      .attr('x1', 0)
      .attr('x2', innerW)
      .attr('y1', ty)
      .attr('y2', ty)
      .attr('stroke', tick === 0 ? ctx.theme.ink : ctx.theme.grid)
      .attr('stroke-opacity', tick === 0 ? 0.5 : 0.65)
      .attr('stroke-dasharray', tick === 0 ? null : '2 3')
    styleText(root.append('text'), ctx, { mono: true, size: 10 })
      .attr('x', -8)
      .attr('y', ty + 3)
      .attr('text-anchor', 'end')
      .text(compact(ctx, tick))
  }

  const plot = applyGlow(ctx, root.append('g').attr('class', 'vpg-d3-boxplot'))
  const bw = x.bandwidth()
  const boxW = Math.min(54, Math.max(16, bw * 0.68))

  bp.groups.forEach((group, gi) => {
    const cx = (x(group.label) ?? 0) + bw / 2
    const fill = emphasisFill(ctx, group.label, gi)

    // Whisker stem + caps
    plot.append('line')
      .attr('x1', cx)
      .attr('x2', cx)
      .attr('y1', y(group.whiskerLow))
      .attr('y2', y(group.whiskerHigh))
      .attr('stroke', ctx.theme.ink)
      .attr('stroke-width', 1.4)
      .attr('stroke-opacity', 0.7)
    for (const capY of [y(group.whiskerLow), y(group.whiskerHigh)]) {
      plot.append('line')
        .attr('x1', cx - boxW * 0.3)
        .attr('x2', cx + boxW * 0.3)
        .attr('y1', capY)
        .attr('y2', capY)
        .attr('stroke', ctx.theme.ink)
        .attr('stroke-width', 1.4)
        .attr('stroke-opacity', 0.7)
    }

    // Subtle deterministic jittered beeswarm points behind box
    group.points.forEach((val, pi) => {
      const jitter = ((((pi * 37) % 19) / 18) - 0.5) * boxW * 0.85
      plot.append('circle')
        .attr('cx', cx + jitter)
        .attr('cy', y(val))
        .attr('r', 2.2)
        .attr('fill', fill)
        .attr('fill-opacity', 0.28)
        .attr('pointer-events', 'none')
    })

    // IQR Box (Q1 to Q3)
    const yTop = y(group.q3)
    const boxH = Math.max(2, y(group.q1) - yTop)
    const box = plot.append('rect')
      .datum(group)
      .attr('class', 'vpg-d3-mark')
      .attr('x', cx - boxW / 2)
      .attr('y', ctx.animate ? y(group.median) : yTop)
      .attr('width', boxW)
      .attr('height', ctx.animate ? 1 : boxH)
      .attr('rx', Math.min(3, ctx.theme.radius))
      .attr('fill', fill)
      .attr('fill-opacity', 0.32)
      .attr('stroke', fill)
      .attr('stroke-width', 1.8)
    if (ctx.animate)
      box.transition().duration(TRANSITION_MS).attr('y', yTop).attr('height', boxH)

    bindTooltip(
      box,
      ctx,
      g => ({
        title: `${g.label} (n=${g.count})`,
        lines: [
          `Median: ${formatValue(ctx, g.median)}`,
          `IQR: ${formatValue(ctx, g.q1)} – ${formatValue(ctx, g.q3)}`,
          `Mean: ${formatValue(ctx, g.mean)}`,
          `Range: ${formatValue(ctx, g.min)} – ${formatValue(ctx, g.max)}`,
          ...(g.outliers.length > 0 ? [`Outliers: ${g.outliers.length}`] : []),
        ],
      }),
      g => g.label,
    )

    // Median bar
    plot.append('line')
      .attr('x1', cx - boxW / 2)
      .attr('x2', cx + boxW / 2)
      .attr('y1', y(group.median))
      .attr('y2', y(group.median))
      .attr('stroke', ctx.theme.ink)
      .attr('stroke-width', 2.4)
      .attr('pointer-events', 'none')

    // Mean diamond marker
    const my = y(group.mean)
    plot.append('path')
      .attr('d', `M${cx},${my - 4} L${cx + 4},${my} L${cx},${my + 4} L${cx - 4},${my} Z`)
      .attr('fill', ctx.theme.surface)
      .attr('stroke', ctx.theme.ink)
      .attr('stroke-width', 1.3)
      .attr('pointer-events', 'none')

    // Explicit outlier dots
    for (const ov of group.outliers) {
      plot.append('circle')
        .attr('cx', cx)
        .attr('cy', y(ov))
        .attr('r', 3.4)
        .attr('fill', ctx.theme.accent)
        .attr('stroke', ctx.theme.surface)
        .attr('stroke-width', 1)
    }

    // X label (fit strictly inside band step so adjacent group labels never collide)
    const boxStep = x.step()
    const boxStride = boxStep < 42 ? Math.ceil(42 / Math.max(1, boxStep)) : 1
    if (gi % boxStride === 0) {
      styleText(root.append('text'), ctx, { size: 10.5, color: ctx.theme.ink })
        .attr('x', cx)
        .attr('y', innerH + 18)
        .attr('text-anchor', 'middle')
        .text(truncate(group.label, Math.max(24, boxStep * boxStride - 8), 10.5))
    }
  })

  const hasOutliers = bp.groups.some(g => g.outliers.length > 0)
  ctx.key = [
    { label: 'IQR (Q1–Q3)', fill: ctx.theme.accent },
    { label: 'Median', fill: ctx.theme.ink },
    ...(hasOutliers ? [{ label: 'Outliers', fill: ctx.theme.accent }] : []),
  ]
}

// ---------------------------------------------------------------------------
// Bump Chart (Rank Over Time)
// ---------------------------------------------------------------------------

export function drawBump(ctx: DrawContext): void {
  const bp = processChartDataForBump(ctx.data, ctx.config)
  if (bp.series.length === 0)
    return

  const labelColW = Math.min(138, Math.max(88, ctx.width * 0.19))
  const pad = { top: 26, right: labelColW, bottom: 20, left: labelColW }
  const innerW = Math.max(120, ctx.width - pad.left - pad.right)
  const innerH = Math.max(90, ctx.height - pad.top - pad.bottom)

  const x = scalePoint<string>().domain(bp.periods).range([0, innerW])
  const y = scaleLinear().domain([1, Math.max(2, bp.maxRank)]).range([10, innerH - 10])

  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)

  // Period vertical guide lines + collision-free top headers
  const bumpMinGap = 58
  const bumpLastPx = x(bp.periods[bp.periods.length - 1]) ?? innerW
  let bumpPrevPx = Number.NEGATIVE_INFINITY
  bp.periods.forEach((period, idx) => {
    const px = x(period) ?? 0
    root.append('line')
      .attr('x1', px)
      .attr('x2', px)
      .attr('y1', 0)
      .attr('y2', innerH)
      .attr('stroke', ctx.theme.grid)
      .attr('stroke-opacity', 0.65)
      .attr('stroke-dasharray', '2 3')
    const isLast = idx === bp.periods.length - 1
    const tooClosePrev = px - bumpPrevPx < (isLast ? bumpMinGap * 0.6 : bumpMinGap)
    const tooCloseLast = !isLast && bumpLastPx - px < bumpMinGap * 0.85
    if (!tooClosePrev && !tooCloseLast) {
      bumpPrevPx = px
      styleText(root.append('text'), ctx, { mono: true, size: 10, weight: 600, color: ctx.theme.ink })
        .attr('x', px)
        .attr('y', -10)
        .attr('text-anchor', isLast ? 'end' : idx === 0 ? 'start' : 'middle')
        .text(truncate(period, 68, 10))
    }
  })

  const lineGen = d3Line<{ period: string, rank: number }>()
    .x(d => x(d.period) ?? 0)
    .y(d => y(d.rank))
    .curve(curveBumpX)

  const plot = applyGlow(ctx, root.append('g').attr('class', 'vpg-d3-bump'))
  bp.series.forEach((s, idx) => {
    const color = seriesFill(ctx, idx)
    const isTop = idx < 3
    plot.append('path')
      .datum(s)
      .attr('class', 'vpg-d3-mark')
      .attr('fill', 'none')
      .attr('stroke', color)
      .attr('stroke-width', isTop ? 3 : 2)
      .attr('stroke-opacity', isTop ? 0.92 : 0.62)
      .attr('d', lineGen(s.points))

    const dots = plot.selectAll<SVGCircleElement, (typeof s.points)[number]>(`circle.bump-s-${idx}`)
      .data(s.points)
      .join('circle')
      .attr('class', `vpg-d3-mark bump-s-${idx}`)
      .attr('cx', d => x(d.period) ?? 0)
      .attr('cy', d => y(d.rank))
      .attr('r', isTop ? 5.2 : 4)
      .attr('fill', color)
      .attr('stroke', ctx.theme.surface)
      .attr('stroke-width', 1.6)

    bindTooltip(
      dots,
      ctx,
      d => ({
        title: `${s.name} · ${d.period}`,
        lines: [`Rank: #${d.rank}`, `Value: ${formatValue(ctx, d.value)}`],
      }),
      d => `${s.name}-${d.period}`,
    )

    // Left start label + Right end label
    const first = s.points[0]
    const last = s.points[s.points.length - 1]
    if (first) {
      styleText(root.append('text'), ctx, { size: 10.5, weight: isTop ? 600 : 400, color: ctx.theme.ink })
        .attr('x', -12)
        .attr('y', y(first.rank) + 3.5)
        .attr('text-anchor', 'end')
        .text(`#${first.rank} ${truncate(s.name, labelColW - 36, 10.5)}`)
    }
    if (last) {
      const deltaStr = s.rankGain > 0 ? ` ▲${s.rankGain}` : s.rankGain < 0 ? ` ▼${Math.abs(s.rankGain)}` : ''
      styleText(root.append('text'), ctx, { size: 10.5, weight: isTop ? 600 : 400, color })
        .attr('x', innerW + 12)
        .attr('y', y(last.rank) + 3.5)
        .attr('text-anchor', 'start')
        .text(`#${last.rank} ${truncate(s.name, labelColW - 44, 10.5)}${deltaStr}`)
    }
  })

  ctx.key = bp.series.slice(0, 16).map((s, idx) => ({ label: s.name, fill: seriesFill(ctx, idx) }))
}

// ---------------------------------------------------------------------------
// Calendar Heatmap (Daily Grid + Gap Highlighting)
// ---------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WEEKDAYS = ['Mon', '', 'Wed', '', 'Fri', '', 'Sun']

export function drawCalendar(ctx: DrawContext): void {
  const cal = processChartDataForCalendar(ctx.data, ctx.config)
  if (cal.years.length === 0)
    return

  const pad = { top: 22, right: 16, bottom: 26, left: 42 }
  const innerW = Math.max(160, ctx.width - pad.left - pad.right)
  const innerH = Math.max(90, ctx.height - pad.top - pad.bottom)
  const yearGap = 24
  const bandH = (innerH - Math.max(0, cal.years.length - 1) * yearGap) / cal.years.length
  const cellSize = Math.max(4, Math.min(16, Math.floor(innerW / 54), Math.floor((bandH - 18) / 7)))
  const step = cellSize + 2

  const scale = scaleQuantize<number>()
    .domain([Math.min(0, cal.min), cal.max > cal.min ? cal.max : cal.min + 1])
    .range([0, 1, 2, 3, 4])

  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)
  const plot = applyGlow(ctx, root.append('g').attr('class', 'vpg-d3-calendar'))

  cal.years.forEach((yr, yi) => {
    const yOff = yi * (bandH + yearGap)
    const g = plot.append('g').attr('transform', `translate(0, ${yOff})`)

    styleText(g.append('text'), ctx, { mono: true, size: 11, weight: 700, color: ctx.theme.ink })
      .attr('x', -36)
      .attr('y', 14)
      .text(String(yr.year))

    // Weekday ticks
    WEEKDAYS.forEach((label, dow) => {
      if (!label)
        return
      styleText(g.append('text'), ctx, { mono: true, size: 8.5, color: ctx.theme.muted })
        .attr('x', -6)
        .attr('y', 18 + dow * step + cellSize * 0.72)
        .attr('text-anchor', 'end')
        .text(label)
    })

    // Background calendar skeleton for full week span so missing feed days stand out clearly
    const maxWeek = Math.max(51, yr.weeks - 1)
    for (let w = 0; w <= maxWeek; w++) {
      for (let d = 0; d < 7; d++) {
        g.append('rect')
          .attr('x', w * step)
          .attr('y', 18 + d * step)
          .attr('width', cellSize)
          .attr('height', cellSize)
          .attr('rx', Math.min(2, cellSize * 0.25))
          .attr('fill', ctx.theme.noData)
          .attr('fill-opacity', 0.55)
      }
    }

    // Month labels above first occurrence
    const seenMonth = new Set<number>()
    for (const cell of yr.cells) {
      if (!seenMonth.has(cell.month)) {
        seenMonth.add(cell.month)
        styleText(g.append('text'), ctx, { size: 9.5, color: ctx.theme.muted })
          .attr('x', cell.weekIndex * step)
          .attr('y', 12)
          .text(MONTHS[cell.month])
      }
    }

    const rects = g.selectAll<SVGRectElement, (typeof yr.cells)[number]>('rect.vpg-d3-mark')
      .data(yr.cells)
      .join('rect')
      .attr('class', 'vpg-d3-mark')
      .attr('x', d => d.weekIndex * step)
      .attr('y', d => 18 + d.dayOfWeek * step)
      .attr('width', cellSize)
      .attr('height', cellSize)
      .attr('rx', Math.min(2, cellSize * 0.25))
      .attr('fill', d => sequentialFill(ctx, scale(d.value)))

    bindTooltip(
      rects,
      ctx,
      d => ({ title: d.iso, lines: [`Value: ${formatValue(ctx, d.value)}`] }),
      d => d.iso,
    )
  })

  // Compact 5-step intensity legend at bottom-right
  if (ctx.config.options?.showLegend !== false) {
    const legend = root.append('g').attr('transform', `translate(${Math.max(0, innerW - 150)}, ${innerH + 8})`)
    styleText(legend.append('text'), ctx, { size: 9, color: ctx.theme.muted }).attr('x', 0).attr('y', 9).text('Less')
    for (let i = 0; i < 5; i++) {
      legend.append('rect')
        .attr('x', 28 + i * 14)
        .attr('y', 1)
        .attr('width', 10)
        .attr('height', 10)
        .attr('rx', 2)
        .attr('fill', sequentialFill(ctx, i))
    }
    styleText(legend.append('text'), ctx, { size: 9, color: ctx.theme.muted }).attr('x', 104).attr('y', 9).text('More')
  }
}
