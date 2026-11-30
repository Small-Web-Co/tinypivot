/**
 * Unlimited Declarative Layered D3 Grammar (`type: 'custom'`).
 *
 * Safely renders any combination of layers (`bar`, `line`, `area`, `point`, `rule`, `rect`,
 * `tick`, `text`, `spike`) on shared scales (starting at 0 by default) OR overlaid on a US/World
 * geographic basemap — zero `eval`, 100% CSP-safe, fully themed across all 13 TinyPivot themes.
 */
import type { Feature, FeatureCollection } from 'geojson'
import type { CustomD3Layer, CustomD3Spec } from '../types'
import type { DrawContext, Group } from './context'
import { geoEqualEarth, geoIdentity, geoPath } from 'd3-geo'
import { scaleBand, scaleLinear, scaleSqrt } from 'd3-scale'
import { area as d3Area, line as d3Line } from 'd3-shape'
import { mesh } from 'topojson-client'
import { detectGeography, matchRegions, regionDisplayName } from '../chart/geo'
import { loadMapShapes } from './choropleth'
import { applyGlow, bindTooltip, compact, formatValue, haloText, seriesFill, styleText, TRANSITION_MS, truncate } from './context'

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v))
    return v
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(/[$,%\s]/g, ''))
    if (Number.isFinite(n))
      return n
  }
  return null
}

function defaultSpec(ctx: DrawContext): CustomD3Spec {
  const x = ctx.config.xAxis?.field
  const y = ctx.config.yAxis?.field
  const color = ctx.config.seriesField?.field
  const size = ctx.config.sizeField?.field
  return {
    startAtZero: ctx.config.options?.startAtZero ?? true,
    layers: [{ mark: 'point', x, y, color, size }],
  }
}

function resolveColorMap(data: Record<string, unknown>[], layers: CustomD3Layer[], ctx: DrawContext): Map<string, string> {
  const map = new Map<string, string>()
  let idx = 0
  for (const layer of layers) {
    if (!layer.color)
      continue
    for (const row of data) {
      const key = String(row[layer.color] ?? '')
      if (key && !map.has(key)) {
        map.set(key, seriesFill(ctx, idx++))
      }
    }
  }
  return map
}

