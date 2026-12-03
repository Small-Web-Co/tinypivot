/**
 * Unlimited Declarative Layered D3 Grammar (`type: 'custom'`).
 *
 * Safely renders any combination of layers (`bar`, `line`, `area`, `point`, `rule`, `rect`,
 * `tick`, `text`, `spike`) on shared scales (starting at 0 by default) with:
 * - Dual Y-axes (`yAxis: 'left' | 'right'`) for volume + share % combos
 * - Built-in statistical transforms (`bin` histogram, `density` KDE, `movingAvg`, `cumulative`)
 * - Stacking & 100% normalization (`stack: 'zero' | 'normalize'`)
 * - Shaded reference bands (`mark: 'rect'` with `yValue`/`yValue2` or `xValue`/`xValue2`)
 * - Directional trajectory arrows (`arrow: true` on connected scatterplots)
 * - Small-multiples faceting (`spec.facet`) and US/World geographic basemaps (`spec.geography`)
 *
 * Zero `eval` in the host window, 100% CSP-safe, fully themed across all 13 TinyPivot themes.
 */
import type { Feature, FeatureCollection } from 'geojson'
import type { CustomD3Layer, CustomD3Spec } from '../types/index.js'
import type { DrawContext, Group } from './context.js'
import { geoEqualEarth, geoIdentity, geoPath } from 'd3-geo'
import { scaleBand, scaleLinear, scaleSqrt } from 'd3-scale'
import { curveMonotoneX, area as d3Area, line as d3Line } from 'd3-shape'
import { mesh } from 'topojson-client'
import { detectGeography, matchRegions, regionDisplayName } from '../chart/geo.js'
import { loadMapShapes } from './choropleth.js'
import { applyGlow, bindTooltip, compact, formatValue, haloText, seriesFill, styleText, TRANSITION_MS, truncate } from './context.js'
import { drawSmallMultiples } from './small-multiples.js'

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v))
    return v
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(/[$,€£¥%\s]/g, ''))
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

interface PreparedLayer {
  layer: CustomD3Layer
  rows: Record<string, unknown>[]
  xField?: string
  yField?: string
  forceNumericX?: boolean
}

function binValues(values: number[], binCount?: number): Record<string, unknown>[] {
  if (values.length === 0)
    return []
  const minV = Math.min(...values)
  const maxV = Math.max(...values)
  const k = Math.max(3, Math.min(30, binCount ?? Math.ceil(Math.log2(values.length) + 1)))
  const span = maxV > minV ? maxV - minV : 1
  const step = span / k
  const counts = Array.from<number>({ length: k }).fill(0)
  for (const v of values) {
    const idx = Math.min(k - 1, Math.max(0, Math.floor((v - minV) / step)))
    counts[idx]++
  }
  return counts.map((count, i) => {
    const lo = minV + i * step
    const hi = lo + step
    return { __bin: `${lo.toFixed(1)}–${hi.toFixed(1)}`, __mid: (lo + hi) / 2, __count: count }
  })
}

function densityCurve(values: number[]): Record<string, unknown>[] {
  if (values.length < 2)
    return []
  const minV = Math.min(...values)
  const maxV = Math.max(...values)
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length
  const sd = Math.sqrt(variance) || 1
  const bw = Math.max(1e-6, 1.06 * sd * (values.length ** -0.2))
  const pad = bw * 1.5
  const lo = minV - pad
  const hi = maxV + pad
  const steps = 40
  const out: Record<string, unknown>[] = []
  const norm = 1 / (values.length * bw * Math.sqrt(2 * Math.PI))
  for (let i = 0; i <= steps; i++) {
    const x = lo + ((hi - lo) * i) / steps
    let sum = 0
    for (const v of values) {
      const z = (x - v) / bw
      sum += Math.exp(-0.5 * z * z)
    }
    out.push({ __x: Number(x.toFixed(3)), __density: sum * norm })
  }
  return out
}

