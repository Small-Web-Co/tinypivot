import type { ChartConfig, D3ChartTheme, InfographicBlock, UnifiedThemeId } from '@smallwebco/tinypivot-core'
import { EXTENDED_THEMES, getChartLook, getD3ChartTheme } from '@smallwebco/tinypivot-core'

/**
 * The homepage's story pages: a question, sample rows, and the infographic TinyPivot draws from
 * them, each in a Studio theme that suits its subject. Every number on a page is worked out from
 * these rows by the library, so nothing here is typed in by hand. All data is made up.
 */

type Row = Record<string, unknown>
export type StoryThemeId = 'blanc' | 'volt' | 'orbit' | 'sorbet' | 'clay'

export interface StoryPage {
  id: string
  /** Tab label */
  tab: string
  question: string
  theme: StoryThemeId
  config: ChartConfig
  rows: Row[]
}

const dimension = (field: string) => ({ field, role: 'dimension' as const })
const measure = (field: string) => ({ field, role: 'measure' as const, aggregation: 'sum' as const })

const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']
function byMonth(group: string, value: string, series: Record<string, number[]>): Row[] {
  return Object.entries(series).flatMap(([name, values]) => values.map((v, i) => ({ month: MONTHS[i], [group]: name, [value]: v })))
}

const SALES = byMonth('region', 'revenue', {
  North: [41_200, 42_300, 43_100, 42_600, 44_500, 45_700],
  South: [58_300, 57_400, 49_600, 41_300, 36_400, 31_100],
  East: [37_300, 36_400, 37_200, 38_100, 38_300, 39_200],
  West: [29_100, 30_400, 28_300, 29_200, 27_100, 26_400],
  Online: [22_600, 23_200, 25_500, 26_600, 27_200, 29_500],
})

const SIGNUPS: Row[] = [
  { step: 'Visited the site', people: 48_000 },
  { step: 'Started sign-up', people: 19_200 },
  { step: 'Confirmed email', people: 8_100 },
  { step: 'Loaded a file', people: 6_900 },
  { step: 'Made a chart', people: 5_800 },
]

const TICKETS: Row[] = [9, 8, 6, 5, 5, 8, 14, 19, 26, 33, 31, 29, 27, 24, 22, 19, 21, 26, 38, 47, 54, 49, 34, 18]
  .map((tickets, hour) => ({ hour: `${hour}:00`, tickets, desk: hour >= 8 && hour < 18 ? 'Open' : 'Closed' }))

const SCOOPS = byMonth('flavour', 'scoops', {
  Vanilla: [4_100, 4_050, 4_200, 4_150, 4_100, 4_250],
  Chocolate: [3_600, 3_700, 3_550, 3_650, 3_700, 3_600],
  Pistachio: [1_500, 1_450, 1_550, 1_500, 1_600, 1_550],
  Yuzu: [0, 0, 0, 2_900, 4_800, 6_300],
})

/** Average wait per shop, in minutes. */
const SHOP_WAITS: Record<string, Record<string, number>> = {
  Downtown: { 'Mill Street': 3.1, 'Canal Row': 4.2, 'Foundry': 4.4, 'Arcade': 4.6, 'Exchange': 5.1, 'Bridge': 5.3, 'Old Post': 5.4, 'Market Hall': 6.2, 'Library': 3.9, 'Theatre': 4.5, 'Quay': 5.2, 'Station': 12.8 },
  Suburbs: { 'Oak Lane': 2.1, 'Hillside': 2.4, 'Greenway': 2.9, 'Orchard': 3, 'Lakeside': 3.2, 'Parkview': 3.3, 'Elm Court': 3.8, 'The Meadows': 4.1, 'Mapleton': 3.1, 'Birch End': 2.8 },
  Campus: { 'North Quad': 4.8, 'Union': 6.1, 'Law School': 5.2, 'Sports Hall': 5.9, 'Science Park': 9.7, 'Dorms': 6.4, 'Arts': 5.6 },
}
const CAFES: Row[] = Object.entries(SHOP_WAITS).flatMap(([area, shops]) =>
  Object.entries(shops).map(([shop, minutes]) => ({ shop, area, minutes })))

