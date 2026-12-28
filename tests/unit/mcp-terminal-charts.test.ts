import { describe, expect, it } from 'vitest'
import { renderSpacedBar, visualWidth } from '../../packages/mcp/src/card'
import { chartConfigFromPivot, DatasetStore, suggestVisualConfigs } from '../../packages/mcp/src/store'
import { formatPivotColumnHeader, formatPivotSummary } from '../../packages/mcp/src/summary'
import { formatTerminalChart } from '../../packages/mcp/src/terminal-chart'

const rows = ['Starter', 'Team', 'Business', 'Enterprise'].flatMap((plan, p) =>
  Array.from({ length: 12 }, (_, m) => ({ month: `2026-${String(m + 1).padStart(2, '0')}`, plan, mrr: 1000 + p * 400 + m * 50, seats: (p + 1) * (m + 1) })))
const ds = new DatasetStore().register({ name: 'Acme', source: 'test', rows })
const month = { field: 'month', role: 'dimension' as const }
const plan = { field: 'plan', role: 'dimension' as const }
const mrr = { field: 'mrr', role: 'measure' as const, aggregation: 'sum' as const }

/** Every line of a card is the same width, so its frame lines up in any terminal. */
function expectSquare(card: string) {
  const lines = card.split('\n').filter(line => /^[╭│├╰]/.test(line))
  expect(new Set(lines.map(visualWidth)).size).toBe(1)
}