function prepareLayer(layer: CustomD3Layer, data: Record<string, unknown>[], ctx: DrawContext): PreparedLayer {
  const xField = layer.x ?? ctx.config.xAxis?.field
  const yField = layer.y ?? ctx.config.yAxis?.field

  if (layer.transform === 'bin') {
    const col = layer.x ?? layer.y ?? ctx.config.yAxis?.field ?? ctx.config.xAxis?.field
    const vals = col ? data.map(r => toNum(r[col])).filter((n): n is number => n !== null) : []
    return { layer, rows: binValues(vals, layer.bins), xField: '__bin', yField: '__count' }
  }

  if (layer.transform === 'density') {
    const col = layer.x ?? layer.y ?? ctx.config.yAxis?.field ?? ctx.config.xAxis?.field
    const vals = col ? data.map(r => toNum(r[col])).filter((n): n is number => n !== null) : []
    return { layer, rows: densityCurve(vals), xField: '__x', yField: '__density', forceNumericX: true }
  }

  if (layer.transform === 'movingAvg' && xField && yField) {
    const w = Math.max(2, layer.window ?? 3)
    const vals = data.map(r => toNum(r[yField]))
    const rows = data.map((r, i) => {
      const slice = vals.slice(Math.max(0, i - w + 1), i + 1).filter((n): n is number => n !== null)
      const avg = slice.length ? slice.reduce((a, b) => a + b, 0) / slice.length : null
      return { ...r, __ma: avg }
    })
    return { layer, rows, xField, yField: '__ma' }
  }

  if (layer.transform === 'cumulative' && xField && yField) {
    let run = 0
    const rows = data.map((r) => {
      const v = toNum(r[yField]) ?? 0
      run += v
      return { ...r, __cum: run }
    })
    return { layer, rows, xField, yField: '__cum' }
  }

  return { layer, rows: data, xField, yField }
}

function resolveColorMap(prepared: PreparedLayer[], ctx: DrawContext): Map<string, string> {
  const map = new Map<string, string>()
  let idx = 0
  for (const p of prepared) {
    if (!p.layer.color)
      continue
    for (const row of p.rows) {
      const key = String(row[p.layer.color] ?? '')
      if (key && !map.has(key))
        map.set(key, seriesFill(ctx, idx++))
    }
  }
  return map
}

