/**
 * The signature visuals an infographic is built around, each made for one question:
 *
 *   why    which groups drove the change?   tapered arrows from before to after
 *   leak   where do people drop out?        a stream that narrows, with the lost ones peeling off
 *   dots   how big is the share, really?    100 dots
 *   swarm  who stands out?                  one dot per row, the outliers named
 *
 * Each draws into its own SVG at the page's real width, so text stays readable on a phone.
 */
import type { D3ChartTheme } from '../chart/d3-theme.js'
import type { Tooltip } from '../d3/context.js'
import type { Row } from './facts.js'
import type { LeakStep } from './spec.js'
import { scaleLinear } from 'd3-scale'
import { select } from 'd3-selection'
import { area, curveBumpY } from 'd3-shape'
import { mixColor } from '../chart/d3-theme.js'
import { parseNumericCell } from '../chart/index.js'
import { formatPeriodLabel } from '../chart/period.js'
import { textWidth, truncate } from '../d3/context.js'
import { formatFact, formatShare, groupChanges, totalsBy } from './facts.js'
import { biggestLeak, leakSteps } from './spec.js'

export interface VisualContext {
  theme: D3ChartTheme
  rows: Row[]
  width: number
  tooltip: Tooltip
  /** Things the visual left out, for the footnote */
  notes: string[]
  /** The height the page can spare when it has to fit one view; rows move closer together to use it */
  room?: number
}

type Layer = ReturnType<typeof createSvg>

const NARROW = 520

/** An even share of the room for each row, no tighter than it can be read and no looser than designed. */
function within(room: number, count: number, tightest: number, designed: number): number {
  return Math.min(designed, Math.max(tightest, Math.floor(room / count)))
}

function createSvg(host: HTMLElement, { width }: VisualContext, height: number, label: string) {
  const svg = select(host).append('svg').attr('viewBox', `0 0 ${width} ${height}`).attr('width', width).attr('height', height).attr('role', 'img').attr('aria-label', label).attr('style', 'display:block;overflow:visible')
  return svg
}

interface TextOptions {
  size?: number
  weight?: number
  color?: string
  anchor?: 'start' | 'middle' | 'end'
  font?: string
  halo?: boolean
}

function write(layer: Layer, ctx: VisualContext, x: number, y: number, text: string, options: TextOptions = {}): void {
  const node = layer.append('text')
    .attr('x', x)
    .attr('y', y)
    .attr('dominant-baseline', 'central')
    .attr('text-anchor', options.anchor ?? 'start')
    .attr('font-family', options.font ?? ctx.theme.fontLabel)
    .attr('font-size', options.size ?? 12)
    .attr('font-weight', options.weight ?? 400)
    .attr('fill', options.color ?? ctx.theme.ink)
    .attr('pointer-events', 'none')
    .text(text)
  if (options.halo) {
    node.attr('stroke', ctx.theme.surface)
      .attr('stroke-width', 4)
      .attr('stroke-linejoin', 'round')
      .attr('paint-order', 'stroke')
  }
}

/** The colour that carries the story, and the quiet one for everything else. 1-bit looks use ink and paper. */
function tones({ theme }: VisualContext): { loud: string, quiet: string, stroke: string } {
  if (theme.fillMode === 'pattern')
    return { loud: theme.ink, quiet: theme.surface, stroke: theme.ink }
  return { loud: theme.accent, quiet: theme.quiet[2], stroke: 'none' }
}

function hover(selection: { on: (type: string, listener: (event: PointerEvent) => void) => unknown }, ctx: VisualContext, title: string, lines: string[]): void {
  selection.on('pointermove', event => ctx.tooltip.show(event, title, lines))
  selection.on('pointerleave', () => ctx.tooltip.hide())
}

const MAX_ARROWS = 12

