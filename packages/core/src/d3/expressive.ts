/**
 * High-signal expressive D3 charts (all anchored cleanly at 0 by default):
 * - `waterfall`: financial / GTN / MRR bridge with floating positive/negative bars & connector bridges
 * - `lollipop`: ranked Cleveland lollipops from 0 (and automatic dumbbell gap plot with target/2-series)
 * - `marimekko`: variable-width 100% stacked mosaic encoding volume (width) × mix (height).
 */
import type { DrawContext } from './context.js'
import { scaleBand, scaleLinear } from 'd3-scale'
import {
  processChartDataForLollipop,
  processChartDataForMarimekko,
  processChartDataForWaterfall,
} from '../chart/d3-data.js'
import { mixColor } from '../chart/d3-theme.js'
import {
  applyGlow,
  bindTooltip,
  compact,
  emphasisFill,
  emphasisInk,
  formatValue,
  haloText,
  labelTrimmer,
  measureLabel,
  seriesFill,
  styleText,
  TRANSITION_MS,
  truncate,
} from './context.js'

export function drawWaterfall(ctx: DrawContext): void {
  const wf = processChartDataForWaterfall(ctx.data, ctx.config)
  if (wf.steps.length === 0)
    return

  const pad = { top: 24, right: 16, bottom: 44, left: 56 }
  const innerW = Math.max(80, ctx.width - pad.left - pad.right)
  const innerH = Math.max(80, ctx.height - pad.top - pad.bottom)

  const x = scaleBand<string>()
    .domain(wf.steps.map(s => s.label))
    .range([0, innerW])
    .padding(0.28)
  const span = Math.max(1e-9, wf.max - wf.min)
  const y = scaleLinear()
    .domain([wf.min < 0 ? wf.min - span * 0.08 : 0, wf.max + span * 0.12])
    .nice()
    .range([innerH, 0])

  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)

  // Horizontal gridlines & Y ticks
  for (const tick of y.ticks(5)) {
    const ty = y(tick)
    root.append('line')
      .attr('x1', 0)
      .attr('x2', innerW)
      .attr('y1', ty)
      .attr('y2', ty)
      .attr('stroke', tick === 0 ? ctx.theme.ink : ctx.theme.grid)
      .attr('stroke-opacity', tick === 0 ? 0.55 : 0.7)
      .attr('stroke-dasharray', tick === 0 ? null : '2 3')
    styleText(root.append('text'), ctx, { mono: true, size: 10 })
      .attr('x', -8)
      .attr('y', ty + 3)
      .attr('text-anchor', 'end')
      .text(compact(ctx, tick))
  }

  const positiveColor = ctx.theme.palette[1] ?? ctx.theme.accent
  const negativeColor = ctx.theme.palette[4] ?? '#e11d48'
  const totalColor = ctx.theme.accent
  const fillFor = (kind: string): string => {
    if (kind === 'total' || kind === 'start')
      return totalColor
    return kind === 'increase' ? positiveColor : negativeColor
  }

  // Bridge connector lines between consecutive bars
  const bw = x.bandwidth()
  for (let i = 0; i < wf.steps.length - 1; i++) {
    const cur = wf.steps[i]
    const next = wf.steps[i + 1]
    const x1 = (x(cur.label) ?? 0) + bw
    const x2 = x(next.label) ?? 0
    const cy = y(cur.end)
    root.append('line')
      .attr('x1', x1)
      .attr('x2', x2)
      .attr('y1', cy)
      .attr('y2', cy)
      .attr('stroke', ctx.theme.muted)
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3 3')
  }

  const barLayer = applyGlow(ctx, root.append('g'))
  const bars = barLayer.selectAll('rect')
    .data(wf.steps)
    .join('rect')
    .attr('class', 'vpg-d3-mark')
    .attr('x', d => x(d.label) ?? 0)
    .attr('width', bw)
    .attr('rx', ctx.theme.radius)
    .attr('fill', d => fillFor(d.kind))
    .attr('fill-opacity', d => (d.kind === 'total' || d.kind === 'start' ? 0.95 : 0.85))
    .attr('y', d => (ctx.animate ? y(0) : y(Math.max(d.start, d.end))))
    .attr('height', d => (ctx.animate ? 0 : Math.max(2, Math.abs(y(d.start) - y(d.end)))))

  if (ctx.animate) {
    bars.transition()
      .duration(TRANSITION_MS)
      .attr('y', d => y(Math.max(d.start, d.end)))
      .attr('height', d => Math.max(2, Math.abs(y(d.start) - y(d.end))))
  }

  bindTooltip(
    bars,
    ctx,
    d => ({
      title: d.label,
      lines: [
        d.kind === 'total'
          ? `Net ${measureLabel(ctx.config.yAxis)}: ${formatValue(ctx, d.end)}`
          : `Change: ${d.delta >= 0 && d.kind !== 'start' ? '+' : ''}${formatValue(ctx, d.delta)}`,
        ...(d.kind !== 'total' && d.kind !== 'start' ? [`Running total: ${formatValue(ctx, d.end)}`] : []),
      ],
    }),
    d => d.label,
  )

  const labelLayer = root.append('g')
  for (const step of wf.steps) {
    const cx = (x(step.label) ?? 0) + bw / 2
    const topY = y(Math.max(step.start, step.end))
    const prefix = step.kind === 'increase' ? '+' : ''
    haloText(labelLayer, ctx, cx, topY - 9, `${prefix}${compact(ctx, step.delta)}`, {
      anchor: 'middle',
      size: 10,
      mono: true,
      weight: 600,
    })
    const wfStep = x.step()
    const wfStride = wfStep < 44 ? Math.ceil(44 / Math.max(1, wfStep)) : 1
    const stepIdx = wf.steps.indexOf(step)
    if (stepIdx % wfStride === 0 || stepIdx === wf.steps.length - 1) {
      styleText(root.append('text'), ctx, { size: 10.5, color: ctx.theme.ink })
        .attr('x', cx)
        .attr('y', innerH + 16)
        .attr('text-anchor', 'middle')
        .text(truncate(step.label, Math.max(24, wfStep * wfStride - 8), 10.5))
    }
  }

  ctx.key = [
    { label: 'Increase', fill: positiveColor },
    { label: 'Decrease', fill: negativeColor },
    { label: 'Total', fill: totalColor },
  ]
}

