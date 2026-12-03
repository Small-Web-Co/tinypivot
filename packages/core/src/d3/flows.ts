/**
 * Flow & Relationship D3 Renderers:
 * - `sankey`: multi-stage alluvial / Sankey flow diagram with proportional curved ribbons & hover path focus
 * - `network`: deterministic Fruchterman-Reingold force-directed relationship graph sized by weighted degree
 */
import type { NetworkLinkData, NetworkNodeData, SankeyLinkData, SankeyNodeData } from '../chart/d3-data.js'
import type { DrawContext } from './context.js'
import { scaleSqrt } from 'd3-scale'
import { processChartDataForNetwork, processChartDataForSankey } from '../chart/d3-data.js'
import { applyGlow, bindTooltip, compact, formatValue, haloText, seriesFill, styleText, truncate } from './context.js'

// ---------------------------------------------------------------------------
// Sankey / Alluvial Flow
// ---------------------------------------------------------------------------

interface LayoutNode extends SankeyNodeData {
  x0: number
  x1: number
  y0: number
  y1: number
  color: string
  outCursor: number
  inCursor: number
}

interface LayoutLink extends SankeyLinkData {
  src: LayoutNode
  tgt: LayoutNode
  y0: number
  y1: number
  width: number
}

function layoutSankey(
  nodes: SankeyNodeData[],
  links: SankeyLinkData[],
  innerW: number,
  innerH: number,
  ctx: DrawContext,
): { layoutNodes: LayoutNode[], layoutLinks: LayoutLink[] } {
  const stageCount = Math.max(2, Math.max(...nodes.map(n => n.stage)) + 1)
  const nodeW = Math.max(10, Math.min(18, innerW * 0.025))
  const padY = Math.max(6, Math.min(14, innerH * 0.035))

  const byStage = new Map<number, SankeyNodeData[]>()
  for (const n of nodes) {
    const arr = byStage.get(n.stage) ?? []
    arr.push(n)
    byStage.set(n.stage, arr)
  }

  // Sort each stage descending by value; refine middle/right stages by source barycenter to reduce crossings.
  for (const [, list] of byStage)
    list.sort((a, b) => b.value - a.value)

  // Compute common vertical scale so ribbon thickness is consistent across every stage.
  let maxStageHeightUnits = 1
  for (const [, list] of byStage) {
    const sumVal = list.reduce((s, n) => s + n.value, 0)
    const availH = Math.max(24, innerH - Math.max(0, list.length - 1) * padY)
    maxStageHeightUnits = Math.max(maxStageHeightUnits, sumVal / availH)
  }
  const pxPerUnit = 1 / maxStageHeightUnits

  const layoutMap = new Map<string, LayoutNode>()
  const layoutNodes: LayoutNode[] = []
  let colorIdx = 0

  for (let s = 0; s < stageCount; s++) {
    const list = byStage.get(s) ?? []
    if (s > 0) {
      // Order nodes by average vertical position of incoming source nodes.
      list.sort((a, b) => {
        const avgY = (id: string) => {
          const inc = links.filter(l => l.target === id)
          if (inc.length === 0)
            return 0
          let wSum = 0
          let ySum = 0
          for (const l of inc) {
            const src = layoutMap.get(l.source)
            if (src) {
              wSum += l.value
              ySum += ((src.y0 + src.y1) / 2) * l.value
            }
          }
          return wSum > 0 ? ySum / wSum : 0
        }
        return avgY(a.id) - avgY(b.id)
      })
    }

    const totalH = list.reduce((sum, n) => sum + Math.max(4, n.value * pxPerUnit), 0) + Math.max(0, list.length - 1) * padY
    let cursorY = Math.max(0, (innerH - totalH) / 2)
    const x0 = stageCount === 1 ? 0 : (s / (stageCount - 1)) * (innerW - nodeW)

    for (const n of list) {
      const h = Math.max(4, n.value * pxPerUnit)
      const ln: LayoutNode = {
        ...n,
        x0,
        x1: x0 + nodeW,
        y0: cursorY,
        y1: cursorY + h,
        color: seriesFill(ctx, colorIdx++),
        outCursor: cursorY,
        inCursor: cursorY,
      }
      layoutMap.set(n.id, ln)
      layoutNodes.push(ln)
      cursorY += h + padY
    }
  }

  // Sort links by target y then source y so ribbons leave and enter without tangling.
  const orderedLinks = [...links].sort((a, b) => {
    const sa = layoutMap.get(a.source)
    const sb = layoutMap.get(b.source)
    const ta = layoutMap.get(a.target)
    const tb = layoutMap.get(b.target)
    return ((sa?.y0 ?? 0) - (sb?.y0 ?? 0)) || ((ta?.y0 ?? 0) - (tb?.y0 ?? 0))
  })

  const layoutLinks: LayoutLink[] = []
  for (const l of orderedLinks) {
    const src = layoutMap.get(l.source)
    const tgt = layoutMap.get(l.target)
    if (!src || !tgt)
      continue
    const w = Math.max(1.5, l.value * pxPerUnit)
    const y0 = src.outCursor + w / 2
    const y1 = tgt.inCursor + w / 2
    src.outCursor += w
    tgt.inCursor += w
    layoutLinks.push({ ...l, src, tgt, y0, y1, width: w })
  }

  return { layoutNodes, layoutLinks }
}

