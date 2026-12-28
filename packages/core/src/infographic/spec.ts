/**
 * The infographic format: a headline, big numbers, text, charts and signature visuals stacked
 * into one tailored page. An agent names a ready-made story in a dozen tokens, or lists blocks.
 * This file has no DOM, so the MCP server checks a spec with the same code that draws it.
 */
import type { ChartAggregation, ChartConfig, ChartMark, ChartType, CustomD3Spec, InfographicBlock, InfographicChart } from '../types/index.js'
import type { Row } from './facts.js'
import { parseNumericCell } from '../chart/index.js'
import { formatPeriodLabel } from '../chart/period.js'
import { chartEngine, resolveChartType } from '../chart/registry.js'
import { chartKicker } from '../chart/story.js'
import { comparedPeriods, findColumn, formatFact, formatShare, groupChanges, resolveFacts, totalsBy } from './facts.js'

/** Sent to an agent that asks for it or gets a spec wrong, so nobody pays for it up front. */
export const INFOGRAPHIC_GUIDE = `Infographic: configure_chart type "custom", customSpec one of:
1. {story:"why"} what drove a change: x=period, y=measure, series=group. Optional from, to.
2. {story:"leak"} where people drop out: x=step, y=count, rows in step order.
3. {blocks:[...], dek?, kicker?} your own page, top to bottom. Each block is one of:
 {text:"..."} **bold** allowed
 {stats:["{sum revenue} | label | note"]} big numbers
 {chart:{type,x,y,series?,agg?,highlight?,marks?,facet?}} any chart type
 {why:{by,y,over,from?,to?}} {leak:{step,y}} {dots:{by,y,highlight?}} shares as 100 dots {swarm:{label,y,by?,highlight?}} one dot per row
 {html:"...",css?} or {code:"JS"} freeform, only when nothing above fits. Code gets root (div), svg, d3 (v7), data, width, height, theme, fmt. CSS vars --ink --muted --accent --surface --grid --c1..--c8.
 Any block: title?, note?, w:"half"|"third" to sit side by side, h (px).
Story + blocks: your blocks follow the story.
Never type a number: write a fact and TinyPivot computes it, in title, dek, text, stats and html:
 {sum|avg|min|max|count|distinct F} {first|last|change|diff F over T from A to B} {share F where C=V} {top|low C by F} {rise|fall C by F over T}; add "where C=V, C=V" or "as abs|currency|percent|number"; facts nest.
Change one block later: {patch:{"2":{...}}} (0-based; null removes).`

const STORIES = ['why', 'leak'] as const
const BLOCK_KINDS = ['text', 'stats', 'chart', 'why', 'leak', 'dots', 'swarm', 'html', 'code'] as const
export type InfographicBlockKind = typeof BLOCK_KINDS[number]

export function isInfographicConfig(config: ChartConfig): boolean {
  return chartEngine(config) === 'infographic'
}

export function blockKind(block: InfographicBlock): InfographicBlockKind | null {
  return BLOCK_KINDS.find(kind => block[kind] !== undefined) ?? null
}

export interface Infographic {
  kicker: string
  headline: string
  dek: string
  blocks: InfographicBlock[]
  footnote: string
}

