/**
 * Facts: `{change revenue over month where region=South}` inside an infographic's text.
 *
 * The agent writes which number belongs in a sentence and TinyPivot works it out from the rows,
 * so the text is always right, follows the filters, and costs a few tokens rather than a query.
 *
 *   sum | avg | min | max | count | distinct FIELD
 *   first | last | change | diff FIELD over TIME [from A to B]
 *   share FIELD where COLUMN=VALUE
 *   top | low COLUMN by FIELD            the name of the largest or smallest group
 *   rise | fall COLUMN by FIELD over TIME [from A to B]
 *   … where COLUMN=VALUE, COLUMN=VALUE   … as currency | percent | number | abs
 *
 * One fact can sit inside another: `{diff revenue over month where region={fall region by revenue over month}}`.
 */
import { formatCompactChartValue, inferChartValueFormat, resolveChartPercentScale } from '../chart/d3-theme.js'
import { compareLabels, parseNumericCell } from '../chart/index.js'
import { formatPeriodLabel } from '../chart/period.js'

export type Row = Record<string, unknown>

const FUNCTIONS = ['sum', 'avg', 'min', 'max', 'count', 'distinct', 'first', 'last', 'change', 'diff', 'share', 'top', 'low', 'rise', 'fall'] as const
type FactFunction = typeof FUNCTIONS[number]
/** Only braces that open with a fact are facts; other braces are left as written. */
const FACT_RE = new RegExp(`\\{((?:${FUNCTIONS.join('|')})(?:\\s[^{}]*)?)\\}`, 'i')
const CLAUSE_RE = /\s+(where|over|by|from|to|as)\s+/i
/** Facts inside facts, at most this deep; also stops a value that looks like a fact from looping. */
const MAX_FACTS = 200

type ValueFormat = 'number' | 'percent' | 'currency'

export interface FactResult {
  text: string
  /** Plain-language problems, such as an unknown column; empty when every fact resolved */
  errors: string[]
}

class FactError extends Error {}

/** The column an agent means, whatever its case. */
export function findColumn(rows: Row[], name: string): string | null {
  const columns = Object.keys(rows[0] ?? {})
  const wanted = name.trim().toLowerCase()
  return columns.find(column => column === name.trim()) ?? columns.find(column => column.toLowerCase() === wanted) ?? null
}

function column(rows: Row[], name: string | undefined, role: string): string {
  if (!name)
    throw new FactError(`${role} is missing`)
  const found = findColumn(rows, name)
  if (!found)
    throw new FactError(`no column "${name}" (columns: ${Object.keys(rows[0] ?? {}).join(', ')})`)
  return found
}

function numbers(rows: Row[], field: string): number[] {
  return rows.map(row => parseNumericCell(row[field])).filter(Number.isFinite)
}

export function sumField(rows: Row[], field: string): number {
  return numbers(rows, field).reduce((total, value) => total + value, 0)
}

/** Totals of `field` for each value of `by`, in order of first appearance. */
export function totalsBy(rows: Row[], by: string, field: string): Map<string, number> {
  const totals = new Map<string, number>()
  for (const row of rows) {
    const key = String(row[by] ?? '')
    const value = parseNumericCell(row[field])
    if (key !== '' && Number.isFinite(value))
      totals.set(key, (totals.get(key) ?? 0) + value)
  }
  return totals
}

/** The two periods being compared: the ones named, else the first and last in the data. */
export function comparedPeriods(rows: Row[], over: string, from?: string, to?: string): [string, string] {
  const periods = [...new Set(rows.map(row => String(row[over] ?? '')).filter(Boolean))].sort(compareLabels)
  for (const wanted of [from, to]) {
    if (wanted !== undefined && !periods.includes(wanted))
      throw new FactError(`"${wanted}" is not a value of ${over} (it runs from ${periods[0]} to ${periods[periods.length - 1]})`)
  }
  if (periods.length === 0)
    throw new FactError(`${over} has no values`)
  return [from ?? periods[0], to ?? periods[periods.length - 1]]
}

export interface GroupChange {
  name: string
  before: number
  after: number
  diff: number
}

