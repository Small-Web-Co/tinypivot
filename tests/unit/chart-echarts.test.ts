import type { ChartConfig, ChartField, ChartThemePreset } from '../../packages/core/src'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildChartStory,
  CHART_SETTLE_EVENT,
  CHART_TYPES,
  formatPeriodLabel,
  getChartLook,
  getD3ChartTheme,
  resolveChartMarks,
} from '../../packages/core/src'
import { periodAxisLabels } from '../../packages/core/src/chart'
import { buildEChart, canDrawWithECharts, mountEChart } from '../../packages/core/src/echarts'
import { csvCell } from '../../packages/core/src/echarts/menu'

const dimension = (field: string): ChartField => ({ field, role: 'dimension' })
const measure = (field: string, aggregation: ChartField['aggregation'] = 'sum'): ChartField => ({ field, role: 'measure', aggregation })
const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']
const SALES = MONTHS.flatMap((month, i) => [
  { month, region: 'East', revenue: 100 },
  { month, region: 'South', revenue: i < 3 ? 100 : 150 },
])
const SOUTH = SALES.filter(r => r.region === 'South')

function build(config: ChartConfig, data: Record<string, unknown>[], over: { width?: number, height?: number, preset?: ChartThemePreset, hidden?: string[] } = {}) {
  const preset = over.preset ?? 'code'
  const built = buildEChart({
    config,
    data,
    theme: getD3ChartTheme(getChartLook(preset as never, preset), preset),
    story: buildChartStory(data, config),
    width: over.width ?? 800,
    height: over.height ?? 400,
    animate: false,
    hidden: new Set(over.hidden),
  })
  return { ...built, option: built.option as Record<string, any> }
}

describe('period labels', () => {
  it('names ISO periods and leaves everything else alone', () => {
    expect(formatPeriodLabel('2026-01')).toBe('Jan 2026')
    expect(formatPeriodLabel('2026-03-09T00:00:00.000Z')).toBe('Mar 9, 2026')
    expect(formatPeriodLabel('2026-13')).toBe('2026-13')
    expect(formatPeriodLabel('2026-03-09T14:30:00Z')).toBe('2026-03-09T14:30:00Z')
    expect(formatPeriodLabel('Enterprise')).toBe('Enterprise')
  })

  it('writes the year only where it changes among the labels shown', () => {
    expect(periodAxisLabels(['2025-11', '2025-12', '2026-01', '2026-02'])).toEqual(['Nov\n2025', 'Dec', 'Jan\n2026', 'Feb'])
    expect(periodAxisLabels(['2025-11', '2025-12', '2026-01', '2026-02'], 3)[3]).toBe('Feb\n2026')
    expect(periodAxisLabels(['2025-11', 'Total'])).toEqual(['2025-11', 'Total'])
  })
})

describe('marks', () => {
  const series = [{ name: 'Revenue', data: [100, 100, 100, 150, 150, 150] }]
  const config = (marks: NonNullable<ChartConfig['options']>['marks'], highlight?: string[]): ChartConfig =>
    ({ type: 'line', xAxis: dimension('month'), yAxis: measure('revenue'), options: { marks, highlight } })

  it('computes the average before and from an event on', () => {
    const { events } = resolveChartMarks(config([{ at: '2026-04', label: 'Launch' }]), MONTHS, series)
    expect(events[0]).toEqual({ label: 'Launch', index: 3, impact: { before: 100, after: 150, change: 0.5 } })
  })

  it('claims no effect without two values on each side, or with several series', () => {
    expect(resolveChartMarks(config([{ at: '2026-02', label: 'Early' }]), MONTHS, series).events[0].impact).toBeNull()
    const two = [...series, { name: 'Other', data: [1, 1, 1, 1, 1, 1] }]
    expect(resolveChartMarks(config([{ at: '2026-04', label: 'Launch' }]), MONTHS, two).events[0].impact).toBeNull()
    expect(resolveChartMarks(config([{ at: '2026-04', label: 'Launch' }], ['revenue']), MONTHS, two).events[0].impact?.change).toBe(0.5)
  })

  it('counts how often a target is met and finds a month among days', () => {
    expect(resolveChartMarks(config([{ y: 120, label: 'Target' }]), MONTHS, series).targets[0].met).toEqual({ count: 3, of: 6 })
    const days = ['2026-07-31', '2026-08-01', '2026-08-02', '2026-09-01']
    expect(resolveChartMarks(config([{ at: '2026-08', to: '2026-08', label: 'August' }]), days, []).bands[0]).toEqual({ label: 'August', from: 1, to: 2 })
  })

  it('says which marks it could not place', () => {
    const { missed } = resolveChartMarks(config([{ at: '2027-01', label: 'Later' }, { label: 'Nowhere' }]), MONTHS, series)
    expect(missed).toEqual(['"Later" is not shown: 2027-01 is not on the axis.', '"Nowhere" is not shown: it has no position.'])
  })

  it('leads the takeaway, or follows the caller\'s own title', () => {
    const marked = config([{ at: '2026-04', label: 'Launch' }])
    const said = 'Average revenue: $150 from "Launch" on, up 50% from $100 before'
    expect(buildChartStory(SOUTH, marked)!.headline).toBe(said)
    const titled = buildChartStory(SOUTH, { ...marked, options: { ...marked.options, title: 'Did it work?' } })!
    expect(titled).toMatchObject({ headline: 'Did it work?', dek: `${said}.` })
  })
})