async function drawGeoCustom(ctx: DrawContext, spec: CustomD3Spec): Promise<void> {
  const geoField = spec.geoField ?? ctx.config.xAxis?.field ?? spec.layers.find(l => l.x)?.x
  if (!geoField)
    return
  const labels = [...new Set(ctx.data.map(r => String(r[geoField] ?? '')).filter(Boolean))]
  const resolvedGeo = spec.geography && spec.geography !== 'auto'
    ? spec.geography
    : detectGeography(labels)
  const shapes = await loadMapShapes(resolvedGeo)
  if (ctx.isStale())
    return

  const matched = matchRegions(labels.map(label => ({ label, value: 1 })), resolvedGeo)
  const byRowLabel = new Map(matched.regions.map(m => [m.label, m]))

  const topPad = 24
  const mapH = Math.max(80, ctx.height - topPad - 12)
  const collection: FeatureCollection = { type: 'FeatureCollection', features: shapes.features }
  const projection = resolvedGeo === 'us-states'
    ? geoIdentity().fitExtent([[6, topPad], [ctx.width - 6, topPad + mapH]], collection)
    : geoEqualEarth().fitExtent([[6, topPad], [ctx.width - 6, topPad + mapH]], collection)
  const path = geoPath(projection)

  const base = ctx.svg.append('g')
  base.selectAll('path')
    .data(shapes.features)
    .join('path')
    .attr('d', d => path(d))
    .attr('fill', ctx.theme.noData)
    .attr('stroke', ctx.theme.surface)
    .attr('stroke-width', 0.6)
  base.append('path')
    .attr('d', path(mesh(shapes.topology, shapes.object, (a, b) => a !== b)))
    .attr('fill', 'none')
    .attr('stroke', ctx.theme.grid)
    .attr('stroke-width', 0.7)

  const centroidByLabel = new Map<string, [number, number]>()
  const featuresByLabel = new Map<string, Feature[]>()
  shapes.features.forEach((f, i) => {
    const code = shapes.codes[i]
    const reg = code ? matched.byCode.get(code) : undefined
    if (!reg)
      return
    const list = featuresByLabel.get(reg.label) ?? []
    list.push(f)
    featuresByLabel.set(reg.label, list)
  })
  for (const [label, list] of featuresByLabel) {
    const largest = list.reduce((a, b) => (path.area(b) > path.area(a) ? b : a))
    const pt = path.centroid(largest)
    if (Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
      centroidByLabel.set(label, pt)
  }

  const colorMap = resolveColorMap(ctx.data, spec.layers, ctx)
  const overlay = applyGlow(ctx, ctx.svg.append('g'))

  spec.layers.forEach((layer, layerIdx) => {
    const yField = layer.y ?? ctx.config.yAxis?.field
    const sizeField = layer.size ?? yField
    const vals = yField ? ctx.data.map(r => toNum(r[yField]) ?? 0) : [1]
    const maxVal = Math.max(1e-9, ...vals.map(Math.abs))
    const hScale = scaleLinear().domain([0, maxVal]).range([4, Math.min(110, mapH * 0.34)])
    const rScale = scaleSqrt().domain([0, maxVal]).range([3.5, Math.min(28, mapH * 0.08)])
    const layerColor = seriesFill(ctx, layerIdx)

    for (const row of ctx.data) {
      const key = String(row[geoField] ?? '')
      const pt = centroidByLabel.get(key)
      if (!pt)
        continue
      const [cx, cy] = pt
      const val = yField ? (toNum(row[yField]) ?? 0) : 1
      const sz = sizeField ? (toNum(row[sizeField]) ?? val) : val
      const fill = (layer.color && colorMap.get(String(row[layer.color] ?? ''))) || layerColor
      const reg = byRowLabel.get(key)
      const title = reg ? regionDisplayName(reg) : key

      if (layer.mark === 'spike' || layer.mark === 'bar') {
        const h = hScale(Math.max(0, val))
        const dPath = layer.mark === 'spike'
          ? `M${cx - 5},${cy} L${cx - 1.5},${cy - h} L${cx + 1.5},${cy - h} L${cx + 5},${cy} Z`
          : `M${cx - 4},${cy} L${cx - 4},${cy - h} L${cx + 4},${cy - h} L${cx + 4},${cy} Z`
        const mark = overlay.append('path')
          .datum(row)
          .attr('class', 'vpg-d3-mark')
          .attr('d', dPath)
          .attr('fill', fill)
          .attr('fill-opacity', layer.opacity ?? 0.8)
          .attr('stroke', fill)
          .attr('stroke-width', 1.2)
        bindTooltip(mark, ctx, () => ({ title, lines: yField ? [`${yField}: ${formatValue(ctx, val)}`] : [] }), () => key)
      }
      else if (layer.mark === 'point') {
        const mark = overlay.append('circle')
          .datum(row)
          .attr('class', 'vpg-d3-mark')
          .attr('cx', cx)
          .attr('cy', cy)
          .attr('r', rScale(Math.max(0, sz)))
          .attr('fill', fill)
          .attr('fill-opacity', layer.opacity ?? 0.5)
          .attr('stroke', fill)
          .attr('stroke-width', 1.5)
        bindTooltip(mark, ctx, () => ({ title, lines: sizeField ? [`${sizeField}: ${formatValue(ctx, sz)}`] : [] }), () => key)
      }
      else if (layer.mark === 'text') {
        const txt = layer.label ? String(row[layer.label] ?? '') : `${title} ${compact(ctx, val)}`
        haloText(overlay, ctx, cx, cy - 8, txt, { anchor: 'middle', size: 10 })
      }
    }
  })

  if (colorMap.size > 0)
    ctx.key = [...colorMap.entries()].slice(0, 8).map(([label, fill]) => ({ label, fill }))
}

function isNumericColumn(data: Record<string, unknown>[], field: string): boolean {
  let valid = 0
  for (const row of data) {
    if (row[field] === null || row[field] === undefined || row[field] === '')
      continue
    if (toNum(row[field]) === null)
      return false
    valid++
  }
  return valid > 0
}

function drawCartesianLayer(params: {
  layer: CustomD3Layer
  layerIdx: number
  ctx: DrawContext
  root: Group
  xOf: (val: unknown) => number
  bandW: number
  yScale: ReturnType<typeof scaleLinear<number, number>>
  innerW: number
  innerH: number
  colorMap: Map<string, string>
}): void {
  const { layer, layerIdx, ctx, root, xOf, bandW, yScale, innerW, innerH, colorMap } = params
  const baseColor = seriesFill(ctx, layerIdx)
  const xField = layer.x ?? ctx.config.xAxis?.field
  const yField = layer.y ?? ctx.config.yAxis?.field
  const colorOf = (row: Record<string, unknown>): string =>
    (layer.color && colorMap.get(String(row[layer.color] ?? ''))) || baseColor

  if (layer.mark === 'rule') {
    if (layer.yValue !== undefined) {
      const ry = yScale(layer.yValue)
      root.append('line')
        .attr('x1', 0)
        .attr('x2', innerW)
        .attr('y1', ry)
        .attr('y2', ry)
        .attr('stroke', baseColor)
        .attr('stroke-width', layer.strokeWidth ?? 1.6)
        .attr('stroke-dasharray', layer.dashed === false ? null : '5 4')
      if (layer.label)
        haloText(root, ctx, innerW - 4, ry - 9, `${layer.label}: ${compact(ctx, layer.yValue)}`, { anchor: 'end', size: 10, color: baseColor })
    }
    if (layer.xValue !== undefined) {
      const rx = xOf(layer.xValue)
      root.append('line')
        .attr('x1', rx)
        .attr('x2', rx)
        .attr('y1', 0)
        .attr('y2', innerH)
        .attr('stroke', baseColor)
        .attr('stroke-width', layer.strokeWidth ?? 1.4)
        .attr('stroke-dasharray', layer.dashed === false ? null : '5 4')
    }
    return
  }

  if (!xField)
    return

  if (layer.mark === 'bar' && yField) {
    const zeroY = yScale(Math.max(yScale.domain()[0], 0))
    const w = Math.max(6, bandW * 0.72)
    for (const row of ctx.data) {
      const v = toNum(row[yField])
      if (v === null)
        continue
      const cx = xOf(row[xField])
      const yTop = Math.min(yScale(v), zeroY)
      const h = Math.max(1, Math.abs(yScale(v) - zeroY))
      const rect = root.append('rect')
        .datum(row)
        .attr('class', 'vpg-d3-mark')
        .attr('x', cx - w / 2)
        .attr('y', ctx.animate ? zeroY : yTop)
        .attr('width', w)
        .attr('height', ctx.animate ? 0 : h)
        .attr('rx', ctx.theme.radius)
        .attr('fill', colorOf(row))
        .attr('fill-opacity', layer.opacity ?? 0.85)
      if (ctx.animate)
        rect.transition().duration(TRANSITION_MS).attr('y', yTop).attr('height', h)
      bindTooltip(rect, ctx, () => ({ title: String(row[xField]), lines: [`${yField}: ${formatValue(ctx, v)}`] }), () => String(row[xField]))
    }
    return
  }

  if ((layer.mark === 'line' || layer.mark === 'area') && yField) {
    const groups = new Map<string, Record<string, unknown>[]>()
    for (const row of ctx.data) {
      const key = layer.color ? String(row[layer.color] ?? '') : '__single'
      const list = groups.get(key) ?? []
      list.push(row)
      groups.set(key, list)
    }
    for (const [key, rows] of groups) {
      const pts = rows
        .map((r) => {
          const y1 = toNum(r[yField])
          const y0 = layer.y2 ? toNum(r[layer.y2]) : Math.max(yScale.domain()[0], 0)
          return y1 === null ? null : { x: xOf(r[xField]), y1: yScale(y1), y0: yScale(y0 ?? 0) }
        })
        .filter((p): p is { x: number, y1: number, y0: number } => p !== null)
      const stroke = (key !== '__single' && colorMap.get(key)) || baseColor
      if (layer.mark === 'area') {
        const gen = d3Area<{ x: number, y1: number, y0: number }>().x(d => d.x).y0(d => d.y0).y1(d => d.y1)
        root.append('path')
          .attr('d', gen(pts))
          .attr('fill', stroke)
          .attr('fill-opacity', layer.opacity ?? 0.22)
      }
      else {
        const gen = d3Line<{ x: number, y1: number, y0: number }>().x(d => d.x).y(d => d.y1)
        root.append('path')
          .attr('d', gen(pts))
          .attr('fill', 'none')
          .attr('stroke', stroke)
          .attr('stroke-width', layer.strokeWidth ?? 2.2)
          .attr('stroke-dasharray', layer.dashed ? '5 4' : null)
      }
    }
    return
  }

  if (layer.mark === 'point' && yField) {
    const sizes = layer.size ? ctx.data.map(r => toNum(r[layer.size!]) ?? 1) : []
    const rScale = sizes.length > 0 ? scaleSqrt().domain([0, Math.max(1e-9, ...sizes)]).range([3.5, 16]) : null
    for (const row of ctx.data) {
      const v = toNum(row[yField])
      if (v === null)
        continue
      const r = rScale && layer.size ? rScale(Math.max(0, toNum(row[layer.size]) ?? 0)) : 5
      const dot = root.append('circle')
        .datum(row)
        .attr('class', 'vpg-d3-mark')
        .attr('cx', xOf(row[xField]))
        .attr('cy', yScale(v))
        .attr('r', r)
        .attr('fill', colorOf(row))
        .attr('fill-opacity', layer.opacity ?? 0.78)
        .attr('stroke', ctx.theme.surface)
        .attr('stroke-width', 1.1)
      bindTooltip(dot, ctx, () => ({
        title: String(row[layer.label ?? xField] ?? ''),
        lines: [
          `${xField}: ${String(row[xField])}`,
          `${yField}: ${formatValue(ctx, v)}`,
          ...(layer.size && row[layer.size] !== undefined ? [`${layer.size}: ${formatValue(ctx, toNum(row[layer.size]) ?? 0)}`] : []),
        ],
      }), () => String(row[xField]))
    }
    return
  }

  if (layer.mark === 'rect' && yField) {
    for (const row of ctx.data) {
      const y1 = toNum(row[yField])
      const y2 = layer.y2 ? toNum(row[layer.y2]) : 0
      if (y1 === null || y2 === null)
        continue
      const x1 = xOf(row[xField])
      const x2 = layer.x2 ? xOf(row[layer.x2]) : x1 + Math.max(8, bandW * 0.65)
      const rect = root.append('rect')
        .datum(row)
        .attr('class', 'vpg-d3-mark')
        .attr('x', Math.min(x1, x2))
        .attr('width', Math.max(4, Math.abs(x2 - x1)))
        .attr('y', Math.min(yScale(y1), yScale(y2)))
        .attr('height', Math.max(3, Math.abs(yScale(y1) - yScale(y2))))
        .attr('rx', ctx.theme.radius)
        .attr('fill', colorOf(row))
        .attr('fill-opacity', layer.opacity ?? 0.45)
      bindTooltip(rect, ctx, () => ({ title: String(row[xField]), lines: [`${yField}: ${formatValue(ctx, y1)}`] }), () => String(row[xField]))
    }
    return
  }

  if (layer.mark === 'tick' && yField) {
    for (const row of ctx.data) {
      const v = toNum(row[yField])
      if (v === null)
        continue
      const cx = xOf(row[xField])
      const cy = yScale(v)
      root.append('line')
        .attr('x1', cx - 7)
        .attr('x2', cx + 7)
        .attr('y1', cy)
        .attr('y2', cy)
        .attr('stroke', colorOf(row))
        .attr('stroke-width', layer.strokeWidth ?? 2)
    }
    return
  }

  if (layer.mark === 'text' && yField) {
    for (const row of ctx.data) {
      const v = toNum(row[yField])
      if (v === null)
        continue
      const txt = layer.label ? String(row[layer.label] ?? '') : compact(ctx, v)
      haloText(root, ctx, xOf(row[xField]), yScale(v) - 9, txt, { anchor: 'middle', size: 10 })
    }
  }
}

export async function drawCustomD3(ctx: DrawContext): Promise<void> {
  if (ctx.data.length === 0)
    return
  const spec = ctx.config.options?.customSpec?.layers?.length ? ctx.config.options.customSpec : defaultSpec(ctx)
  if (spec.geography) {
    await drawGeoCustom(ctx, spec)
    return
  }

  const xField = spec.layers.find(l => l.x)?.x ?? ctx.config.xAxis?.field
  if (!xField)
    return

  const pad = { top: 20, right: 20, bottom: 38, left: 56 }
  const innerW = Math.max(80, ctx.width - pad.left - pad.right)
  const innerH = Math.max(80, ctx.height - pad.top - pad.bottom)

  const xIsNumeric = isNumericColumn(ctx.data, xField) && !spec.layers.some(l => l.mark === 'bar')
  let xOf: (v: unknown) => number
  let bandW = 24
  let xTicks: Array<{ label: string, pos: number }> = []

  if (xIsNumeric) {
    const xVals = ctx.data.flatMap((r) => {
      const a = toNum(r[xField])
      const x2Field = spec.layers.find(l => l.x2)?.x2
      const b = x2Field ? toNum(r[x2Field]) : null
      return [a, b].filter((n): n is number => n !== null)
    })
    const minX = Math.min(...xVals, 0)
    const maxX = Math.max(...xVals, 1)
    const xLin = scaleLinear().domain([minX, maxX]).nice().range([0, innerW])
    xOf = v => xLin(toNum(v) ?? 0)
    xTicks = xLin.ticks(6).map(t => ({ label: compact(ctx, t), pos: xLin(t) }))
  }
  else {
    const cats = [...new Set(ctx.data.map(r => String(r[xField] ?? '')))]
    const xBand = scaleBand<string>().domain(cats).range([0, innerW]).padding(0.24)
    bandW = xBand.bandwidth()
    xOf = v => (xBand(String(v ?? '')) ?? 0) + bandW / 2
    const stride = Math.max(1, Math.ceil(cats.length / Math.max(4, Math.floor(innerW / 64))))
    xTicks = cats.filter((_, i) => i % stride === 0).map(c => ({ label: truncate(c, Math.max(48, bandW * stride + 14), 10), pos: xOf(c) }))
  }

  // Collect all Y values across every layer to share a clean zero-based scale.
  const allY: number[] = []
  for (const layer of spec.layers) {
    if (layer.yValue !== undefined)
      allY.push(layer.yValue)
    const yf = layer.y ?? ctx.config.yAxis?.field
    if (yf) {
      for (const r of ctx.data) {
        const n = toNum(r[yf])
        if (n !== null)
          allY.push(n)
        if (layer.y2) {
          const n2 = toNum(r[layer.y2])
          if (n2 !== null)
            allY.push(n2)
        }
      }
    }
  }
  const startAtZero = (spec.startAtZero ?? ctx.config.options?.startAtZero) !== false
  const rawMinY = allY.length ? Math.min(...allY) : 0
  const rawMaxY = allY.length ? Math.max(...allY) : 1
  const minY = startAtZero && rawMinY >= 0 ? 0 : rawMinY
  const maxY = rawMaxY <= minY ? minY + 1 : rawMaxY * 1.08
  const yScale = scaleLinear().domain([minY, maxY]).nice().range([innerH, 0])

  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)

  for (const tick of yScale.ticks(5)) {
    const ty = yScale(tick)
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
  for (const xt of xTicks) {
    styleText(root.append('text'), ctx, { mono: true, size: 10 })
      .attr('x', xt.pos)
      .attr('y', innerH + 18)
      .attr('text-anchor', 'middle')
      .text(xt.label)
  }

  const colorMap = resolveColorMap(ctx.data, spec.layers, ctx)
  const plotGroup = applyGlow(ctx, root.append('g'))
  spec.layers.forEach((layer, layerIdx) => {
    drawCartesianLayer({ layer, layerIdx, ctx, root: plotGroup, xOf, bandW, yScale, innerW, innerH, colorMap })
  })

  if (colorMap.size > 0)
    ctx.key = [...colorMap.entries()].slice(0, 8).map(([label, fill]) => ({ label, fill }))
}