/** How each group moved between two periods, most negative change first. */
export function groupChanges(rows: Row[], by: string, field: string, over: string, from?: string, to?: string): { from: string, to: string, groups: GroupChange[] } {
  const [start, end] = comparedPeriods(rows, over, from, to)
  const at = (period: string): Map<string, number> => totalsBy(rows.filter(row => String(row[over] ?? '') === period), by, field)
  const before = at(start)
  const after = at(end)
  const groups = [...new Set([...before.keys(), ...after.keys()])].map((name) => {
    const [a, b] = [before.get(name) ?? 0, after.get(name) ?? 0]
    return { name, before: a, after: b, diff: b - a }
  })
  return { from: start, to: end, groups: groups.sort((a, b) => a.diff - b.diff) }
}

export function fieldFormat(field: string): ValueFormat {
  return inferChartValueFormat(field)
}

/** A number the way the charts write it: compact, with its currency or percent sign. */
export function formatFact(rows: Row[], field: string, value: number, format = fieldFormat(field)): string {
  const text = formatCompactChartValue(Math.abs(value), format, format === 'percent' ? resolveChartPercentScale(rows, field) : 1)
  // "$2.0K" lines up on an axis; in a sentence it reads "$2K".
  return `${value < 0 ? '−' : ''}${text.replace(/\.0(?=[KMBT%])/, '')}`
}

export function formatShare(ratio: number): string {
  const percent = Math.abs(ratio) * 100
  const text = `${percent !== 0 && percent < 10 ? percent.toFixed(1).replace(/\.0$/, '') : Math.round(percent).toLocaleString('en-US')}%`
  return ratio < 0 ? `−${text}` : text
}

interface Clauses {
  fn: FactFunction
  field: string
  where?: string
  over?: string
  by?: string
  from?: string
  to?: string
  as?: string
}

const QUOTED_RE = /"((?:[^"\\]|\\.)*)"/g
const HELD_RE = /\uE000(\d+)\uE000/g

/** Split `change revenue over month where region="New York"` into its clauses; quoted values stay whole. */
function parseFact(expression: string): Clauses {
  const held: string[] = []
  const bare = expression.replace(QUOTED_RE, (_, text: string) => `\uE000${held.push(text.replace(/\\(.)/g, '$1')) - 1}\uE000`)
  const restore = (text: string): string => text.replace(HELD_RE, (_, i: string) => held[Number(i)])
  const [head, ...parts] = bare.trim().split(CLAUSE_RE)
  const [fn, ...field] = head.split(/\s+/)
  const clauses: Clauses = { fn: fn.toLowerCase() as FactFunction, field: restore(field.join(' ')) }
  for (let i = 0; i < parts.length; i += 2) {
    const name = parts[i].toLowerCase() as Exclude<keyof Clauses, 'fn' | 'field'>
    // Conditions are split on commas later, so their quoted values go back in only then.
    clauses[name] = name === 'where'
      ? JSON.stringify(parts[i + 1].split(',').map(part => part.split('=').map(side => restore(side.trim()))))
      : restore(parts[i + 1].trim())
  }
  return clauses
}

function filterRows(rows: Row[], where: string | undefined): Row[] {
  if (!where)
    return rows
  let kept = rows
  for (const [name, value] of JSON.parse(where) as string[][]) {
    if (value === undefined)
      throw new FactError(`"where ${name}" needs COLUMN=VALUE`)
    const field = column(rows, name, 'where')
    const wanted = value.toLowerCase()
    kept = kept.filter(row => String(row[field] ?? '').toLowerCase() === wanted)
    if (kept.length === 0)
      throw new FactError(`no rows where ${name}=${value}`)
  }
  return kept
}

function extremeGroup(rows: Row[], by: string, field: string, largest: boolean): string {
  const entries = [...totalsBy(rows, by, field)].sort((a, b) => b[1] - a[1])
  const pick = largest ? entries[0] : entries[entries.length - 1]
  if (!pick)
    throw new FactError(`no values of ${field} by ${by}`)
  return pick[0]
}

