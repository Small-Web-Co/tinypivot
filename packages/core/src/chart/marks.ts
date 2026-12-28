/**
 * Marks that tie a chart to the reader's own question: the day a price changed, the weeks of an
 * outage, the target to beat. The caller names them (`ChartOptions.marks`); everything said about
 * them, such as the average before and after an event, is computed from the plotted values.
 */
import type { ChartConfig, ChartMark, ChartSeries } from '../types/index.js'

export interface EventMark {
  label: string
  index: number
  /** Average per category before and from the event on; `null` without two values on each side */
  impact: { before: number, after: number, change: number | null } | null
}

export interface BandMark { label: string, from: number, to: number }
export interface TargetMark {
  label: string
  value: number
  /** How many plotted categories reach the target; `null` when several series are plotted */
  met: { count: number, of: number } | null
}
export interface PointMark { label: string, index: number, value: number }

export interface ResolvedMarks {
  events: EventMark[]
  bands: BandMark[]
  targets: TargetMark[]
  points: PointMark[]
  /** Series the averages and counts describe; `null` when several are plotted and none is singled out */
  subject: ChartSeries | null
  /** One plain sentence per mark that could not be placed */
  missed: string[]
}

const norm = (value: unknown): string => String(value ?? '').trim().toLowerCase()

/** The plotted labels that `options.highlight` names, matched without regard to case. */
export function resolveHighlight(config: ChartConfig, labels: readonly string[]): string[] {
  const wanted = new Set((config.options?.highlight ?? []).map(norm))
  return wanted.size > 0 ? labels.filter(label => wanted.has(norm(label))) : []
}

/** Exact label first; then the first label a shorter date starts ("2026-08" finds "2026-08-01"). */
function findCategory(categories: readonly string[], at: string | number, last = false): number {
  const wanted = norm(at)
  const exact = categories.findIndex(c => norm(c) === wanted)
  if (exact >= 0 || !/^\d{4}(?:-\d{2})?$/.test(wanted))
    return exact
  const matches = categories.flatMap((c, i) => (norm(c).startsWith(`${wanted}-`) ? [i] : []))
  return (last ? matches.at(-1) : matches[0]) ?? -1
}

const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length

function impactAt(subject: ChartSeries | null, index: number): EventMark['impact'] {
  const finite = (part: Array<number | null>): number[] => part.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
  const before = finite(subject?.data.slice(0, index) ?? [])
  const after = finite(subject?.data.slice(index) ?? [])
  if (before.length < 2 || after.length < 2)
    return null
  const from = mean(before)
  const to = mean(after)
  return { before: from, after: to, change: from > 0 ? (to - from) / from : null }
}

/** Place `options.marks` on a category axis. */
export function resolveChartMarks(config: ChartConfig, categories: readonly string[], series: readonly ChartSeries[]): ResolvedMarks {
  const marks: readonly ChartMark[] = config.options?.marks ?? []
  const lit = resolveHighlight(config, series.map(s => s.name))
  const subject = series.length === 1 ? series[0] : lit.length === 1 ? series.find(s => s.name === lit[0])! : null
  const resolved: ResolvedMarks = { events: [], bands: [], targets: [], points: [], subject, missed: [] }
  for (const mark of marks) {
    const { label } = mark
    if (mark.at === undefined) {
      if (typeof mark.y !== 'number' || !Number.isFinite(mark.y)) {
        resolved.missed.push(`"${label}" is not shown: it has no position.`)
        continue
      }
      const value = mark.y
      const plotted = subject?.data.filter((v): v is number => typeof v === 'number') ?? []
      resolved.targets.push({ label, value, met: plotted.length > 0 ? { count: plotted.filter(v => v >= value).length, of: plotted.length } : null })
      continue
    }
    const from = findCategory(categories, mark.at)
    const to = mark.to === undefined ? from : findCategory(categories, mark.to, true)
    if (from < 0 || to < 0) {
      resolved.missed.push(`"${label}" is not shown: ${from < 0 ? mark.at : mark.to} is not on the axis.`)
      continue
    }
    if (mark.to !== undefined)
      resolved.bands.push({ label, from: Math.min(from, to), to: Math.max(from, to) })
    else if (typeof mark.y === 'number')
      resolved.points.push({ label, index: from, value: mark.y })
    else
      resolved.events.push({ label, index: from, impact: impactAt(subject, from) })
  }
  return resolved
}