export function drawLollipop(ctx: DrawContext): void {
  const lol = processChartDataForLollipop(ctx.data, ctx.config)
  if (lol.rows.length === 0)
    return

  const trim = labelTrimmer(lol.rows.map(r => r.label))
  const maxLabelChars = Math.min(22, Math.max(8, ...lol.rows.map(r => trim(r.label).length)))
  const pad = { top: 14, right: 64, bottom: 28, left: Math.min(168, maxLabelChars * 6.8 + 16) }
  const innerW = Math.max(100, ctx.width - pad.left - pad.right)
  const innerH = Math.max(80, ctx.height - pad.top - pad.bottom)

  const y = scaleBand<string>()
    .domain(lol.rows.map(r => r.label))
    .range([0, innerH])
    .padding(0.28)
  const startAtZero = ctx.config.options?.startAtZero !== false
  const domainMin = startAtZero && lol.min >= 0 ? 0 : lol.min
  const x = scaleLinear()
    .domain([domainMin, Math.max(lol.max * 1.08, domainMin + 1e-9)])
    .nice()
    .range([0, innerW])

  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)
  const zeroX = x(Math.max(domainMin, 0))

  // Vertical gridlines
  for (const tick of x.ticks(5)) {
    const tx = x(tick)
    root.append('line')
      .attr('x1', tx)
      .attr('x2', tx)
      .attr('y1', 0)
      .attr('y2', innerH)
      .attr('stroke', tick === 0 ? ctx.theme.ink : ctx.theme.grid)
      .attr('stroke-opacity', tick === 0 ? 0.55 : 0.65)
      .attr('stroke-dasharray', tick === 0 ? null : '2 3')
    styleText(root.append('text'), ctx, { mono: true, size: 10 })
      .attr('x', tx)
      .attr('y', innerH + 16)
      .attr('text-anchor', 'middle')
      .text(compact(ctx, tick))
  }

  const compareColor = ctx.theme.quiet[0] ?? ctx.theme.muted
  const rowG = applyGlow(ctx, root.append('g'))

  for (const row of lol.rows) {
    const cy = (y(row.label) ?? 0) + y.bandwidth() / 2
    const valX = x(row.value)
    const startX = row.compare !== undefined ? x(row.compare) : zeroX
    const color = emphasisFill(ctx, row.label)

    // Stem
    const line = rowG.append('line')
      .attr('x1', startX)
      .attr('x2', ctx.animate ? startX : valX)
      .attr('y1', cy)
      .attr('y2', cy)
      .attr('stroke', color)
      .attr('stroke-width', row.compare !== undefined ? 3 : 2)
      .attr('stroke-opacity', 0.7)

    if (ctx.animate)
      line.transition().duration(TRANSITION_MS).attr('x2', valX)

    // Compare dot (dumbbell mode)
    if (row.compare !== undefined) {
      rowG.append('circle')
        .attr('cx', startX)
        .attr('cy', cy)
        .attr('r', 4.5)
        .attr('fill', ctx.theme.surface)
        .attr('stroke', compareColor)
        .attr('stroke-width', 2)
    }

    // Primary dot
    const dot = rowG.append('circle')
      .datum(row)
      .attr('class', 'vpg-d3-mark')
      .attr('cx', ctx.animate ? startX : valX)
      .attr('cy', cy)
      .attr('r', 5.5)
      .attr('fill', color)
      .attr('stroke', ctx.theme.surface)
      .attr('stroke-width', 1.4)

    if (ctx.animate)
      dot.transition().duration(TRANSITION_MS).attr('cx', valX)

    bindTooltip(
      dot,
      ctx,
      d => ({
        title: d.label,
        lines: [
          `${lol.primaryLabel}: ${formatValue(ctx, d.value)}`,
          ...(d.compare !== undefined ? [`${lol.compareLabel ?? 'Compare'}: ${formatValue(ctx, d.compare)}`] : []),
          ...(d.delta !== undefined ? [`Gap: ${d.delta >= 0 ? '+' : ''}${formatValue(ctx, d.delta)}`] : []),
        ],
      }),
      d => d.label,
    )

    // Row label
    styleText(root.append('text'), ctx, { size: 11, color: emphasisInk(ctx, row.label) })
      .attr('x', -10)
      .attr('y', cy + 3.5)
      .attr('text-anchor', 'end')
      .text(truncate(trim(row.label), Math.max(56, pad.left - 14), 11))

    // Direct value label right of farthest dot
    const labelX = Math.max(valX, startX) + 10
    const valueText = row.delta !== undefined
      ? `${compact(ctx, row.value)} (${row.delta >= 0 ? '+' : ''}${compact(ctx, row.delta)})`
      : compact(ctx, row.value)
    styleText(root.append('text'), ctx, { mono: true, size: 10, color: emphasisInk(ctx, row.label) })
      .attr('x', labelX)
      .attr('y', cy + 3.5)
      .text(valueText)
  }

  if (lol.mode === 'dumbbell') {
    ctx.key = [
      { label: lol.compareLabel ?? 'Baseline', fill: compareColor },
      { label: lol.primaryLabel, fill: ctx.theme.accent },
    ]
  }
  else {
    ctx.key = [{ label: lol.primaryLabel, fill: ctx.theme.accent }]
  }
  if (lol.truncated > 0)
    ctx.notes.push(`Showing top ${lol.rows.length} of ${lol.rows.length + lol.truncated} items.`)
}