/** Arrows from the first period to the last, biggest fall on top (biggest rise, when the total rose). */
export function drawWhy(host: HTMLElement, ctx: VisualContext, spec: { by: string, y: string, over: string, from?: string, to?: string }): void {
  const { rows, width, theme } = ctx
  const { from, to, groups: all } = groupChanges(rows, spec.by, spec.y, spec.over, spec.from, spec.to)
  const total = all.reduce((sum, group) => sum + group.diff, 0)
  const ordered = total < 0 ? all : [...all].reverse()
  // Both ends of the list matter: the drivers, and whatever pushed back.
  const groups = ordered.length <= MAX_ARROWS ? ordered : [...ordered].sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, MAX_ARROWS).sort((a, b) => ordered.indexOf(a) - ordered.indexOf(b))
  if (groups.length < all.length)
    ctx.notes.push(`Shows the ${MAX_ARROWS} biggest movers of ${all.length}.`)
  const narrow = width < NARROW
  const top = 30
  const rowHeight = narrow ? within((ctx.room ?? Infinity) - top - 6, groups.length, 54, 62) : 46
  const height = top + groups.length * rowHeight + 6
  const svg = createSvg(host, ctx, height, `How each ${spec.by} moved from ${from} to ${to}`)
  const { loud, quiet, stroke } = tones(ctx)
  const longest = Math.max(...groups.map(group => textWidth(group.name, 14)))
  const left = narrow ? 0 : Math.min(width * 0.24, longest + 16)
  const right = width - 92
  const values = groups.flatMap(group => [group.before, group.after])
  const [low, high] = [Math.min(...values), Math.max(...values)]
  // Position, not length, carries the value here, so the scale need not start at zero.
  const pad = (high - low || Math.abs(high) || 1) * 0.12
  const x = scaleLinear().domain([low - pad, high + pad]).range([left + 34, right - 40])
  write(svg, ctx, width, 10, 'Change', { size: 11, color: theme.muted, anchor: 'end' })

  groups.forEach((group, i) => {
    const y = top + i * rowHeight + (narrow ? rowHeight - 24 : rowHeight / 2)
    const lit = i === 0 && total !== 0
    const color = lit ? loud : quiet
    const [a, b] = [x(group.before), x(group.after)]
    const direction = Math.sign(b - a) || 1
    svg.append('line').attr('x1', left).attr('x2', width).attr('y1', top + i * rowHeight).attr('y2', top + i * rowHeight).attr('stroke', theme.grid)
    write(svg, ctx, 0, narrow ? top + i * rowHeight + 15 : y, truncate(group.name, narrow ? width - 100 : left - 6, 14), { size: 14, weight: lit ? 700 : 500 })
    const long = Math.abs(b - a)
    const head = Math.min(13, long)
    const tail = b - direction * head
    const mark = svg.append('path')
      .attr('d', long < 2
        ? `M${a - 4},${y}a4,4 0 1,0 8,0a4,4 0 1,0 -8,0`
        : `M${a},${y - 1.5}L${tail},${y - 5}L${tail},${y - 11}L${b},${y}L${tail},${y + 11}L${tail},${y + 5}L${a},${y + 1.5}Z`)
      .attr('fill', color)
      .attr('stroke', stroke)
      .attr('stroke-linejoin', 'round')
    const [before, after] = [formatFact(rows, spec.y, group.before), formatFact(rows, spec.y, group.after)]
    hover(mark, ctx, group.name, [`${formatPeriodLabel(from)}: ${before}`, `${formatPeriodLabel(to)}: ${after}`])
    write(svg, ctx, a - direction * 8, y, before, { size: 12, color: theme.muted, anchor: direction > 0 ? 'end' : 'start', halo: true })
    write(svg, ctx, b + direction * 8, y, after, { size: 12, weight: 600, anchor: direction > 0 ? 'start' : 'end', halo: true })
    const diff = group.diff === 0 ? '0' : `${group.diff > 0 ? '+' : '−'}${formatFact(rows, spec.y, Math.abs(group.diff))}`
    write(svg, ctx, width, y, diff, { size: lit ? 18 : 14, weight: 700, color: lit && theme.fillMode !== 'pattern' ? loud : theme.ink, anchor: 'end' })
    if (i === 0) {
      write(svg, ctx, a, 10, formatPeriodLabel(from), { size: 11, color: theme.muted, anchor: direction > 0 ? 'end' : 'start' })
      write(svg, ctx, b, 10, formatPeriodLabel(to), { size: 11, color: theme.muted, anchor: direction > 0 ? 'start' : 'end' })
    }
  })
}