function sankeyLinkPath(l: LayoutLink): string {
  const x0 = l.src.x1
  const x1 = l.tgt.x0
  const mid = (x0 + x1) / 2
  return `M${x0},${l.y0} C${mid},${l.y0} ${mid},${l.y1} ${x1},${l.y1}`
}

export function drawSankey(ctx: DrawContext): void {
  const sk = processChartDataForSankey(ctx.data, ctx.config)
  if (sk.links.length === 0)
    return

  const sideLabelW = Math.min(130, Math.max(72, ctx.width * 0.16))
  const pad = { top: 14, right: sideLabelW, bottom: 14, left: sideLabelW }
  const innerW = Math.max(120, ctx.width - pad.left - pad.right)
  const innerH = Math.max(90, ctx.height - pad.top - pad.bottom)

  const { layoutNodes, layoutLinks } = layoutSankey(sk.nodes, sk.links, innerW, innerH, ctx)
  const root = ctx.svg.append('g').attr('transform', `translate(${pad.left}, ${pad.top})`)
  const linkGroup = applyGlow(ctx, root.append('g').attr('class', 'vpg-d3-sankey-links'))
  const nodeGroup = root.append('g').attr('class', 'vpg-d3-sankey-nodes')

  const linkMarks = linkGroup.selectAll<SVGPathElement, LayoutLink>('path')
    .data(layoutLinks)
    .join('path')
    .attr('class', 'vpg-d3-mark')
    .attr('d', d => sankeyLinkPath(d))
    .attr('fill', 'none')
    .attr('stroke', d => d.src.color)
    .attr('stroke-width', d => d.width)
    .attr('stroke-opacity', 0.36)

  bindTooltip(
    linkMarks,
    ctx,
    (d) => {
      const pct = sk.totalFlow > 0 ? `${((d.value / sk.totalFlow) * 100).toFixed(1)}%` : '0%'
      return {
        title: `${d.source} → ${d.target}`,
        lines: [`Flow: ${formatValue(ctx, d.value)} (${pct} of total)`],
      }
    },
    d => `${d.source} → ${d.target}`,
  )

  linkMarks
    .on('pointerenter.focus', (_, d) => {
      linkMarks.attr('stroke-opacity', l => (l === d ? 0.78 : 0.12))
    })
    .on('pointerleave.focus', () => {
      linkMarks.attr('stroke-opacity', 0.36)
    })

  const nodeMarks = nodeGroup.selectAll<SVGRectElement, LayoutNode>('rect')
    .data(layoutNodes)
    .join('rect')
    .attr('class', 'vpg-d3-mark')
    .attr('x', d => d.x0)
    .attr('y', d => d.y0)
    .attr('width', d => d.x1 - d.x0)
    .attr('height', d => Math.max(3, d.y1 - d.y0))
    .attr('rx', Math.min(3, ctx.theme.radius))
    .attr('fill', d => d.color)
    .attr('stroke', ctx.theme.surface)
    .attr('stroke-width', 1)

  bindTooltip(
    nodeMarks,
    ctx,
    (d) => {
      const pct = sk.totalFlow > 0 ? `${((d.value / sk.totalFlow) * 100).toFixed(1)}%` : '0%'
      return { title: d.label, lines: [`Total: ${formatValue(ctx, d.value)} (${pct})`] }
    },
    d => d.label,
  )

  nodeMarks
    .on('pointerenter.focus', (_, d) => {
      linkMarks.attr('stroke-opacity', l => (l.source === d.id || l.target === d.id ? 0.72 : 0.1))
    })
    .on('pointerleave.focus', () => {
      linkMarks.attr('stroke-opacity', 0.36)
    })

  const maxStage = Math.max(...layoutNodes.map(n => n.stage))
  const labels = root.append('g').attr('class', 'vpg-d3-sankey-labels')
  for (const n of layoutNodes) {
    const midY = (n.y0 + n.y1) / 2
    const labelStr = `${truncate(n.label, sideLabelW - 34, 10.5)} ${compact(ctx, n.value)}`
    if (n.stage === 0) {
      styleText(labels.append('text'), ctx, { size: 10.5, color: ctx.theme.ink, weight: 600 })
        .attr('x', n.x0 - 8)
        .attr('y', midY + 3.5)
        .attr('text-anchor', 'end')
        .text(labelStr)
    }
    else if (n.stage === maxStage) {
      styleText(labels.append('text'), ctx, { size: 10.5, color: ctx.theme.ink, weight: 600 })
        .attr('x', n.x1 + 8)
        .attr('y', midY + 3.5)
        .attr('text-anchor', 'start')
        .text(labelStr)
    }
    else {
      haloText(labels, ctx, (n.x0 + n.x1) / 2, n.y0 - 6, labelStr, { anchor: 'middle', size: 10, weight: 600 })
    }
  }

  ctx.key = layoutNodes
    .filter(n => n.stage === 0)
    .slice(0, 16)
    .map(n => ({ label: n.label, fill: n.color }))
}