describe('takeaways for the core charts', () => {
  it('reads a trend, a ranking, shares and a link', () => {
    expect(buildChartStory(SOUTH, { type: 'line', xAxis: dimension('month'), yAxis: measure('revenue') })!.headline).toBe('Revenue up 50%, Jan 2026 to Jun 2026')
    expect(buildChartStory(SALES, { type: 'bar', xAxis: dimension('region'), yAxis: measure('revenue') })!.headline).toBe('South leads with $750, 56% of revenue')
    expect(buildChartStory(SALES, { type: 'bar', xAxis: dimension('region'), yAxis: measure('revenue', 'avg') })!.headline).toBe('South is highest at $125; East is lowest at $100')
    expect(buildChartStory(SALES, { type: 'pie', xAxis: dimension('region'), yAxis: measure('revenue') })!.headline).toBe('South is 56% of revenue')
    const points = [1, 2, 3, 4].map(x => ({ x, y: 10 - x }))
    expect(buildChartStory(points, { type: 'scatter', xAxis: measure('x'), yAxis: measure('y') })!.headline).toBe('Higher x goes with lower y: a strong link')
  })

  it('takes a temporal stack as its total', () => {
    const stacked: ChartConfig = { type: 'stackedBar', xAxis: dimension('month'), yAxis: measure('revenue'), seriesField: dimension('region') }
    expect(buildChartStory(SALES, stacked)!.headline).toBe('Revenue up 25%, Jan 2026 to Jun 2026')
  })
})