async function drawGeoCustom(ctx: DrawContext, spec: CustomD3Spec): Promise<void> {
  const layers = spec.layers ?? []
  const geoField = spec.geoField ?? ctx.config.xAxis?.field ?? layers.find(l => l.x)?.x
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

  const prepared = layers.map(l => ({ layer: l, rows: ctx.data }))
  const colorMap = resolveColorMap(prepared, ctx)
  const overlay = applyGlow(ctx, ctx.svg.append('g'))

  layers.forEach((layer, layerIdx) => {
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
    ctx.key = [...colorMap.entries()].slice(0, 16).map(([label, fill]) => ({ label, fill }))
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

function buildYScale(
  prepared: PreparedLayer[],
  side: 'left' | 'right',
  startAtZero: boolean,
  innerH: number,
): ReturnType<typeof scaleLinear<number, number>> {
  const matching = prepared.filter(p => (p.layer.yAxis ?? 'left') === side)
  const hasNormalizedStack = matching.some(p => p.layer.stack === 'normalize')
  if (hasNormalizedStack)
    return scaleLinear().domain([0, 1]).range([innerH, 0])

  const allY: number[] = []
  for (const p of matching) {
    if (p.layer.yValue !== undefined)
      allY.push(p.layer.yValue)
    if (p.layer.yValue2 !== undefined)
      allY.push(p.layer.yValue2)
    if (!p.yField)
      continue
    if (p.layer.stack === 'zero' && p.xField) {
      const totals = new Map<string, number>()
      for (const r of p.rows) {
        const k = String(r[p.xField] ?? '')
        const v = toNum(r[p.yField]) ?? 0
        totals.set(k, (totals.get(k) ?? 0) + Math.max(0, v))
      }
      allY.push(...totals.values())
    }
    else {
      for (const r of p.rows) {
        const n = toNum(r[p.yField])
        if (n !== null)
          allY.push(n)
        if (p.layer.y2) {
          const n2 = toNum(r[p.layer.y2])
          if (n2 !== null)
            allY.push(n2)
        }
      }
    }
  }
  const rawMinY = allY.length ? Math.min(...allY) : 0
  const rawMaxY = allY.length ? Math.max(...allY) : 1
  const minY = startAtZero && rawMinY >= 0 ? 0 : rawMinY
  const maxY = rawMaxY <= minY ? minY + 1 : rawMaxY * 1.08
  return scaleLinear().domain([minY, maxY]).nice().range([innerH, 0])
}

function drawCartesianLayer(params: {
  prep: PreparedLayer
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
  const { prep, layerIdx, ctx, root, xOf, bandW, yScale, innerW, innerH, colorMap } = params
  const { layer, rows, xField, yField } = prep
  const baseColor = seriesFill(ctx, layerIdx)
  const colorOf = (row: Record<string, unknown>): string =>
    (layer.color && colorMap.get(String(row[layer.color] ?? ''))) || baseColor

  // Reference line (`rule`) or shaded reference band (`rect` with constant bounds)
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
        haloText(root, ctx, innerW - 6, ry - 8, `${layer.label}: ${compact(ctx, layer.yValue)}`, { anchor: 'end', size: 10, color: baseColor })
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
      if (layer.label)
        haloText(root, ctx, rx + 6, 14, layer.label, { anchor: 'start', size: 10, color: baseColor })
    }
    return
  }

  if (layer.mark === 'rect' && (layer.yValue !== undefined || layer.xValue !== undefined) && !yField) {
    const x1 = layer.xValue !== undefined ? xOf(layer.xValue) : 0
    const x2 = layer.xValue2 !== undefined ? xOf(layer.xValue2) : innerW
    const y1 = layer.yValue !== undefined ? yScale(layer.yValue) : innerH
    const y2 = layer.yValue2 !== undefined ? yScale(layer.yValue2) : 0
    root.append('rect')
      .attr('class', 'vpg-d3-mark')
      .attr('x', Math.min(x1, x2))
      .attr('width', Math.max(2, Math.abs(x2 - x1)))
      .attr('y', Math.min(y1, y2))
      .attr('height', Math.max(2, Math.abs(y2 - y1)))
      .attr('fill', baseColor)
      .attr('fill-opacity', layer.opacity ?? 0.14)
    if (layer.label)
      haloText(root, ctx, Math.min(x1, x2) + 8, Math.min(y1, y2) + 14, layer.label, { anchor: 'start', size: 10, color: baseColor })
    return
  }

  if (!xField)
    return

  if (layer.mark === 'bar' && yField) {
    const zeroY = yScale(Math.max(yScale.domain()[0], 0))
    const w = Math.max(6, bandW * 0.72)
    const totalsByX = new Map<string, number>()
    if (layer.stack === 'normalize') {
      for (const r of rows) {
        const k = String(r[xField] ?? '')
        totalsByX.set(k, (totalsByX.get(k) ?? 0) + Math.max(0, toNum(r[yField]) ?? 0))
      }
    }
    const cursorByX = new Map<string, number>()
    for (const row of rows) {
      const rawV = toNum(row[yField])
      if (rawV === null)
        continue
      const xk = String(row[xField] ?? '')
      const denom = layer.stack === 'normalize' ? (totalsByX.get(xk) || 1) : 1
      const v = rawV / denom
      const base = layer.stack ? (cursorByX.get(xk) ?? 0) : 0
      const top = base + v
      if (layer.stack)
        cursorByX.set(xk, top)
      const cx = xOf(row[xField])
      const yTop = Math.min(yScale(top), yScale(base))
      const h = Math.max(1, Math.abs(yScale(top) - yScale(base)))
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
      bindTooltip(rect, ctx, () => ({ title: xk, lines: [`${layer.label ?? yField}: ${formatValue(ctx, rawV)}`] }), () => xk)
    }
    return
  }

  if ((layer.mark === 'line' || layer.mark === 'area') && yField) {
    const groups = new Map<string, Record<string, unknown>[]>()
    for (const row of rows) {
      const key = layer.color ? String(row[layer.color] ?? '') : '__single'
      const list = groups.get(key) ?? []
      list.push(row)
      groups.set(key, list)
    }
    for (const [key, gRows] of groups) {
      const pts = gRows
        .map((r) => {
          const y1 = toNum(r[yField])
          const y0 = layer.y2 ? toNum(r[layer.y2]) : Math.max(yScale.domain()[0], 0)
          return y1 === null ? null : { x: xOf(r[xField]), y1: yScale(y1), y0: yScale(y0 ?? 0) }
        })
        .filter((p): p is { x: number, y1: number, y0: number } => p !== null)
      const stroke = (key !== '__single' && colorMap.get(key)) || baseColor
      if (layer.mark === 'area') {
        const gen = d3Area<{ x: number, y1: number, y0: number }>()
          .x(d => d.x)
          .y0(d => d.y0)
          .y1(d => d.y1)
          .curve(curveMonotoneX)
        root.append('path')
          .attr('class', 'vpg-d3-mark')
          .attr('d', gen(pts))
          .attr('fill', stroke)
          .attr('fill-opacity', layer.opacity ?? 0.24)
      }
      else {
        const gen = d3Line<{ x: number, y1: number, y0: number }>().x(d => d.x).y(d => d.y1)
        const pathSel = root.append('path')
          .attr('class', 'vpg-d3-mark')
          .attr('d', gen(pts))
          .attr('fill', 'none')
          .attr('stroke', stroke)
          .attr('stroke-width', layer.strokeWidth ?? 2.2)
          .attr('stroke-dasharray', layer.dashed ? '5 4' : null)
        if (layer.arrow && pts.length >= 2) {
          const markerId = `${ctx.uid}-arrow-${layerIdx}`
          const defs = ctx.svg.select('defs').empty() ? ctx.svg.append('defs') : ctx.svg.select('defs')
          if (defs.select(`#${markerId}`).empty()) {
            defs.append('marker')
              .attr('id', markerId)
              .attr('viewBox', '0 0 10 10')
              .attr('refX', 8)
              .attr('refY', 5)
              .attr('markerWidth', 6)
              .attr('markerHeight', 6)
              .attr('orient', 'auto-start-reverse')
              .append('path')
              .attr('d', 'M 0 1 L 10 5 L 0 9 z')
              .attr('fill', stroke)
          }
          pathSel.attr('marker-end', `url(#${markerId})`)
        }
      }
    }
    return
  }

  if (layer.mark === 'point' && yField) {
    const sizes = layer.size ? rows.map(r => toNum(r[layer.size!]) ?? 1) : []
    const rScale = sizes.length > 0 ? scaleSqrt().domain([0, Math.max(1e-9, ...sizes)]).range([3.5, 16]) : null
    for (const row of rows) {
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
        .attr('fill-opacity', layer.opacity ?? 0.8)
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
    for (const row of rows) {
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
    for (const row of rows) {
      const v = toNum(row[yField])
      if (v === null)
        continue
      const cx = xOf(row[xField])
      const cy = yScale(v)
      root.append('line')
        .attr('class', 'vpg-d3-mark')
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
    for (const row of rows) {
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
  if (spec.facet) {
    drawSmallMultiples(ctx)
    return
  }
  if (spec.geography) {
    await drawGeoCustom(ctx, spec)
    return
  }

  const layers = spec.layers ?? []
  const prepared = layers.map(l => prepareLayer(l, ctx.data, ctx))
  const firstWithX = prepared.find(p => p.xField)
  if (!firstWithX || !firstWithX.xField)
    return

  const hasRightAxis = prepared.some(p => p.layer.yAxis === 'right')
  const pad = { top: hasRightAxis && spec.rightYTitle ? 26 : 20, right: hasRightAxis ? 58 : 24, bottom: 38, left: 56 }
  const innerW = Math.max(80, ctx.width - pad.left - pad.right)
  const innerH = Math.max(80, ctx.height - pad.top - pad.bottom)

  const xField = firstWithX.xField
  const xSourceRows = firstWithX.rows
  const xIsNumeric = Boolean(firstWithX.forceNumericX)
    || (isNumericColumn(xSourceRows, xField) && !prepared.some(p => p.layer.mark === 'bar'))
  let xOf: (v: unknown) => number
  let bandW = 24
  let xTicks: Array<{ label: string, pos: number }> = []

  if (xIsNumeric) {
    const xVals = xSourceRows.flatMap((r) => {
      const a = toNum(r[xField])
      const x2Field = layers.find(l => l.x2)?.x2
      const b = x2Field ? toNum(r[x2Field]) : null
      return [a, b].filter((n): n is number => n !== null)
    })
    const minX = xVals.length ? Math.min(...xVals) : 0
    const maxX = xVals.length ? Math.max(...xVals) : 1
    const startXAtZero = minX >= 0 && !prepared.some(p => p.layer.transform === 'density')
    const xLin = scaleLinear().domain([startXAtZero ? 0 : minX, maxX <= minX ? minX + 1 : maxX]).nice().range([0, innerW])
    xOf = v => xLin(toNum(v) ?? 0)
    xTicks = xLin.ticks(6).map(t => ({ label: compact(ctx, t), pos: xLin(t) }))
  }
  else {
    const cats = [...new Set(xSourceRows.map(r => String(r[xField] ?? '')))]
    const xBand = scaleBand<string>().domain(cats).range([0, innerW]).padding(0.24)
    bandW = xBand.bandwidth()
    xOf = v => (xBand(String(v ?? '')) ?? 0) + bandW / 2
    const stride = Math.max(1, Math.ceil(cats.length / Math.max(4, Math.floor(innerW / 72))))
    const maxTickW = Math.max(28, xBand.step() * stride - 8)
    xTicks = cats.filter((_, i) => i % stride === 0).map(c => ({ label: truncate(c, maxTickW, 10), pos: xOf(c) }))
  }

  const startAtZero = (spec.startAtZero ?? ctx.config.options?.startAtZero) !== false
  const yScaleLeft = buildYScale(prepared, 'left', startAtZero, innerH)
  const yScaleRight = hasRightAxis ? buildYScale(prepared, 'right', startAtZero, innerH) : null

  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)
  const leftNormalized = prepared.some(p => (p.layer.yAxis ?? 'left') === 'left' && p.layer.stack === 'normalize')
  const rightNormalized = prepared.some(p => p.layer.yAxis === 'right' && p.layer.stack === 'normalize')

  for (const tick of yScaleLeft.ticks(5)) {
    const ty = yScaleLeft(tick)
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
      .text(leftNormalized ? `${Math.round(tick * 100)}%` : compact(ctx, tick))
  }

  if (yScaleRight) {
    const rightLayerIdx = prepared.findIndex(p => p.layer.yAxis === 'right')
    const rightColor = seriesFill(ctx, Math.max(1, rightLayerIdx))
    for (const tick of yScaleRight.ticks(5)) {
      const ty = yScaleRight(tick)
      styleText(root.append('text'), ctx, { mono: true, size: 10, color: rightColor })
        .attr('x', innerW + 8)
        .attr('y', ty + 3)
        .attr('text-anchor', 'start')
        .text(rightNormalized ? `${Math.round(tick * 100)}%` : compact(ctx, tick))
    }
    if (spec.rightYTitle) {
      styleText(root.append('text'), ctx, { size: 9.5, color: rightColor, weight: 600 })
        .attr('x', innerW + 8)
        .attr('y', -12)
        .attr('text-anchor', 'start')
        .text(truncate(spec.rightYTitle, 52, 9.5))
    }
  }

  for (const xt of xTicks) {
    styleText(root.append('text'), ctx, { mono: true, size: 10 })
      .attr('x', xt.pos)
      .attr('y', innerH + 18)
      .attr('text-anchor', 'middle')
      .text(xt.label)
  }

  const colorMap = resolveColorMap(prepared, ctx)
  const plotGroup = applyGlow(ctx, root.append('g'))
  prepared.forEach((prep, layerIdx) => {
    const yScale = prep.layer.yAxis === 'right' && yScaleRight ? yScaleRight : yScaleLeft
    drawCartesianLayer({ prep, layerIdx, ctx, root: plotGroup, xOf, bandW, yScale, innerW, innerH, colorMap })
  })

  if (colorMap.size > 0) {
    ctx.key = [...colorMap.entries()].slice(0, 16).map(([label, fill]) => ({ label, fill }))
  }
  else {
    const namedLayers = prepared
      .map((p, idx) => ({ label: p.layer.label, fill: seriesFill(ctx, idx) }))
      .filter((k): k is { label: string, fill: string } => Boolean(k.label))
    if (namedLayers.length > 1)
      ctx.key = namedLayers.slice(0, 16)
  }
}