describe('terminal chart kinds', () => {
  it('draws single-series bars ¾ high in whole cells, so neighbouring bars have a gap', () => {
    expect(renderSpacedBar(0.5, 10)).toBe('▆▆▆▆▆')
    expect(renderSpacedBar(0.01, 10)).toBe('▆')
    expect(renderSpacedBar(0, 10)).toBe('')
    expect(formatTerminalChart(ds, { type: 'bar', xAxis: plan, yAxis: mrr }, { raw: true })).not.toMatch(/[█▉▊▋▌▍▎▏]/)
  })

  it('draws a pie as shares of the whole, largest first', () => {
    const card = formatTerminalChart(ds, { type: 'pie', xAxis: plan, yAxis: mrr }, { raw: true })
    expect(card).toContain('rows · Pie')
    expect(card.indexOf('Enterprise')).toBeLessThan(card.indexOf('Starter'))
    expect(card).toMatch(/Largest: Enterprise \(\d+\.\d%\)/)
    expectSquare(card)
  })

  it('draws a bar with a series as grouped bars, one row per series', () => {
    const card = formatTerminalChart(ds, { type: 'bar', xAxis: month, yAxis: mrr, seriesField: plan }, { raw: true })
    expect(card).toContain('rows · Grouped Bar')
    expect(card).toContain('  Starter')
    expectSquare(card)
  })

  it('reports grouped bars per bar, never adding series together', () => {
    const roles = ['Analyst', 'Manager']
    const people = Array.from({ length: 40 }, (_, i) => ({ role: roles[i % 2], year: i % 4 < 2 ? 2025 : 2026, utilization: 60 + (i % 7) * 4 }))
    const team = new DatasetStore().register({ name: 'Acme team', source: 'test', rows: people })
    const avgUtilization = { field: 'utilization', role: 'measure' as const, aggregation: 'avg' as const }
    const card = formatTerminalChart(team, { type: 'bar', xAxis: { field: 'role', role: 'dimension' }, yAxis: avgUtilization, seriesField: { field: 'year', role: 'dimension' } }, { raw: true })

    const averages = [...card.matchAll(/^│\s+20(?:25|26)\s+│[^0-9\n]*([0-9.]+)/gm)].map(match => Number(match[1]))
    expect(averages).toHaveLength(4)
    expect(Math.max(...averages)).toBeLessThan(100)
    expect(card).toMatch(/Range [0-9.]+–[0-9.]+ · 4 bars/)
    expect(card).toMatch(/Peak: (Analyst|Manager) · 202[56] \([0-9.]+\)/)
    expect(card).not.toMatch(/\(1\d{2}(\.\d)?\)/)
  })

  it('draws averages asked for as stacked bars side by side instead', () => {
    const avgMrr = { ...mrr, aggregation: 'avg' as const }
    expect(formatTerminalChart(ds, { type: 'stackedBar', xAxis: month, yAxis: avgMrr, seriesField: plan }, { raw: true })).toContain('rows · Grouped Bar')
  })

  it('says why a scatter with a category on x is shown as bars', () => {
    const card = formatTerminalChart(ds, { type: 'scatter', xAxis: plan, yAxis: mrr }, { raw: true })
    expect(card).toContain('rows · Bar')
    expect(card).toContain('plan is not numeric')
  })

  it('plots a scatter per series', () => {
    const card = formatTerminalChart(ds, { type: 'scatter', xAxis: { field: 'seats', role: 'measure' }, yAxis: mrr, seriesField: plan }, { raw: true })
    expect(card).toContain('rows · Scatter')
    expect(card).toContain('● Starter')
  })

  it('keeps stacked bars stacked', () => {
    expect(formatTerminalChart(ds, { type: 'stackedBar', xAxis: month, yAxis: mrr, seriesField: plan }, { raw: true })).toContain('rows · Stacked Bar')
  })

  it('shades a heatmap by value', () => {
    const card = formatTerminalChart(ds, { type: 'heatmap', xAxis: month, yAxis: mrr, seriesField: plan }, { raw: true })
    expect(card).toContain('rows · Heatmap')
    expect(card).toMatch(/· low .* █ high/)
    expectSquare(card)
  })

  it('plots a scatter of two measures', () => {
    const card = formatTerminalChart(ds, { type: 'scatter', xAxis: { field: 'seats', role: 'measure' }, yAxis: mrr, seriesField: plan }, { raw: true })
    expect(card).toContain('rows · Scatter')
    expect(card).toContain('48 points')
    expectSquare(card)
  })

  it('colours each line of a multi-series chart with its own series colour', () => {
    const card = formatTerminalChart(ds, { type: 'line', xAxis: month, yAxis: mrr, seriesField: plan }, { raw: true, colorTheme: 'crt-amber' })
    // The amber palette's first two series colours both appear on the plot rows.
    const plotRows = card.split('\n').filter(line => line.includes('┤') || line.includes('│\u001B[0m\u001B[38'))
    const text = plotRows.join('\n')
    expect(text).toContain('\u001B[38;2;255;176;0m')
    expect(text).toContain('\u001B[38;2;255;122;26m')
  })

  it('auto-formats currency and compact billions ($4.24B) from measure names', () => {
    const revDs = new DatasetStore().register({
      name: 'Annual Net Sales',
      source: 'test',
      rows: [
        { year: '2024', net_sales: 3_120_000_000 },
        { year: '2025', net_sales: 4_240_000_000 },
      ],
    })
    const card = formatTerminalChart(revDs, {
      type: 'bar',
      xAxis: { field: 'year', role: 'dimension' },
      yAxis: { field: 'net_sales', role: 'measure', aggregation: 'sum' },
    }, { raw: true })
    expect(card).toContain('$4.24B')
    expect(card).toContain('$7.36B')
    expectSquare(card)
  })

  it('keeps multi-level pivot column headers distinct when prefixes match and renders Markdown tables in chat', () => {
    expect(formatPivotColumnHeader(['pi-adapted', 'wall_s'], 12)).not.toBe(formatPivotColumnHeader(['pi-adapted', 'tokens'], 12))
    expect(formatPivotColumnHeader(['pi-adapted', 'wall_s'], 12)).toContain('wall_s')
    expect(formatPivotColumnHeader(['pi-adapted', 'tokens'], 12)).toContain('tokens')

    const bench = new DatasetStore().register({
      name: 'Inkling 2 Mini Pi Bench',
      source: 'test',
      rows: [
        { task: 'csv_query_cli', variant: 'pi-adapted', wall_s: 115.94, tokens: 4233 },
        { task: 'csv_query_cli', variant: 'stock', wall_s: 142.9, tokens: 5771 },
        { task: 'wal_kv_store', variant: 'pi-adapted', wall_s: 123.3, tokens: 4566 },
        { task: 'wal_kv_store', variant: 'stock', wall_s: 193.27, tokens: 7901 },
      ],
    })
    const pivotCfg = {
      rowFields: ['task'],
      columnFields: ['variant'],
      valueFields: [
        { field: 'wall_s', aggregation: 'sum' as const },
        { field: 'tokens', aggregation: 'sum' as const },
      ],
      showRowTotals: true,
      showColumnTotals: true,
    }

    const chatPivot = formatPivotSummary(bench, pivotCfg, 'http://127.0.0.1:47317/s/bench')
    expect(chatPivot).not.toContain('```text')
    expect(chatPivot).toContain('| task |')
    expect(chatPivot).toContain('pi-adapted · wall_s')
    expect(chatPivot).toContain('pi-adapted · tokens')
    expect(chatPivot).toContain('Studio: http://127.0.0.1:47317/s/bench')

    const piPivot = formatPivotSummary(bench, pivotCfg, 'http://127.0.0.1:47317/s/bench', { shownBy: 'pi' })
    expect(piPivot).toContain('```text')
    expect(piPivot).toContain('╭─')
    expect(piPivot).toContain('wall_s')
    expect(piPivot).toContain('tokens')
  })

  it('draws open-right compact chart cards in chat mode without trailing right borders', () => {
    const card = formatTerminalChart(ds, { type: 'bar', xAxis: plan, yAxis: mrr }, { companionUrl: 'http://127.0.0.1:47317/s/demo', showBranding: false })
    expect(card).toContain('```text\n╭─')
    expect(card).not.toContain('─╮')
    expect(card).not.toContain('─╯')
    expect(card).toContain('\nStudio: http://127.0.0.1:47317/s/demo')
    const fenced = card.match(/```text\n([\s\S]*?)\n```/)?.[1] ?? ''
    const lines = fenced.split('\n')
    const dividerIdx = lines.findIndex(l => l.startsWith('├'))
    expect(dividerIdx).toBeGreaterThan(1)
    for (const line of lines.slice(1, dividerIdx)) {
      expect(visualWidth(line)).toBeLessThanOrEqual(60)
    }
  })

  it('gives long bar labels room in open cards instead of ellipsizing them', () => {
    const longDs = new DatasetStore().register({
      name: 'Long Labels',
      source: 'test',
      rows: [
        { model: 'Qwen4 Loop Test', score: 91.7 },
        { model: 'Inkling 2 Medium', score: 85 },
        { model: 'Inkling 2 Small', score: 100 },
      ],
    })
    const card = formatTerminalChart(
      longDs,
      { type: 'bar', xAxis: { field: 'model', role: 'dimension' }, yAxis: { field: 'score', role: 'measure', aggregation: 'avg' } },
      { showBranding: false },
    )
    expect(card).toContain('Qwen4 Loop Test')
    expect(card).toContain('Inkling 2 Medium')
    expect(card).toContain('▲ Peak: Inkling 2 Small (100)')
    expect(card).toContain('▼ Low: Inkling 2 Medium (85)')

    // Bar rows still fit the open card's 60-column budget; stats may run wider past the divider.
    const fenced = card.match(/```text\n([\s\S]*?)\n```/)?.[1] ?? ''
    const lines = fenced.split('\n')
    const dividerIdx = lines.findIndex(l => l.startsWith('├'))
    for (const line of lines.slice(1, dividerIdx))
      expect(visualWidth(line)).toBeLessThanOrEqual(60)
  })

  it('scales decimal proportion columns (0..1) to 100% instead of 1% in terminal charts', () => {
    const shareStore = new DatasetStore()
    const shareDs = shareStore.register({
      name: 'SLA Attainment',
      source: 'inline',
      rows: [
        { region: 'North America', attainment_rate: 1.0 },
        { region: 'EMEA', attainment_rate: 0.85 },
        { region: 'APAC', attainment_rate: 0.68 },
      ],
    })
    const card = formatTerminalChart(shareDs, {
      type: 'bar',
      xAxis: { field: 'region', role: 'dimension' },
      yAxis: { field: 'attainment_rate', role: 'measure', aggregation: 'avg' },
    }, { showBranding: false })
    expect(card).toContain('100%')
    expect(card).toContain('85%')
    expect(card).toContain('68%')
    expect(card).not.toMatch(/\b1%/)
  })

  it('opens a file with many dates on a line of its money column, and raw timestamps on categories', () => {
    const columns = (dates: number) => [
      { name: 'order_date', type: 'date' as const, distinctCount: dates, sampleValues: ['2026-01-01'] },
      { name: 'region', type: 'string' as const, distinctCount: 4, sampleValues: ['East', 'West'] },
      { name: 'units', type: 'number' as const, distinctCount: 9, sampleValues: ['1'] },
      { name: 'revenue', type: 'number' as const, distinctCount: 900, sampleValues: ['10.5'] },
    ]
    const daily = suggestVisualConfigs(columns(336), 'orders.csv')
    expect(daily.chartConfig).toMatchObject({ type: 'line', xAxis: { field: 'order_date' }, yAxis: { field: 'revenue' } })
    expect(daily.chartConfig?.seriesField).toBeUndefined()
    expect(daily.pivotConfig?.rowFields).toEqual(['region'])

    const timestamps = suggestVisualConfigs(columns(1000), 'orders.csv')
    expect(timestamps.chartConfig).toMatchObject({ type: 'bar', xAxis: { field: 'region' }, yAxis: { field: 'revenue' } })

    // A year of months still reads best as stacked bars.
    const monthly = suggestVisualConfigs(columns(12), 'orders.csv')
    expect(monthly.chartConfig).toMatchObject({ type: 'stackedBar', xAxis: { field: 'order_date' }, seriesField: { field: 'region' } })
  })

  it('defaults non-additive rate/percent columns to avg and grouped bars instead of summing and stacking', () => {
    const suggested = suggestVisualConfigs([
      { name: 'region', type: 'string', distinctCount: 4, nullCount: 0, sampleValues: ['NA', 'EMEA'] },
      { name: 'channel', type: 'string', distinctCount: 3, nullCount: 0, sampleValues: ['Direct', 'Partner'] },
      { name: 'margin_pct', type: 'number', distinctCount: 12, nullCount: 0, sampleValues: ['0.68', '0.72'] },
    ], 'Margins')
    expect(suggested.chartConfig?.yAxis?.aggregation).toBe('avg')
    expect(suggested.chartConfig?.type).toBe('bar')
    expect(suggested.chartConfig?.options?.stacked).toBe(false)
    expect(suggested.pivotConfig?.valueFields?.[0]?.aggregation).toBe('avg')

    const fromAvgPivot = chartConfigFromPivot({
      rowFields: ['region'],
      columnFields: ['channel'],
      valueFields: [{ field: 'margin_pct', aggregation: 'avg' }],
    }, 'Margins')
    expect(fromAvgPivot?.type).toBe('bar')
    expect(fromAvgPivot?.options?.stacked).toBe(false)
  })
})