export function drawMarimekko(ctx: DrawContext): void {
  const mk = processChartDataForMarimekko(ctx.data, ctx.config)
  if (mk.columns.length === 0)
    return

  const pad = { top: 28, right: 16, bottom: 38, left: 46 }
  const innerW = Math.max(100, ctx.width - pad.left - pad.right)
  const innerH = Math.max(100, ctx.height - pad.top - pad.bottom)
  const colGap = 2.5

  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)
  const y = scaleLinear().domain([0, 1]).range([innerH, 0])

  // 0%..100% Y-axis ticks (always anchored at 0)
  for (const pctTick of [0, 0.25, 0.5, 0.75, 1]) {
    const ty = y(pctTick)
    root.append('line')
      .attr('x1', 0)
      .attr('x2', innerW)
      .attr('y1', ty)
      .attr('y2', ty)
      .attr('stroke', ctx.theme.grid)
      .attr('stroke-opacity', 0.55)
    styleText(root.append('text'), ctx, { mono: true, size: 10 })
      .attr('x', -8)
      .attr('y', ty + 3)
      .attr('text-anchor', 'end')
      .text(`${Math.round(pctTick * 100)}%`)
  }

  const seriesIndex = new Map(mk.seriesNames.map((name, i) => [name, i]))
  const tileLayer = applyGlow(ctx, root.append('g'))

  for (const col of mk.columns) {
    const x0 = col.x0 * innerW + colGap / 2
    const w = Math.max(2, (col.x1 - col.x0) * innerW - colGap)
    const cx = x0 + w / 2

    // Column share label on top & category label below
    if (w >= 26) {
      styleText(root.append('text'), ctx, { mono: true, size: 9.5, color: ctx.theme.muted })
        .attr('x', cx)
        .attr('y', -8)
        .attr('text-anchor', 'middle')
        .text(`${Math.round(col.widthShare * 100)}%`)
      styleText(root.append('text'), ctx, { size: 10.5, color: ctx.theme.ink })
        .attr('x', cx)
        .attr('y', innerH + 16)
        .attr('text-anchor', 'middle')
        .text(truncate(col.label, Math.max(28, w - 4), 10))
    }

    for (const tile of col.tiles) {
      const idx = seriesIndex.get(tile.series) ?? 0
      const fill = seriesFill(ctx, idx)
      const yTop = y(tile.y1)
      const h = Math.max(1, y(tile.y0) - yTop)

      const rect = tileLayer.append('rect')
        .datum({ col, tile })
        .attr('class', 'vpg-d3-mark')
        .attr('x', x0)
        .attr('y', ctx.animate ? innerH : yTop)
        .attr('width', w)
        .attr('height', ctx.animate ? 0 : h)
        .attr('fill', fill)
        .attr('stroke', ctx.theme.surface)
        .attr('stroke-width', 1.2)

      if (ctx.animate)
        rect.transition().duration(TRANSITION_MS).attr('y', yTop).attr('height', h)

      bindTooltip(
        rect,
        ctx,
        d => ({
          title: `${d.col.label} · ${d.tile.series}`,
          lines: [
            `${measureLabel(ctx.config.yAxis)}: ${formatValue(ctx, d.tile.value)}`,
            `Share of ${d.col.label}: ${(d.tile.shareOfColumn * 100).toFixed(1)}%`,
            `Share of total: ${(d.tile.shareOfTotal * 100).toFixed(1)}%`,
          ],
        }),
        d => d.col.label,
      )

      if (w >= 44 && h >= 22) {
        haloText(root, ctx, cx, yTop + h / 2, `${Math.round(tile.shareOfColumn * 100)}%`, {
          anchor: 'middle',
          size: 10,
          mono: true,
          color: mixColor(ctx.theme.ink, ctx.theme.surface, 0.05),
        })
      }
    }
  }

  ctx.key = mk.seriesNames.slice(0, 16).map((label, i) => ({ label, fill: seriesFill(ctx, i) }))
}