/** A stream falling through the steps; what is lost at each peels off to the right. */
export function drawLeak(host: HTMLElement, ctx: VisualContext, spec: { step: string, y: string }): void {
  const { rows, width, theme } = ctx
  const steps: LeakStep[] = leakSteps(rows, spec.step, spec.y)
  const worst = biggestLeak(steps)
  const max = Math.max(...steps.map(step => step.value), 1)
  if (steps.some((step, i) => i > 0 && step.value > steps[i - 1].value))
    ctx.notes.push('Some steps count more than the step before, so the stream widens there.')
  const narrow = width < NARROW
  const bar = 26
  const gap = within((ctx.room ?? Infinity) - steps.length * bar - 8, steps.length - 1, 46, narrow ? 92 : 84)
  const height = steps.length * bar + (steps.length - 1) * gap + 8
  const svg = createSvg(host, ctx, height, `How many reached each ${spec.step}`)
  const { loud, stroke } = tones(ctx)
  const pattern = theme.fillMode === 'pattern'
  const water = pattern ? theme.surface : mixColor(theme.surface, theme.ink, 0.16)
  const solid = pattern ? theme.ink : mixColor(theme.surface, theme.ink, 0.62)
  const longest = Math.max(...steps.map(step => Math.max(textWidth(step.name, 14), 90)))
  const left = narrow ? 0 : Math.min(width * 0.3, longest + 16)
  const full = (width - left) * (narrow ? 0.62 : 0.6)
  const w = (value: number): number => Math.max(value > 0 ? 2 : 0, (value / max) * full)

  steps.forEach((step, i) => {
    const y = i * (bar + gap)
    if (i > 0) {
      const previous = steps[i - 1]
      const start = y - gap
      const kept = Math.min(w(step.value), w(previous.value))
      const band = area<[number, number, number]>().x0(d => d[0]).x1(d => d[1]).y(d => d[2]).curve(curveBumpY)
      svg.append('path')
        .attr('d', band([[left, left + kept, start], [left, left + w(step.value), y]]))
        .attr('fill', water)
        .attr('stroke', stroke)
      if (step.lost > 0) {
        const lit = i === worst
        const lost = w(previous.value) - kept
        const bend = start + gap * 0.62
        const out = left + full + (narrow ? 14 : 72)
        // The lost part turns away and thins out, so it reads as leaving rather than as another step.
        const peel = `M${left + kept},${start}L${left + kept + lost},${start}C${left + kept + lost},${start + gap * 0.32} ${Math.max(out - 30, left + kept + lost)},${bend - Math.min(13, lost / 2 + 2)} ${out},${bend - Math.min(9, lost / 3 + 1)}L${out},${bend + Math.min(9, lost / 3 + 1)}C${left + kept + lost * 0.4},${bend + Math.min(13, lost / 2 + 2)} ${left + kept},${start + gap * 0.5} ${left + kept},${start}Z`
        const mark = svg.append('path')
          .attr('d', peel)
          .attr('fill', lit ? loud : pattern ? theme.surface : theme.quiet[1])
          .attr('stroke', stroke)
          .attr('opacity', lit || pattern ? 1 : 0.7)
        const lostText = formatFact(rows, spec.y, step.lost)
        hover(mark, ctx, `${previous.name} to ${step.name}`, [`${lostText} left (${formatShare(step.lostShare)})`])
        write(svg, ctx, out + 8, bend - 8, `−${formatShare(step.lostShare)}`, { size: lit ? 22 : 15, weight: 700, color: lit && !pattern ? loud : theme.ink, halo: true })
        write(svg, ctx, out + 8, bend + (lit ? 13 : 9), `${lostText} left`, { size: 12, color: theme.muted, halo: true })
      }
    }
    svg.append('rect').attr('x', left).attr('y', y).attr('width', w(step.value)).attr('height', bar).attr('fill', solid)
    const share = steps[0].value > 0 ? formatShare(step.value / steps[0].value) : ''
    const count = formatFact(rows, spec.y, step.value)
    const inside = w(step.value) > textWidth(count, 13) + 16
    if (narrow) {
      const label = `${step.name}  ${inside ? '' : count}`.trim()
      const room = w(step.value) > textWidth(label, 13) + textWidth(count, 13) + 24
      if (inside)
        write(svg, ctx, left + 8, y + bar / 2, room ? `${step.name}  ${count}` : count, { size: 13, weight: 600, color: theme.surface })
      if (!room)
        write(svg, ctx, left + w(step.value) + 8, y + bar / 2, truncate(inside ? step.name : label, width - w(step.value) - 10, 13), { size: 13, weight: 600, halo: true })
      return
    }
    write(svg, ctx, 0, y + bar / 2, truncate(step.name, left - 8, 14), { size: 14, weight: 600 })
    if (i > 0)
      write(svg, ctx, 0, y + bar / 2 + 18, `${share} of the start`, { size: 11, color: theme.muted })
    write(svg, ctx, inside ? left + 10 : left + w(step.value) + 8, y + bar / 2, count, { size: 13, weight: 600, color: inside ? theme.surface : theme.ink })
  })
}