describe('eCharts options', () => {
  const bar: ChartConfig = { type: 'bar', xAxis: dimension('name'), yAxis: measure('v') }

  it('draws every type the registry gives it', () => {
    for (const { type } of CHART_TYPES.filter(t => t.renderer === 'echarts'))
      expect(canDrawWithECharts(type), type).toBe(true)
  })

  it('turns bars sideways when names would not fit, and says when rows are off screen', () => {
    const long = ['Acme Cloud Storage', 'Beacon Analytics Platform', 'Cobalt Security Suite'].map((name, i) => ({ name, v: 3 - i }))
    expect(build(bar, long, { width: 320 }).option.yAxis.type).toBe('category')
    expect(build({ ...bar, options: { orientation: 'vertical' } }, long, { width: 320 }).option.xAxis.type).toBe('category')
    const many = Array.from({ length: 60 }, (_, i) => ({ name: `Item ${i}`, v: 60 - i }))
    const scrolled = build(bar, many, { height: 236 })
    expect(scrolled.option.dataZoom[0].endValue).toBe(9)
    expect(scrolled.notes[0]).toContain('Showing 10 of 60')
  })

  it('keeps bars over time and numeric ranges upright', () => {
    const ages = Array.from({ length: 14 }, (_, i) => ({ name: `${i * 5}-${i * 5 + 4}`, v: i }))
    expect(build(bar, ages, { width: 400 }).option.xAxis.type).toBe('category')
    expect(build({ ...bar, xAxis: dimension('month'), yAxis: measure('revenue') }, SALES, { width: 320 }).option.xAxis.type).toBe('category')
  })

  it('rounds only the outer end of a stack, also when the top series is hidden', () => {
    const config: ChartConfig = { type: 'stackedBar', xAxis: dimension('month'), yAxis: measure('revenue'), seriesField: dimension('region') }
    const radius = (built: ReturnType<typeof build>, i: number) => built.option.series[i].data[0].itemStyle.borderRadius
    const both = build(config, SALES)
    expect(radius(both, 0)).toBe(0)
    expect(radius(both, 1)).toEqual([5, 5, 0, 0])
    const one = build(config, SALES, { hidden: ['South'] })
    expect(one.option.series).toHaveLength(1)
    expect(radius(one, 0)).toEqual([5, 5, 0, 0])
    expect(one.key.map(k => k.name)).toEqual(['East', 'South'])
  })

  it('keeps the colour of a series when another is hidden', () => {
    const config: ChartConfig = { type: 'line', xAxis: dimension('month'), yAxis: measure('revenue'), seriesField: dimension('region') }
    const south = build(config, SALES).option.series[1].itemStyle.color
    expect(build(config, SALES, { hidden: ['East'] }).option.series[0].itemStyle.color).toBe(south)
  })

  it('breaks a line at a gap and still shows a value with gaps on both sides', () => {
    const gaps = Array.from({ length: 20 }, (_, i) => String(2000 + i)).flatMap(year => [{ year, s: 'a', v: 1 }, ...(year === '2005' ? [{ year, s: 'b', v: 2 }] : [])])
    const { option } = build({ type: 'line', xAxis: dimension('year'), yAxis: measure('v'), seriesField: dimension('s') }, gaps)
    expect(option.series[1].data[4].value).toBeNull()
    expect(option.series[1].data[5]).toEqual({ value: 2, symbol: 'circle' })
  })

  it('folds small slices into Other and leaves out values a slice cannot show', () => {
    const rows = [...Array.from({ length: 11 }, (_, i) => ({ name: `n${i}`, v: 20 - i })), { name: 'refunds', v: -5 }]
    const { option, notes } = build({ ...bar, type: 'donut' }, rows)
    expect(option.series[0].data).toHaveLength(8)
    expect(option.series[0].data.at(-1)).toMatchObject({ name: 'Other (4)', value: 13 + 12 + 11 + 10 })
    expect(notes[0]).toContain('1 left out')
  })

  it('greys everything but the highlighted series', () => {
    const { key } = build({ type: 'line', xAxis: dimension('month'), yAxis: measure('revenue'), seriesField: dimension('region'), options: { highlight: ['south'] } }, SALES)
    const theme = getD3ChartTheme(getChartLook('light', 'code'), 'code')
    expect(key[0].fill).toBe(theme.quiet[2])
    expect(key[1].fill).toBe(theme.palette[1])
  })

  it('puts data into the tooltip as text, never as markup', () => {
    const { option } = build(bar, [{ name: '<img src=x onerror=alert(1)>', v: 2 }, { name: 'b', v: 1 }])
    const node = option.tooltip.formatter([{ dataIndex: 0 }]) as HTMLElement
    expect(node.querySelector('img')).toBeNull()
    expect(node.textContent).toContain('<img src=x')
  })
})

describe('mounting', () => {
  const hosts: HTMLElement[] = []
  afterEach(() => hosts.splice(0).forEach(h => h.remove()))

  function host(): HTMLElement {
    const el = document.createElement('div')
    // happy-dom has no layout, so every element reports the size a real one would have.
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 640 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 320 })
    document.body.append(el)
    hosts.push(el)
    return el
  }

  it('draws SVG in the exhibit frame, toggles a series from the key, and cleans up', () => {
    const el = host()
    const config: ChartConfig = { type: 'line', xAxis: dimension('month'), yAxis: measure('revenue'), seriesField: dimension('region') }
    const handle = mountEChart(el, { config, data: SALES, theme: getD3ChartTheme(getChartLook('light', 'code'), 'code'), animate: false })
    expect(el.querySelector('.vpg-ec-plot svg')).toBeTruthy()
    expect(el.querySelector('.vpg-d3-headline')?.textContent).toContain('South finishes highest')
    const entry = () => el.querySelectorAll<HTMLElement>('.vpg-ec-key-toggle')[0]
    entry().click()
    expect(entry().getAttribute('aria-pressed')).toBe('false')
    // The takeaway and footer follow what is on screen.
    expect(el.querySelector('.vpg-d3-headline')?.textContent).toBe('Revenue up 50%, Jan 2026 to Jun 2026')
    expect(el.textContent).toContain('Switched off: East.')
    // The last series on stays on.
    el.querySelectorAll<HTMLElement>('.vpg-ec-key-toggle')[1].click()
    expect(el.querySelectorAll('.vpg-ec-key-toggle.is-off')).toHaveLength(1)
    expect(() => el.dispatchEvent(new Event(CHART_SETTLE_EVENT))).not.toThrow()
    handle.destroy()
    expect(el.childElementCount).toBe(0)
  })
})

describe('the CSV download', () => {
  it('quotes separators and defuses formulas', () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""')
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"')
    expect(csvCell(-5)).toBe('-5')
    expect(csvCell(null)).toBe('')
  })
})
