/**
 * Geographic overlay charts built on TinyPivot's bundled TopoJSON maps (`us-atlas` & `world-atlas`):
 * - `geoSpike`: tapered vertical columns / spikes rising from 0 at each region's centroid (no small-state distortion!)
 * - `geoBubble`: area-proportional bubbles scaled cleanly from 0 (`scaleSqrt`) at each region's centroid.
 */
import type { Feature, FeatureCollection } from 'geojson'
import type { ChoroplethData } from '../chart/d3-data.js'
import type { MatchedRegion } from '../chart/geo.js'
import type { DrawContext } from './context.js'
import { geoEqualEarth, geoIdentity, geoPath } from 'd3-geo'
import { scaleLinear, scaleSqrt } from 'd3-scale'
import { mesh } from 'topojson-client'
import { describeUnmatchedRegions, processChartDataForChoropleth } from '../chart/d3-data.js'
import { mixColor } from '../chart/d3-theme.js'
import { regionDisplayName } from '../chart/geo.js'
import { loadMapShapes } from './choropleth.js'
import { applyGlow, bindTooltip, compact, emphasisFill, formatValue, haloText, isCallout, measureLabel, styleText, TRANSITION_MS } from './context.js'

const LEGEND_HEIGHT = 34
const TOP_SPIKE_HEADROOM = 28

interface PlottedRegion {
  region: MatchedRegion<number>
  x: number
  y: number
}

function buildBasemap(
  ctx: DrawContext,
  data: ChoroplethData,
  shapes: Awaited<ReturnType<typeof loadMapShapes>>,
  topPad: number,
): { plotted: PlottedRegion[], mapHeight: number } {
  const mapHeight = Math.max(80, ctx.height - LEGEND_HEIGHT - topPad)
  const collection: FeatureCollection = { type: 'FeatureCollection', features: shapes.features }
  const projection = data.geography === 'us-states'
    ? geoIdentity().fitExtent([[6, topPad], [ctx.width - 6, topPad + mapHeight]], collection)
    : geoEqualEarth().fitExtent([[6, topPad], [ctx.width - 6, topPad + mapHeight]], collection)
  const path = geoPath(projection)

  const land = ctx.svg.append('g').attr('class', 'vpg-d3-basemap')
  land.selectAll('path')
    .data(shapes.features)
    .join('path')
    .attr('d', d => path(d))
    .attr('fill', ctx.theme.noData)
    .attr('stroke', ctx.theme.surface)
    .attr('stroke-width', 0.6)

  const borders = mesh(shapes.topology, shapes.object, (a, b) => a !== b)
  land.append('path')
    .attr('d', path(borders))
    .attr('fill', 'none')
    .attr('stroke', ctx.theme.grid)
    .attr('stroke-width', 0.7)
    .attr('pointer-events', 'none')

  // Group shapes by matched region and pick the largest polygon's centroid for each region.
  const featuresByLabel = new Map<string, { region: MatchedRegion<number>, features: Feature[] }>()
  shapes.features.forEach((f, i) => {
    const code = shapes.codes[i]
    const region = code ? data.byCode.get(code) : undefined
    if (!region)
      return
    const bucket = featuresByLabel.get(region.label) ?? { region, features: [] }
    bucket.features.push(f)
    featuresByLabel.set(region.label, bucket)
  })

  const plotted: PlottedRegion[] = []
  for (const { region, features } of featuresByLabel.values()) {
    const largest = features.reduce((a, b) => (path.area(b) > path.area(a) ? b : a))
    const [x, y] = path.centroid(largest)
    if (Number.isFinite(x) && Number.isFinite(y))
      plotted.push({ region, x, y })
  }

  return { plotted, mapHeight }
}

function spikePath(x: number, y: number, height: number, halfBase: number): string {
  const topY = y - height
  const tipHalf = Math.max(1.2, halfBase * 0.28)
  return `M${x - halfBase},${y} L${x - tipHalf},${topY} L${x + tipHalf},${topY} L${x + halfBase},${y} Z`
}