const DOTS = 100

/** Whole dots per group that add up to exactly 100, giving the spare ones to the largest remainders. */
export function dotShares(totals: Map<string, number>): Array<{ name: string, value: number, dots: number }> {
  const entries = [...totals].filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1])
  const sum = entries.reduce((total, [, value]) => total + value, 0)
  const shares = entries.map(([name, value]) => ({ name, value, exact: (value / sum) * DOTS, dots: Math.floor((value / sum) * DOTS) }))
  let spare = DOTS - shares.reduce((total, share) => total + share.dots, 0)
  for (const share of [...shares].sort((a, b) => (b.exact - b.dots) - (a.exact - a.dots))) {
    if (spare-- <= 0)
      break
    share.dots++
  }
  return shares.map(({ name, value, dots }) => ({ name, value, dots }))
}

const MAX_DOT_GROUPS = 5

/** 100 dots split by share: the ones that matter in colour, everyone else quiet. */
export function drawDots(host: HTMLElement, ctx: VisualContext, spec: { by: string, y: string, highlight?: string[] }): void {
  const { rows, width, theme } = ctx
  const all = [...totalsBy(rows, spec.by, spec.y)].filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1])
  const totals = new Map(all.length <= MAX_DOT_GROUPS + 1 ? all : all.slice(0, MAX_DOT_GROUPS))
  if (totals.size < all.length)
    totals.set('Everyone else', all.slice(MAX_DOT_GROUPS).reduce((sum, [, value]) => sum + value, 0))
  const wanted = new Set((spec.highlight ?? []).map(name => name.toLowerCase()))
  const shares = dotShares(totals)
  const lit = (name: string, i: number): boolean => wanted.size > 0 ? wanted.has(name.toLowerCase()) : i === 0
  const narrow = width < 360
  const columns = width < 640 ? 10 : 20
  const gridWidth = narrow ? Math.min(width, 260) : Math.min(width * 0.56, columns * 22)
  const cell = gridWidth / columns
  const gridHeight = (DOTS / columns) * cell
  const keyHeight = shares.length * 30
  const height = narrow ? gridHeight + 16 + keyHeight : Math.max(gridHeight, keyHeight)
  const svg = createSvg(host, ctx, height, `Shares of ${spec.y} by ${spec.by}, as 100 dots`)
  const { loud, stroke } = tones(ctx)
  const pattern = theme.fillMode === 'pattern'
  const quietSteps = shares.length - 1
  const fill = (name: string, i: number): string => {
    if (lit(name, i))
      return loud
    return pattern ? theme.surface : mixColor(theme.surface, theme.ink, 0.42 - 0.3 * (i / Math.max(1, quietSteps)))
  }
  // Without colour, quiet groups are told apart by size.
  const scale = (name: string, i: number): number => pattern && !lit(name, i) ? 1 - 0.5 * (i / Math.max(1, quietSteps)) : 1
  let n = 0
  shares.forEach((share, i) => {
    for (let d = 0; d < share.dots; d++, n++) {
      // Column by column on wide pages, so each group is one block; row by row in a square.
      const [c, r] = columns === 10 ? [n % columns, Math.floor(n / columns)] : [Math.floor(n / (DOTS / columns)), n % (DOTS / columns)]
      const dot = svg.append('circle').attr('cx', (c + 0.5) * cell).attr('cy', (r + 0.5) * cell).attr('r', cell * 0.36 * scale(share.name, i)).attr('fill', fill(share.name, i)).attr('stroke', stroke)
      hover(dot, ctx, share.name, [`${share.dots} of every 100`, formatFact(rows, spec.y, share.value)])
    }
  })
  const keyX = narrow ? 0 : gridWidth + 28
  const keyY = narrow ? gridHeight + 16 : Math.max(0, (gridHeight - keyHeight) / 2)
  shares.forEach((share, i) => {
    const y = keyY + i * 30 + 15
    svg.append('circle').attr('cx', keyX + 6).attr('cy', y).attr('r', 6 * scale(share.name, i)).attr('fill', fill(share.name, i)).attr('stroke', stroke)
    write(svg, ctx, keyX + 48, y, share.dots === 0 ? '<1' : String(share.dots), { size: 18, weight: 700, anchor: 'end', color: lit(share.name, i) && !pattern ? loud : theme.ink })
    write(svg, ctx, keyX + 58, y, truncate(share.name, width - keyX - 60, 14), { size: 14, weight: lit(share.name, i) ? 700 : 400 })
  })
}