/** What an agent writes for a visual that no ready-made part covers: a 24-hour clock of tickets. */
const CLOCK_CODE = `
const size = Math.min(width, height), inner = size * 0.17
const r = d3.scaleRadial().domain([0, d3.max(data, d => d.tickets)]).range([inner, size / 2 - 4])
const a = d3.scaleBand().domain(d3.range(24)).range([0, 2 * Math.PI]).padding(0.06)
const g = svg.append('g').attr('transform', 'translate(' + width / 2 + ',' + height / 2 + ')')
g.selectAll('path').data(data).join('path')
  .attr('fill', d => d.desk === 'Open' ? theme.muted : theme.accent)
  .attr('fill-opacity', d => d.desk === 'Open' ? 0.45 : 1)
  .attr('d', d3.arc().innerRadius(inner).outerRadius(d => r(d.tickets)).cornerRadius(2)
    .startAngle((d, i) => a(i)).endAngle((d, i) => a(i) + a.bandwidth()))
g.selectAll('text').data([0, 6, 12, 18]).join('text')
  .attr('x', h => Math.sin(h / 12 * Math.PI) * inner * 0.7).attr('y', h => -Math.cos(h / 12 * Math.PI) * inner * 0.7)
  .attr('text-anchor', 'middle').attr('dominant-baseline', 'central')
  .attr('fill', theme.muted).attr('font-size', 11).text(h => h + ':00')`

/** A page built from blocks; the first two fields are the ones the chart tool always asks for. */
function page(x: string, y: string, title: string, kicker: string, dek: string, blocks: InfographicBlock[], source: string): ChartConfig {
  return { type: 'custom', xAxis: dimension(x), yAxis: measure(y), options: { title, source, customSpec: { kicker, dek, blocks } } }
}

const NEWCOMER = '{rise flavour by scoops over month}'

export const storyPages: StoryPage[] = [
  {
    id: 'why',
    tab: 'Revenue',
    question: 'Why did revenue fall?',
    theme: 'blanc',
    config: { type: 'custom', xAxis: dimension('month'), yAxis: measure('revenue'), seriesField: dimension('region'), options: { source: 'sample sales', customSpec: { story: 'why' } } },
    rows: SALES,
  },
  {
    id: 'leak',
    tab: 'Sign-ups',
    question: 'Where are we losing people?',
    theme: 'volt',
    config: { type: 'custom', xAxis: dimension('step'), yAxis: measure('people'), options: { source: 'sample sign-ups', customSpec: { story: 'leak' } } },
    rows: SIGNUPS,
  },
  {
    id: 'clock',
    tab: 'Night shift',
    question: 'When do support tickets come in?',
    theme: 'orbit',
    config: page('hour', 'tickets', 'Your busiest hour is after everyone has gone home', 'Support tickets by hour', 'Tickets peak at {top hour by tickets}. The desk closes at 18:00.', [
      { code: CLOCK_CODE, w: 'half', h: 340 },
      { stats: ['{max tickets} | tickets in the busiest hour', '{share tickets where desk=Closed} | arrive while the desk is closed'], w: 'half' },
    ], 'sample tickets'),
    rows: TICKETS,
  },
  {
    id: 'launch',
    tab: 'Ice cream',
    question: 'Did the new flavour pay off?',
    theme: 'sorbet',
    config: page('month', 'scoops', `${NEWCOMER} went from nothing to the best seller`, 'Scoops sold, Jan to Jun 2026', `It launched in April. In June it sold {sum scoops where month=2026-06, flavour=${NEWCOMER}} scoops, against {sum scoops where month=2026-06, flavour=Vanilla} of vanilla.`, [
      { chart: { type: 'line', x: 'month', y: 'scoops', series: 'flavour', highlight: ['Yuzu'], marks: [{ at: '2026-04', label: 'Yuzu launches' }] }, title: 'Scoops a month, by flavour', h: 300 },
      { dots: { by: 'flavour', y: 'scoops', highlight: ['Yuzu'] }, title: 'Of every 100 scoops since January', w: 'half' },
      { text: 'The regulars held steady, so **Yuzu** added sales instead of taking them. Total scoops rose {change scoops over month}.', w: 'half' },
    ], 'sample scoops'),
    rows: SCOOPS,
  },
  {
    id: 'swarm',
    tab: 'Coffee',
    question: 'Which shops keep people waiting?',
    theme: 'clay',
    config: page('shop', 'minutes', 'Most shops are quick. Two are not.', 'Minutes from order to coffee', 'The average wait is {avg minutes} minutes. At {top shop by minutes} it is {max minutes}.', [
      { swarm: { label: 'shop', y: 'minutes', by: 'area' }, title: 'One dot per shop' },
      { stats: ['{min minutes} | minutes at {low shop by minutes}, the quickest', '{avg minutes where area=Suburbs} | minutes on average in the suburbs', '{max minutes} | minutes at {top shop by minutes}, the slowest'] },
    ], 'sample cafés'),
    rows: CAFES,
  },
]

export function storyThemeName(page: StoryPage): string {
  return EXTENDED_THEMES[page.theme].label
}

export function storyThemeColors(page: StoryPage): { surface: string, ink: string, accent: string } {
  const { bg, fg, accent } = EXTENDED_THEMES[page.theme]
  return { surface: bg, ink: fg, accent }
}

export function storyTheme(page: StoryPage): D3ChartTheme {
  const id = page.theme as UnifiedThemeId
  return getD3ChartTheme(getChartLook(id, id), id)
}