function drawSpikeLegend(ctx: DrawContext, maxVal: number, maxH: number): void {
  if (ctx.config.options?.showLegend === false)
    return
  const g = ctx.svg.append('g').attr('transform', `translate(10, ${ctx.height - 8})`)
  const samples = [maxVal * 0.25, maxVal * 0.6, maxVal].filter(v => v > 0)
  let x = 0
  for (const v of samples) {
    const h = Math.max(5, (v / maxVal) * Math.min(22, maxH))
    g.append('path')
      .attr('d', spikePath(x + 6, 0, h, 4.5))
      .attr('fill', ctx.theme.accent)
      .attr('fill-opacity', 0.45)
      .attr('stroke', ctx.theme.accent)
      .attr('stroke-width', 1.1)
    styleText(g.append('text'), ctx, { mono: true, size: 9 })
      .attr('x', x + 15)
      .attr('y', -2)
      .text(compact(ctx, v))
    x += 58
  }
  styleText(g.append('text'), ctx, { size: 10, color: ctx.theme.ink })
    .attr('x', x + 8)
    .attr('y', -2)
    .text(`${measureLabel(ctx.config.yAxis)} (height from 0)`)
}

function drawBubbleLegend(ctx: DrawContext, maxVal: number, radius: (v: number) => number): void {
  if (ctx.config.options?.showLegend === false)
    return
  const g = ctx.svg.append('g').attr('transform', `translate(12, ${ctx.height - 8})`)
  const samples = [maxVal * 0.25, maxVal].filter(v => v > 0)
  let x = 0
  for (const v of samples) {
    const r = Math.min(11, Math.max(3, radius(v) * 0.55))
    g.append('circle')
      .attr('cx', x + r)
      .attr('cy', -r)
      .attr('r', r)
      .attr('fill', ctx.theme.accent)
      .attr('fill-opacity', 0.35)
      .attr('stroke', ctx.theme.accent)
      .attr('stroke-width', 1.2)
    styleText(g.append('text'), ctx, { mono: true, size: 9 })
      .attr('x', x + r * 2 + 5)
      .attr('y', -2)
      .text(compact(ctx, v))
    x += r * 2 + 52
  }
  styleText(g.append('text'), ctx, { size: 10, color: ctx.theme.ink })
    .attr('x', x + 8)
    .attr('y', -2)
    .text(`${measureLabel(ctx.config.yAxis)} (area from 0)`)
}

export async function drawGeoSpike(ctx: DrawContext): Promise<void> {
  const data = processChartDataForChoropleth(ctx.data, ctx.config)
  if (data.regions.length === 0)
    return
  const shapes = await loadMapShapes(data.geography)
  if (ctx.isStale())
    return

  const { plotted, mapHeight } = buildBasemap(ctx, data, shapes, TOP_SPIKE_HEADROOM)
  const positive = plotted.filter(p => p.region.value > 0)
  if (positive.length === 0)
    return

  // Draw northern spikes first so southern spikes sit cleanly in front.
  const ordered = [...positive].sort((a, b) => a.y - b.y)
  const maxVal = Math.max(...ordered.map(p => p.region.value), 1e-9)
  const maxSpikeH = Math.max(36, Math.min(120, mapHeight * 0.36))
  const heightScale = scaleLinear().domain([0, maxVal]).range([5, maxSpikeH])
  const halfBase = Math.max(4, Math.min(7.5, ctx.width / 130))

  const layer = applyGlow(ctx, ctx.svg.append('g').attr('class', 'vpg-d3-spikes'))
  const marks = layer.selectAll('path')
    .data(ordered)
    .join('path')
    .attr('class', 'vpg-d3-mark')
    .attr('fill', d => mixColor(emphasisFill(ctx, d.region.label), ctx.theme.surface, 0.25))
    .attr('fill-opacity', 0.85)
    .attr('stroke', d => emphasisFill(ctx, d.region.label))
    .attr('stroke-width', 1.35)
    .attr('d', d => spikePath(d.x, d.y, ctx.animate ? 2 : heightScale(d.region.value), halfBase))

  if (ctx.animate) {
    marks.transition()
      .duration(TRANSITION_MS)
      .attr('d', d => spikePath(d.x, d.y, heightScale(d.region.value), halfBase))
  }

  // Anchor dot at each centroid so every column feels grounded on its state/country.
  layer.selectAll('circle')
    .data(ordered)
    .join('circle')
    .attr('cx', d => d.x)
    .attr('cy', d => d.y)
    .attr('r', 2)
    .attr('fill', d => emphasisFill(ctx, d.region.label))
    .attr('pointer-events', 'none')

  bindTooltip(
    marks,
    ctx,
    d => ({
      title: regionDisplayName(d.region),
      lines: [`${measureLabel(ctx.config.yAxis)}: ${formatValue(ctx, d.region.value)}`],
    }),
    d => d.region.label,
  )

  const callouts = ctx.svg.append('g').attr('class', 'vpg-d3-callouts')
  for (const item of ordered) {
    if (!isCallout(ctx, item.region.label))
      continue
    const h = heightScale(item.region.value)
    haloText(callouts, ctx, item.x, item.y - h - 9, `${regionDisplayName(item.region)} ${compact(ctx, item.region.value)}`, {
      anchor: 'middle',
      size: 10.5,
      weight: 600,
    })
  }

  drawSpikeLegend(ctx, maxVal, maxSpikeH)
  const note = describeUnmatchedRegions(data)
  if (note)
    ctx.notes.push(note)
}