const MAX_SWARM = 600

interface SwarmDot {
  name: string
  value: number
  x: number
  y: number
}

/** Push dots off the centre line until none overlap: nearest free slot, largest gaps last. */
function packSwarm(points: Array<{ name: string, value: number }>, x: (value: number) => number, radius: number): SwarmDot[] {
  const placed: SwarmDot[] = []
  for (const point of [...points].sort((a, b) => a.value - b.value)) {
    const cx = x(point.value)
    const near = placed.filter(dot => Math.abs(dot.x - cx) < radius * 2)
    const options = [0, ...near.flatMap((dot) => {
      const dy = Math.sqrt(Math.max(0, (radius * 2) ** 2 - (dot.x - cx) ** 2)) + 0.01
      return [dot.y - dy, dot.y + dy]
    })].sort((a, b) => Math.abs(a) - Math.abs(b))
    const y = options.find(candidate => near.every(dot => (dot.x - cx) ** 2 + (dot.y - candidate) ** 2 >= (radius * 2) ** 2 - 0.5)) ?? 0
    placed.push({ ...point, x: cx, y })
  }
  return placed
}

/** One dot per row along a scale, a lane per group, with the farthest-out rows named. */
export function drawSwarm(host: HTMLElement, ctx: VisualContext, spec: { label: string, y: string, by?: string, highlight?: string[] }): void {
  const { rows, width, theme } = ctx
  const points = rows.map(row => ({ name: String(row[spec.label] ?? ''), lane: spec.by ? String(row[spec.by] ?? '') : '', value: parseNumericCell(row[spec.y]) })).filter(point => Number.isFinite(point.value))
  const shown = points.slice(0, MAX_SWARM)
  if (shown.length < points.length)
    ctx.notes.push(`Shows the first ${MAX_SWARM} of ${points.length.toLocaleString('en-US')} rows.`)
  const lanes = [...new Set(shown.map(point => point.lane))].slice(0, 8)
  const values = shown.map(point => point.value)
  const narrow = width < NARROW
  const left = spec.by && !narrow ? Math.min(width * 0.22, Math.max(...lanes.map(lane => textWidth(lane, 14))) + 16) : 0
  const radius = shown.length > 250 ? 3.5 : shown.length > 80 ? 5 : 7
  const x = scaleLinear().domain([Math.min(...values), Math.max(...values)]).nice().range([left + 24, width - 24])
  const wanted = new Set((spec.highlight ?? []).map(name => name.toLowerCase()))
  const packed = lanes.map(lane => ({ lane, dots: packSwarm(shown.filter(point => point.lane === lane), x, radius) }))
  const labelRoom = 26
  const laneHeights = packed.map(({ dots }) => Math.max(40, Math.max(...dots.map(dot => Math.abs(dot.y)), 0) * 2 + radius * 2) + labelRoom * 2)
  const laneTitle = narrow && spec.by ? 20 : 0
  const height = laneHeights.reduce((sum, value) => sum + value + laneTitle, 0) + 28
  const svg = createSvg(host, ctx, height, `Each ${spec.label} by ${spec.y}`)
  const { loud, stroke } = tones(ctx)
  const quiet = theme.fillMode === 'pattern' ? theme.surface : theme.quiet[1]
  for (const tick of x.ticks(narrow ? 4 : 7)) {
    svg.append('line').attr('x1', x(tick)).attr('x2', x(tick)).attr('y1', 0).attr('y2', height - 24).attr('stroke', theme.grid)
    write(svg, ctx, x(tick), height - 11, formatFact(rows, spec.y, tick), { size: 11, color: theme.muted, anchor: 'middle' })
  }
  let top = 0
  packed.forEach(({ lane, dots }, i) => {
    const middle = top + laneTitle + laneHeights[i] / 2
    if (lane)
      write(svg, ctx, 0, narrow ? top + 10 : middle, truncate(lane, narrow ? width : left - 8, 14), { size: 14, weight: 600, halo: true })
    const ends = [dots[0], dots[dots.length - 1]].filter(Boolean)
    const named = new Set(wanted.size > 0 ? dots.filter(dot => wanted.has(dot.name.toLowerCase())) : ends)
    for (const dot of dots) {
      const mark = svg.append('circle').attr('cx', dot.x).attr('cy', middle + dot.y).attr('r', radius - 0.5).attr('fill', named.has(dot) ? loud : quiet).attr('stroke', stroke)
      hover(mark, ctx, dot.name, [formatFact(rows, spec.y, dot.value)])
    }
    let above = true
    for (const dot of named) {
      const text = `${dot.name} ${formatFact(rows, spec.y, dot.value)}`
      const anchor = dot.x < left + 90 ? 'start' : dot.x > width - 90 ? 'end' : 'middle'
      const edge = above ? middle + Math.min(...dots.map(d => d.y)) - radius - 11 : middle + Math.max(...dots.map(d => d.y)) + radius + 12
      svg.append('line').attr('x1', dot.x).attr('x2', dot.x).attr('y1', edge + (above ? 8 : -8)).attr('y2', middle + dot.y + (above ? -radius : radius)).attr('stroke', theme.muted)
      write(svg, ctx, dot.x + (anchor === 'start' ? -4 : anchor === 'end' ? 4 : 0), edge, text, { size: 12, weight: 600, anchor, halo: true })
      above = !above
    }
    top += laneTitle + laneHeights[i]
  })
}