const listNames = (names: string[]): string => names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`

function whyStory(config: ChartConfig, spec: CustomD3Spec, rows: Row[]): Infographic {
  const [over, y, by] = [config.xAxis?.field, config.yAxis?.field, config.seriesField?.field]
  if (!over || !y || !by)
    throw new Error('story "why" needs x (period), y (measure) and a series (the groups to compare)')
  const { from, to, groups } = groupChanges(rows, by, y, over, spec.from, spec.to)
  const [before, after] = [groups.reduce((sum, g) => sum + g.before, 0), groups.reduce((sum, g) => sum + g.after, 0)]
  const diff = after - before
  const fell = diff < 0
  const mover = fell ? groups[0] : groups[groups.length - 1]
  const others = groups.filter(group => group !== mover)
  const othersDiff = others.reduce((sum, group) => sum + group.diff, 0)
  const against = others.filter(group => (group.diff < 0) !== fell && group.diff !== 0)
  const money = (value: number): string => formatFact(rows, y, Math.abs(value))
  const measure = y.replace(/_/g, ' ')
  const [start, end] = [formatPeriodLabel(from), formatPeriodLabel(to)]
  const verb = fell ? 'fell' : 'rose'
  const change = before === 0 ? money(diff) : formatShare(Math.abs(diff / before))
  const moverMoved = mover ? (mover.diff < 0 ? 'fell' : 'rose') : ''
  const sentences = mover
    ? [
        `**${mover.name}** ${moverMoved} by ${money(mover.diff)}, more than any other ${by.replace(/_/g, ' ')}.`,
        others.length > 0 ? `Without it, the total would have ${othersDiff === 0 ? 'stayed level' : `${othersDiff < 0 ? 'fallen' : 'risen'} by ${money(othersDiff)}`}.` : '',
        against.length > 0 && against.length <= 4 ? `${listNames(against.map(g => g.name))} went the other way.` : '',
      ].filter(Boolean)
    : []
  const headline = diff === 0
    ? `${capital(measure)} ended where it started`
    : `${capital(measure)} ${verb} ${change}, led by ${mover.name}`
  return {
    kicker: `${capital(measure)}, ${start} to ${end}`,
    headline,
    dek: `Each arrow runs from ${start} to ${end}. The longer the arrow, the bigger that ${by.replace(/_/g, ' ')}'s part in the change.`,
    footnote: `Compares ${start} with ${end}. It shows which ${by.replace(/_/g, ' ')} moved, not what caused it.`,
    blocks: [
      { stats: [`${formatFact(rows, y, before)} | ${start}`, `${formatFact(rows, y, after)} | ${end}`, `${fell ? '−' : '+'}${money(diff)} | Change | ${before === 0 ? '' : `${fell ? '−' : '+'}${change}`}`] },
      { why: { by, y, over, from, to } },
      { text: sentences.join(' ') },
      { chart: { type: 'line', x: over, y, series: by, highlight: mover ? [mover.name] : [] }, title: `The path from ${start} to ${end}`, h: 260 },
    ],
  }
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

export interface LeakStep {
  name: string
  value: number
  /** People lost between the step before and this one */
  lost: number
  lostShare: number
}

export function leakSteps(rows: Row[], step: string, y: string): LeakStep[] {
  const entries = [...totalsBy(rows, step, y)]
  return entries.map(([name, value], i) => {
    const previous = i === 0 ? value : entries[i - 1][1]
    const lost = Math.max(0, previous - value)
    return { name, value, lost, lostShare: previous > 0 ? lost / previous : 0 }
  })
}

/** The step where most people leave. */
export function biggestLeak(steps: LeakStep[]): number {
  return steps.reduce((best, step, i) => (i > 0 && step.lost > (steps[best]?.lost ?? 0) ? i : best), 0)
}

function leakStory(config: ChartConfig, _spec: CustomD3Spec, rows: Row[]): Infographic {
  const [step, y] = [config.xAxis?.field, config.yAxis?.field]
  if (!step || !y)
    throw new Error('story "leak" needs x (the step) and y (how many reached it)')
  const steps = leakSteps(rows, step, y)
  if (steps.length < 2)
    throw new Error('story "leak" needs at least two steps')
  const worst = biggestLeak(steps)
  const [first, last] = [steps[0], steps[steps.length - 1]]
  const noun = /^(?:count|value|n|total|people)$/i.test(y) ? 'people' : y.replace(/_/g, ' ')
  const count = (value: number): string => formatFact(rows, y, value)
  const at = steps[worst]
  return {
    kicker: `From ${first.name} to ${last.name}`,
    headline: worst === 0 ? `Nobody drops out between “${first.name}” and “${last.name}”` : `The biggest leak is between “${steps[worst - 1].name}” and “${at.name}”`,
    dek: worst === 0 ? '' : `${formatShare(at.lostShare)} of the ${noun} who reached “${steps[worst - 1].name}” never got to “${at.name}”.`,
    footnote: 'Assumes each step counts those who also reached the step before.',
    blocks: [
      { leak: { step, y } },
      { stats: [
        `${formatShare(first.value > 0 ? last.value / first.value : 0)} | make it all the way`,
        `${count(at.lost)} | leave at the biggest leak`,
        `${count(at.lost * (first.value > 0 && at.value > 0 ? last.value / at.value : 0) * 0.1)} | more at the end if one in ten of them stayed | if they then behave like the rest`,
      ] },
    ],
  }
}