export async function drawGeoBubble(ctx: DrawContext): Promise<void> {
  const data = processChartDataForChoropleth(ctx.data, ctx.config)
  if (data.regions.length === 0)
    return
  const shapes = await loadMapShapes(data.geography)
  if (ctx.isStale())
    return

  const { plotted, mapHeight } = buildBasemap(ctx, data, shapes, 8)
  const positive = plotted.filter(p => p.region.value > 0)
  if (positive.length === 0)
    return

  // Largest bubbles behind smaller ones so every bubble stays hoverable.
  const ordered = [...positive].sort((a, b) => b.region.value - a.region.value)
  const maxVal = Math.max(...ordered.map(p => p.region.value), 1e-9)
  const maxR = Math.max(14, Math.min(34, Math.min(ctx.width, mapHeight) * 0.09))
  const radius = scaleSqrt().domain([0, maxVal]).range([3.5, maxR])

  const layer = applyGlow(ctx, ctx.svg.append('g').attr('class', 'vpg-d3-bubbles'))
  const marks = layer.selectAll('circle')
    .data(ordered)
    .join('circle')
    .attr('class', 'vpg-d3-mark')
    .attr('cx', d => d.x)
    .attr('cy', d => d.y)
    .attr('r', d => (ctx.animate ? 0 : radius(d.region.value)))
    .attr('fill', d => emphasisFill(ctx, d.region.label))
    .attr('fill-opacity', 0.45)
    .attr('stroke', d => emphasisFill(ctx, d.region.label))
    .attr('stroke-width', 1.6)

  if (ctx.animate) {
    marks.transition()
      .duration(TRANSITION_MS)
      .attr('r', d => radius(d.region.value))
  }

  bindTooltip(
    marks,
    ctx,
    d => ({
      title: regionDisplayName(d.region),
      lines: [`${measureLabel(ctx.config.yAxis)}: ${formatValue(ctx, d.region.value)}`],
    }),
    d => d.region.label,
  )

  const callouts = ctx.svg.append('g').attr('class', 'vpg-d3-callouts')
  for (const item of ordered) {
    if (!isCallout(ctx, item.region.label))
      continue
    const r = radius(item.region.value)
    haloText(callouts, ctx, item.x, item.y - r - 8, `${regionDisplayName(item.region)} ${compact(ctx, item.region.value)}`, {
      anchor: 'middle',
      size: 10.5,
      weight: 600,
    })
  }

  drawBubbleLegend(ctx, maxVal, radius)
  const note = describeUnmatchedRegions(data)
  if (note)
    ctx.notes.push(note)
}
