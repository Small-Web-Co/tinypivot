/**
 * Universal Small Multiples (Trellis Grid) D3 Renderer.
 *
 * Activated whenever `config.facetField` (or `customSpec.facet`) is set on ANY chart type.
 * Splits data by facet value and renders a crisp, responsive grid of panels sharing a common
 * zero-based Y-axis scale (by default) so every panel is directly visually comparable.
 */
import type { DrawContext, Group } from './context.js'
import { scaleBand, scaleLinear, scalePoint } from 'd3-scale'
import { curveMonotoneX, area as d3Area, line as d3Line } from 'd3-shape'
import { processChartData } from '../chart/index.js'
import { applyGlow, bindTooltip, compact, formatValue, seriesFill, styleText, truncate } from './context.js'

interface FacetPanel {
  facet: string
  categories: string[]
  series: Array<{ name: string, data: Array<number | null> }>
  total: number
}

function drawPanelMarks(params: {
  panel: FacetPanel
  chartType: string
  seriesNames: string[]
  g: Group
  ctx: DrawContext
  xCats: string[]
  panelW: number
  y: ReturnType<typeof scaleLinear<number, number>>
}): void {
  const { panel, chartType, seriesNames, g, ctx, xCats, panelW, y } = params
  const colorOf = (name: string, fallbackIdx: number): string => {
    const idx = seriesNames.indexOf(name)
    return seriesFill(ctx, idx >= 0 ? idx : fallbackIdx)
  }

  const zeroY = y(Math.max(y.domain()[0], 0))
  const isBar = chartType === 'bar' || chartType === 'stackedBar' || chartType === 'waterfall' || chartType === 'lollipop'
  const isArea = chartType === 'area' || chartType === 'streamgraph'
  const isScatter = chartType === 'scatter' || chartType === 'bubble'

  if (isBar) {
    const xBand = scaleBand<string>().domain(xCats).range([0, panelW]).padding(0.24)
    const bw = xBand.bandwidth()
    const stacked = chartType === 'stackedBar'
    const seriesCount = Math.max(1, panel.series.length)
    const subW = stacked ? bw : Math.max(3, bw / seriesCount)
    const runningPos = new Map<string, number>()

    panel.series.forEach((s, si) => {
      const fill = colorOf(s.name, si)
      panel.categories.forEach((cat, ci) => {
        const v = s.data[ci] ?? 0
        const bx = xBand(cat)
        if (bx === undefined)
          return
        const base = stacked ? (runningPos.get(cat) ?? 0) : 0
        const top = base + v
        if (stacked)
          runningPos.set(cat, top)
        const yTop = Math.min(y(top), y(base))
        const h = Math.max(1, Math.abs(y(top) - y(base)))
        const rect = g.append('rect')
          .datum({ facet: panel.facet, cat, series: s.name, value: v })
          .attr('class', 'vpg-d3-mark')
          .attr('x', stacked ? bx : bx + si * subW)
          .attr('y', yTop)
          .attr('width', Math.max(2, subW - (stacked ? 0 : 1)))
          .attr('height', h)
          .attr('rx', Math.min(2, ctx.theme.radius))
          .attr('fill', fill)
          .attr('fill-opacity', 0.88)
        bindTooltip(
          rect,
          ctx,
          d => ({ title: `${d.facet} · ${d.cat}`, lines: [`${d.series}: ${formatValue(ctx, d.value)}`] }),
          d => `${d.facet}-${d.cat}-${d.series}`,
        )
      })
    })
    return
  }

  const xPt = scalePoint<string>().domain(xCats).range([4, Math.max(8, panelW - 4)])

  panel.series.forEach((s, si) => {
    const fill = colorOf(s.name, si)
    const pts = panel.categories
      .map((cat, ci) => {
        const val = s.data[ci]
        const px = xPt(cat)
        return val === null || val === undefined || px === undefined ? null : { cat, value: val, px }
      })
      .filter((p): p is { cat: string, value: number, px: number } => p !== null)
    if (pts.length === 0)
      return

    if (!isScatter) {
      if (isArea) {
        const areaGen = d3Area<{ px: number, value: number }>()
          .x(d => d.px)
          .y0(zeroY)
          .y1(d => y(d.value))
          .curve(curveMonotoneX)
        g.append('path')
          .attr('class', 'vpg-d3-mark')
          .attr('d', areaGen(pts))
          .attr('fill', fill)
          .attr('fill-opacity', 0.24)
      }
      const lineGen = d3Line<{ px: number, value: number }>()
        .x(d => d.px)
        .y(d => y(d.value))
        .curve(curveMonotoneX)
      g.append('path')
        .attr('class', 'vpg-d3-mark')
        .attr('fill', 'none')
        .attr('stroke', fill)
        .attr('stroke-width', 2)
        .attr('d', lineGen(pts))
    }

    const showDots = isScatter || pts.length <= 16
    if (showDots) {
      const dots = g.selectAll<SVGCircleElement, (typeof pts)[number]>(`circle.sm-s-${si}`)
        .data(pts)
        .join('circle')
        .attr('class', `vpg-d3-mark sm-s-${si}`)
        .attr('cx', d => d.px)
        .attr('cy', d => y(d.value))
        .attr('r', isScatter ? 3.8 : 2.6)
        .attr('fill', fill)
        .attr('stroke', ctx.theme.surface)
        .attr('stroke-width', 1)
      bindTooltip(
        dots,
        ctx,
        d => ({ title: `${panel.facet} · ${d.cat}`, lines: [`${s.name}: ${formatValue(ctx, d.value)}`] }),
        d => `${panel.facet}-${d.cat}-${s.name}`,
      )
    }
  })
}