/** The page a spec describes: a ready-made story worked out from the rows, then the agent's own blocks. */
export function expandInfographic(config: ChartConfig, rows: Row[]): Infographic {
  const spec = config.options?.customSpec ?? {}
  const story = spec.story
    ? (spec.story === 'why' ? whyStory : leakStory)(config, spec, rows)
    : { kicker: chartKicker(config), headline: '', dek: '', blocks: [], footnote: '' }
  return {
    ...story,
    kicker: spec.kicker ?? story.kicker,
    headline: config.options?.title || story.headline,
    dek: spec.dek ?? story.dek,
    blocks: [
      ...story.blocks,
      ...(spec.html || spec.code?.trim() ? [{ html: spec.html, css: spec.css, code: spec.code }] : []),
      ...(spec.blocks ?? []),
    ],
  }
}

/** The config behind a `chart` block; both short names and the tool's own field names work. */
export function chartBlockConfig(chart: InfographicChart, rows: Row[]): ChartConfig {
  const field = (name: string | undefined): string | undefined => name === undefined ? undefined : findColumn(rows, name) ?? name
  const type: ChartType = resolveChartType(chart.type ?? 'bar') ?? 'bar'
  const aggregation = (chart.agg ?? chart.aggregation ?? 'sum') as ChartAggregation
  const [x, y, series] = [field(chart.x ?? chart.xAxisField), field(chart.y ?? chart.yAxisField), field(chart.series ?? chart.seriesField)]
  const dimension = (name: string | undefined) => name ? { field: name, role: 'dimension' as const } : undefined
  const measure = (name: string | undefined) => name ? { field: name, role: 'measure' as const, aggregation } : undefined
  return {
    type,
    xAxis: type === 'scatter' || type === 'bubble' ? { ...dimension(x)!, role: 'measure' } : dimension(x),
    yAxis: measure(y),
    seriesField: dimension(series),
    sizeField: measure(field(chart.size)),
    targetField: measure(field(chart.target)),
    facetField: dimension(field(chart.facet)),
    options: {
      showLegend: true,
      showGrid: true,
      stacked: type === 'stackedBar',
      // The page has its own words; the chart keeps its marks and drops its headline.
      annotations: false,
      ...(chart.highlight?.length ? { highlight: chart.highlight } : {}),
      ...(chart.marks?.length ? { marks: chart.marks as ChartMark[] } : {}),
    },
  }
}

export interface InfographicCheck {
  /** What the agent must fix; the page is not worth showing until these are gone */
  errors: string[]
  /** Everything the page says, with its facts filled in */
  text: string[]
  /** The words the agent typed, without facts, for checking numbers it wrote by hand */
  typed: string
}

function needColumns(rows: Row[], where: string, names: Record<string, string | undefined>, errors: string[]): void {
  for (const [role, name] of Object.entries(names)) {
    if (!name)
      errors.push(`${where}: ${role} is missing`)
    else if (!findColumn(rows, name))
      errors.push(`${where}: no column "${name}" (columns: ${Object.keys(rows[0] ?? {}).join(', ')})`)
  }
}

const VISUAL_COLUMNS = {
  why: ['by', 'y', 'over'],
  leak: ['step', 'y'],
  dots: ['by', 'y'],
  swarm: ['label', 'y'],
} as const