function evaluate(expression: string, rows: Row[]): string {
  const { fn, field, where, over, by, from, to, as } = parseFact(expression)
  const kept = filterRows(rows, where)
  if (fn === 'count')
    return kept.length.toLocaleString('en-US')
  const target = column(rows, field, 'the field')
  if (fn === 'distinct')
    return new Set(kept.map(row => row[target])).size.toLocaleString('en-US')
  if (fn === 'top' || fn === 'low')
    return formatPeriodLabel(extremeGroup(kept, target, column(rows, by, '"by"'), fn === 'top'))
  if (fn === 'rise' || fn === 'fall') {
    const { groups } = groupChanges(kept, target, column(rows, by, '"by"'), column(rows, over, '"over"'), from, to)
    return groups[fn === 'fall' ? 0 : groups.length - 1].name
  }

  const format = as && as !== 'abs' ? as as ValueFormat : fieldFormat(target)
  const write = (value: number): string => {
    if (!Number.isFinite(value))
      throw new FactError(`${target} has no numbers`)
    return formatFact(rows, target, as === 'abs' ? Math.abs(value) : value, format)
  }
  const ratio = (value: number): string => {
    if (!Number.isFinite(value))
      throw new FactError(`${fn} ${target} would divide by zero`)
    return formatShare(as === 'abs' ? Math.abs(value) : value)
  }
  if (fn === 'share')
    return ratio(sumField(kept, target) / sumField(rows, target))
  if (fn === 'first' || fn === 'last' || fn === 'change' || fn === 'diff') {
    const time = column(rows, over, '"over"')
    // Periods come from all rows, so a group with no rows in a period counts as zero there.
    const [start, end] = comparedPeriods(rows, time, from, to)
    const at = (period: string): number => sumField(kept.filter(row => String(row[time] ?? '') === period), target)
    if (fn === 'first')
      return write(at(start))
    if (fn === 'last')
      return write(at(end))
    return fn === 'diff' ? write(at(end) - at(start)) : ratio(at(end) / at(start) - 1)
  }
  const values = by ? [...totalsBy(kept, column(rows, by, '"by"'), target).values()] : numbers(kept, target)
  if (fn === 'sum')
    return write(values.reduce((total, value) => total + value, 0))
  if (fn === 'avg')
    return write(values.reduce((total, value) => total + value, 0) / values.length)
  return write(values.reduce((best, value) => (fn === 'min' ? Math.min(best, value) : Math.max(best, value)), values[0] ?? Number.NaN))
}

/**
 * Replace every fact in `text` with its value from `rows`. A fact that cannot be worked out reads "?".
 * `escape` is applied to values as they enter the text, for text that is markup.
 */
export function resolveFacts(text: string, rows: Row[], escape: (value: string) => string = value => value): FactResult {
  const errors: string[] = []
  let rest = text
  for (let i = 0; i < MAX_FACTS; i++) {
    const match = FACT_RE.exec(rest)
    if (!match)
      break
    let value = '?'
    try {
      value = evaluate(match[1], rows)
    }
    catch (error) {
      errors.push(`{${match[1]}}: ${error instanceof Error ? error.message : String(error)}`)
    }
    const after = rest.slice(match.index + match[0].length)
    // Inside another fact the value is quoted, so a name like "Where to buy" is not read as clauses.
    const nested = isInsideFact(rest.slice(0, match.index))
    rest = rest.slice(0, match.index) + (nested ? JSON.stringify(value) : escape(value)) + after
  }
  return { text: rest, errors }
}

function isInsideFact(before: string): boolean {
  const open = before.lastIndexOf('{')
  return open > before.lastIndexOf('}') && new RegExp(`^\\{(?:${FUNCTIONS.join('|')})\\s`, 'i').test(before.slice(open))
}

/** The text without its facts: what the agent typed itself, for checking numbers it wrote by hand. */
export function withoutFacts(text: string): string {
  let rest = text
  for (let i = 0; i < MAX_FACTS && FACT_RE.test(rest); i++)
    rest = rest.replace(FACT_RE, ' ')
  return rest
}