export function drawSmallMultiples(ctx: DrawContext): void {
  const facetCol = ctx.config.facetField?.field ?? ctx.config.options?.customSpec?.facet
  if (!facetCol || !ctx.config.xAxis || !ctx.config.yAxis || ctx.data.length === 0)
    return

  const byFacet = new Map<string, Record<string, unknown>[]>()
  for (const row of ctx.data) {
    const key = String(row[facetCol] ?? '(empty)')
    const list = byFacet.get(key)
    if (list)
      list.push(row)
    else
      byFacet.set(key, [row])
  }

  const baseConfig = { ...ctx.config, facetField: undefined }
  const panels: FacetPanel[] = []
  const allCats = new Set<string>()
  const allSeriesNames = new Set<string>()

  for (const [facet, rows] of byFacet) {
    const processed = processChartData(rows, baseConfig)
    if (processed.categories.length === 0 || processed.series.length === 0)
      continue
    for (const c of processed.categories)
      allCats.add(c)
    for (const s of processed.series)
      allSeriesNames.add(s.name)
    const total = processed.series.reduce(
      (sum, s) => sum + s.data.reduce<number>((a, b) => a + (b ?? 0), 0),
      0,
    )
    panels.push({ facet, categories: processed.categories, series: processed.series, total })
  }

  if (panels.length === 0)
    return

  panels.sort((a, b) => b.total - a.total)
  const kept = panels.slice(0, 12)
  if (panels.length > kept.length)
    ctx.notes.push(`Showing top ${kept.length} of ${panels.length} facets by total.`)

  const xCats = [...allCats]
  const seriesNames = [...allSeriesNames]
  const sharedY = (ctx.config.options?.sharedYAxis ?? ctx.config.options?.customSpec?.sharedYAxis) !== false
  const startAtZero = (ctx.config.options?.startAtZero ?? ctx.config.options?.customSpec?.startAtZero) !== false

  const requestedCols = ctx.config.options?.facetColumns ?? ctx.config.options?.customSpec?.facetColumns
  const cols = requestedCols
    ? Math.max(1, Math.min(4, requestedCols))
    : kept.length <= 2 ? kept.length : kept.length <= 4 ? 2 : ctx.width >= 760 ? 3 : 2
  const rowsCount = Math.ceil(kept.length / cols)

  const outerPad = { top: 8, right: 12, bottom: 10, left: 6 }
  const gapX = 18
  const gapY = 20
  const cellW = Math.max(110, (ctx.width - outerPad.left - outerPad.right - (cols - 1) * gapX) / cols)
  const cellH = Math.max(88, (ctx.height - outerPad.top - outerPad.bottom - (rowsCount - 1) * gapY) / rowsCount)
  const innerPad = { top: 22, right: 8, bottom: 22, left: 42 }
  const panelW = Math.max(52, cellW - innerPad.left - innerPad.right)
  const panelH = Math.max(40, cellH - innerPad.top - innerPad.bottom)

  // Compute global Y domain for shared scale
  const panelExtent = (p: FacetPanel): [number, number] => {
    const vals: number[] = []
    if (ctx.config.type === 'stackedBar') {
      p.categories.forEach((_, ci) => {
        vals.push(p.series.reduce((sum, s) => sum + (s.data[ci] ?? 0), 0))
      })
    }
    else {
      for (const s of p.series) {
        for (const v of s.data) {
          if (v !== null)
            vals.push(v)
        }
      }
    }
    const rawMin = vals.length ? Math.min(...vals) : 0
    const rawMax = vals.length ? Math.max(...vals) : 1
    const lo = startAtZero && rawMin >= 0 ? 0 : rawMin
    const hi = rawMax <= lo ? lo + 1 : rawMax * 1.08
    return [lo, hi]
  }

  let globalMin = Infinity
  let globalMax = -Infinity
  for (const p of kept) {
    const [lo, hi] = panelExtent(p)
    globalMin = Math.min(globalMin, lo)
    globalMax = Math.max(globalMax, hi)
  }

  const root = applyGlow(ctx, ctx.svg.append('g').attr('class', 'vpg-d3-small-multiples'))

  kept.forEach((panel, idx) => {
    const colIdx = idx % cols
    const rowIdx = Math.floor(idx / cols)
    const tx = outerPad.left + colIdx * (cellW + gapX)
    const ty = outerPad.top + rowIdx * (cellH + gapY)

    const cell = root.append('g').attr('transform', `translate(${tx}, ${ty})`)

    // Subtle panel header + top rule
    styleText(cell.append('text'), ctx, { size: 11, weight: 600, color: ctx.theme.ink })
      .attr('x', innerPad.left)
      .attr('y', 13)
      .text(truncate(panel.facet, panelW + 8, 11))

    const plotG = cell.append('g').attr('transform', `translate(${innerPad.left}, ${innerPad.top})`)
    const [lo, hi] = sharedY ? [globalMin, globalMax] : panelExtent(panel)
    const y = scaleLinear().domain([lo, hi]).nice().range([panelH, 0])

    // Y gridlines (3 clean ticks)
    const showYLabels = !sharedY || colIdx === 0
    for (const tick of y.ticks(3)) {
      const py = y(tick)
      plotG.append('line')
        .attr('x1', 0)
        .attr('x2', panelW)
        .attr('y1', py)
        .attr('y2', py)
        .attr('stroke', tick === 0 ? ctx.theme.ink : ctx.theme.grid)
        .attr('stroke-opacity', tick === 0 ? 0.45 : 0.55)
        .attr('stroke-dasharray', tick === 0 ? null : '2 3')
      if (showYLabels) {
        styleText(plotG.append('text'), ctx, { mono: true, size: 9 })
          .attr('x', -6)
          .attr('y', py + 3)
          .attr('text-anchor', 'end')
          .text(compact(ctx, tick))
      }
    }

    drawPanelMarks({
      panel,
      chartType: ctx.config.type,
      seriesNames,
      g: plotG,
      ctx,
      xCats,
      panelW,
      y,
    })

    // First & last X labels cleanly anchored
    if (xCats.length > 0) {
      const firstLabel = truncate(xCats[0], panelW * 0.46, 9)
      styleText(plotG.append('text'), ctx, { mono: true, size: 9, color: ctx.theme.muted })
        .attr('x', 0)
        .attr('y', panelH + 14)
        .attr('text-anchor', 'start')
        .text(firstLabel)
      if (xCats.length > 1) {
        const lastLabel = truncate(xCats[xCats.length - 1], panelW * 0.46, 9)
        styleText(plotG.append('text'), ctx, { mono: true, size: 9, color: ctx.theme.muted })
          .attr('x', panelW)
          .attr('y', panelH + 14)
          .attr('text-anchor', 'end')
          .text(lastLabel)
      }
    }
  })

  if (seriesNames.length > 1)
    ctx.key = seriesNames.slice(0, 16).map((label, i) => ({ label, fill: seriesFill(ctx, i) }))
}