function checkBlock(block: InfographicBlock, where: string, rows: Row[], errors: string[]): void {
  const kind = typeof block === 'object' && block !== null ? blockKind(block) : null
  if (!kind) {
    errors.push(`${where} has none of: ${BLOCK_KINDS.join(', ')}`)
    return
  }
  const value = block[kind]
  if (kind === 'text' || kind === 'html' || kind === 'code') {
    if (typeof value !== 'string')
      errors.push(`${where}: ${kind} must be text`)
  }
  else if (kind === 'stats') {
    if (!Array.isArray(value) || value.length === 0 || value.some(stat => typeof stat !== 'string'))
      errors.push(`${where}: stats must be a list like ["{sum revenue} | Total"]`)
  }
  else if (typeof value !== 'object' || value === null) {
    errors.push(`${where}: ${kind} must be an object`)
  }
  else if (kind === 'chart') {
    const chart = value as InfographicChart
    if (chart.type && !resolveChartType(chart.type))
      errors.push(`${where}: unknown chart type "${chart.type}"`)
    needColumns(rows, where, { x: chart.x ?? chart.xAxisField, y: chart.y ?? chart.yAxisField }, errors)
    const series = chart.series ?? chart.seriesField
    if (series)
      needColumns(rows, where, { series }, errors)
  }
  else {
    const visual = value as Record<string, string | undefined>
    const before = errors.length
    needColumns(rows, where, Object.fromEntries(VISUAL_COLUMNS[kind].map(role => [role, visual[role]])), errors)
    if (kind === 'why' && errors.length === before) {
      try {
        comparedPeriods(rows, findColumn(rows, visual.over!)!, visual.from, visual.to)
      }
      catch (error) {
        errors.push(`${where}: ${(error as Error).message}`)
      }
    }
    if (errors.length === before && !rows.some(row => Number.isFinite(parseNumericCell(row[findColumn(rows, visual.y!)!]))))
      errors.push(`${where}: "${visual.y}" has no numbers`)
  }
}

/** The words of a block that a reader sees. */
function blockText(block: InfographicBlock): string[] {
  return [block.title, block.text, ...(Array.isArray(block.stats) ? block.stats : []), block.html?.replace(/<[^>]+>/g, ' '), block.note]
    .filter((part): part is string => typeof part === 'string' && part.trim() !== '')
}

/** Check a spec against its rows: every column, story and fact, before anyone looks at it. */
export function checkInfographic(config: ChartConfig, rows: Row[]): InfographicCheck {
  const spec = config.options?.customSpec ?? {}
  if (spec.story && !(STORIES as readonly string[]).includes(spec.story))
    return { errors: [`unknown story "${spec.story}": use ${STORIES.join(' or ')}`], text: [], typed: '' }
  if (spec.blocks !== undefined && !Array.isArray(spec.blocks))
    return { errors: ['blocks must be a list'], text: [], typed: '' }
  const errors: string[] = []
  spec.blocks?.forEach((block, i) => checkBlock(block, `blocks[${i}]`, rows, errors))
  let page: Infographic
  try {
    page = expandInfographic(config, rows)
  }
  catch (error) {
    return { errors: [...errors, (error as Error).message], text: [], typed: '' }
  }
  if (errors.length > 0)
    return { errors, text: [], typed: '' }
  const text = [page.headline, page.dek, ...page.blocks.flatMap(blockText)].filter(Boolean).map((line) => {
    const resolved = resolveFacts(line, rows)
    errors.push(...resolved.errors)
    return resolved.text.replace(/\s+/g, ' ').trim()
  })
  const typed = [config.options?.title, spec.dek, spec.html?.replace(/<[^>]+>/g, ' '), ...(spec.blocks ?? []).flatMap(blockText)].filter(Boolean).join('\n')
  return { errors, text, typed }
}

/** Apply `{ "2": block, "3": null }` to the blocks already on the page, so an edit resends one block. */
export function patchBlocks(blocks: InfographicBlock[], patch: Record<string, InfographicBlock | null>): InfographicBlock[] {
  const next: Array<InfographicBlock | null> = [...blocks]
  for (const [index, block] of Object.entries(patch)) {
    const i = Number(index)
    if (!Number.isInteger(i) || i < 0 || i > next.length)
      throw new Error(`patch: there is no block ${index} (the page has ${blocks.length})`)
    next[i] = block
  }
  return next.filter((block): block is InfographicBlock => block !== null)
}