// ---------------------------------------------------------------------------
// Force-Directed Network Graph (deterministic synchronous Fruchterman-Reingold)
// ---------------------------------------------------------------------------

interface SimNode extends NetworkNodeData {
  x: number
  y: number
  r: number
  color: string
}

function layoutForceNetwork(
  nodes: NetworkNodeData[],
  links: NetworkLinkData[],
  width: number,
  height: number,
  ctx: DrawContext,
): SimNode[] {
  const maxW = Math.max(1e-9, ...nodes.map(n => n.weight))
  const rScale = scaleSqrt().domain([0, maxW]).range([6, Math.min(22, Math.min(width, height) * 0.055)])
  const cx = width / 2
  const cy = height / 2
  const initR = Math.min(width, height) * 0.34

  const simNodes: SimNode[] = nodes.map((n, i) => {
    const angle = (2 * Math.PI * i) / Math.max(1, nodes.length) - Math.PI / 2
    return {
      ...n,
      x: cx + Math.cos(angle) * initR * (i === 0 ? 0.15 : 1),
      y: cy + Math.sin(angle) * initR * (i === 0 ? 0.15 : 1),
      r: rScale(n.weight),
      color: seriesFill(ctx, n.group),
    }
  })

  const area = Math.max(1000, width * height)
  const k = Math.sqrt(area / Math.max(1, simNodes.length)) * 0.62
  const iterations = 90
  const margin = 32

  for (let iter = 0; iter < iterations; iter++) {
    const temp = Math.max(1.5, (1 - iter / iterations) * Math.min(width, height) * 0.12)
    const dispX = new Float64Array(simNodes.length)
    const dispY = new Float64Array(simNodes.length)

    // Repulsion between all pairs
    for (let i = 0; i < simNodes.length; i++) {
      for (let j = i + 1; j < simNodes.length; j++) {
        const dx = simNodes[i].x - simNodes[j].x
        const dy = simNodes[i].y - simNodes[j].y
        const dist = Math.max(1, Math.hypot(dx, dy))
        const force = (k * k) / dist
        const fx = (dx / dist) * force
        const fy = (dy / dist) * force
        dispX[i] += fx
        dispY[i] += fy
        dispX[j] -= fx
        dispY[j] -= fy
      }
    }

    // Attraction along edges
    const idxById = new Map(simNodes.map((n, idx) => [n.id, idx]))
    for (const l of links) {
      const u = idxById.get(l.source)
      const v = idxById.get(l.target)
      if (u === undefined || v === undefined)
        continue
      const dx = simNodes[u].x - simNodes[v].x
      const dy = simNodes[u].y - simNodes[v].y
      const dist = Math.max(1, Math.hypot(dx, dy))
      const force = (dist * dist) / k
      const fx = (dx / dist) * force * 0.7
      const fy = (dy / dist) * force * 0.7
      dispX[u] -= fx
      dispY[u] -= fy
      dispX[v] += fx
      dispY[v] += fy
    }

    // Gentle gravity toward center so disconnected clusters stay nicely framed
    for (let i = 0; i < simNodes.length; i++) {
      dispX[i] += (cx - simNodes[i].x) * 0.08
      dispY[i] += (cy - simNodes[i].y) * 0.08
      const d = Math.max(1e-6, Math.hypot(dispX[i], dispY[i]))
      const step = Math.min(d, temp)
      simNodes[i].x = Math.max(margin + simNodes[i].r, Math.min(width - margin - simNodes[i].r, simNodes[i].x + (dispX[i] / d) * step))
      simNodes[i].y = Math.max(margin + simNodes[i].r, Math.min(height - margin - simNodes[i].r, simNodes[i].y + (dispY[i] / d) * step))
    }
  }

  // Re-fit bounding box gently into viewport
  const xs = simNodes.map(n => n.x)
  const ys = simNodes.map(n => n.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const spanX = Math.max(1, maxX - minX)
  const spanY = Math.max(1, maxY - minY)
  const targetW = Math.max(40, width - margin * 2.4)
  const targetH = Math.max(40, height - margin * 2.2)
  const scale = Math.min(1.15, targetW / spanX, targetH / spanY)
  for (const n of simNodes) {
    n.x = cx + (n.x - (minX + maxX) / 2) * scale
    n.y = cy + (n.y - (minY + maxY) / 2) * scale
  }
  return simNodes
}

export function drawNetwork(ctx: DrawContext): void {
  const net = processChartDataForNetwork(ctx.data, ctx.config)
  if (net.nodes.length === 0)
    return

  const simNodes = layoutForceNetwork(net.nodes, net.links, ctx.width, ctx.height, ctx)
  const nodeMap = new Map(simNodes.map(n => [n.id, n]))
  const maxEdge = Math.max(1e-9, ...net.links.map(l => l.value))
  const edgeWidth = scaleSqrt().domain([0, maxEdge]).range([1.1, 6.5])

  const root = ctx.svg.append('g')
  const edgeGroup = root.append('g').attr('class', 'vpg-d3-net-links')
  const nodeGroup = applyGlow(ctx, root.append('g').attr('class', 'vpg-d3-net-nodes'))

  const edgeMarks = edgeGroup.selectAll<SVGPathElement, NetworkLinkData>('path')
    .data(net.links)
    .join('path')
    .attr('class', 'vpg-d3-mark')
    .attr('fill', 'none')
    .attr('stroke', ctx.theme.muted)
    .attr('stroke-opacity', 0.45)
    .attr('stroke-width', d => edgeWidth(d.value))
    .attr('d', (d) => {
      const a = nodeMap.get(d.source)
      const b = nodeMap.get(d.target)
      if (!a || !b)
        return ''
      const mx = (a.x + b.x) / 2 + (b.y - a.y) * 0.08
      const my = (a.y + b.y) / 2 - (b.x - a.x) * 0.08
      return `M${a.x},${a.y} Q${mx},${my} ${b.x},${b.y}`
    })

  bindTooltip(
    edgeMarks,
    ctx,
    d => ({ title: `${d.source} ↔ ${d.target}`, lines: [`Weight: ${formatValue(ctx, d.value)}`] }),
    d => `${d.source}-${d.target}`,
  )

  const nodeMarks = nodeGroup.selectAll<SVGCircleElement, SimNode>('circle')
    .data(simNodes)
    .join('circle')
    .attr('class', 'vpg-d3-mark')
    .attr('cx', d => d.x)
    .attr('cy', d => d.y)
    .attr('r', d => d.r)
    .attr('fill', d => d.color)
    .attr('fill-opacity', 0.88)
    .attr('stroke', ctx.theme.surface)
    .attr('stroke-width', 1.8)

  bindTooltip(
    nodeMarks,
    ctx,
    d => ({
      title: d.label,
      lines: [`Connections: ${d.degree}`, `Total weight: ${formatValue(ctx, d.weight)}`],
    }),
    d => d.label,
  )

  nodeMarks
    .on('pointerenter.focus', (_, d) => {
      const connected = new Set<string>([d.id])
      for (const l of net.links) {
        if (l.source === d.id)
          connected.add(l.target)
        if (l.target === d.id)
          connected.add(l.source)
      }
      nodeMarks.attr('fill-opacity', n => (connected.has(n.id) ? 0.95 : 0.2))
      edgeMarks.attr('stroke-opacity', l => (l.source === d.id || l.target === d.id ? 0.85 : 0.08))
    })
    .on('pointerleave.focus', () => {
      nodeMarks.attr('fill-opacity', 0.88)
      edgeMarks.attr('stroke-opacity', 0.45)
    })

  const labelGroup = root.append('g').attr('class', 'vpg-d3-net-labels')
  for (const n of simNodes) {
    haloText(labelGroup, ctx, n.x, n.y - n.r - 6, truncate(n.label, 110, 10), {
      anchor: 'middle',
      size: 10,
      weight: n.degree >= 3 ? 600 : 400,
    })
  }

  ctx.key = simNodes.slice(0, 16).map(n => ({ label: n.label, fill: n.color }))
}
