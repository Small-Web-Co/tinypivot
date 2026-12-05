import { describe, expect, it } from 'vitest'
import { DatasetStore } from '../../packages/mcp/src/store'
import { formatPivotSummary } from '../../packages/mcp/src/summary'
import { formatTerminalChart } from '../../packages/mcp/src/terminal-chart'
import { parseTinyPivotMessage } from '../../packages/paseo-plugin/shared/parser'

const rows = [
  { task: 'csv_query_cli', variant: 'pi-adapted', wall_s: 115.94, tokens: 4233 },
  { task: 'csv_query_cli', variant: 'stock', wall_s: 142.9, tokens: 5771 },
  { task: 'wal_kv_store', variant: 'pi-adapted', wall_s: 123.3, tokens: 4566 },
  { task: 'wal_kv_store', variant: 'stock', wall_s: 193.27, tokens: 7901 },
]

describe('paseo plugin TinyPivot card parser', () => {
  it('returns null for ordinary assistant messages and non-TinyPivot Markdown tables', () => {
    expect(parseTinyPivotMessage('Here is a normal answer with `code` and a list.')).toBeNull()
    expect(parseTinyPivotMessage('```text\nplain non-card text\n```')).toBeNull()
    expect(parseTinyPivotMessage('| a | b |\n| --- | --- |\n| 1 | 2 |')).toBeNull()
  })

  it('parses TinyPivot GFM Markdown pivot tables into native pivot blocks with Studio URL', () => {
    const ds = new DatasetStore().register({ name: 'Inkling 2 Mini Pi Bench', source: 'test', rows })
    const mdPivot = formatPivotSummary(
      ds,
      {
        rowFields: ['task'],
        columnFields: ['variant'],
        valueFields: [
          { field: 'wall_s', aggregation: 'sum' },
          { field: 'tokens', aggregation: 'sum' },
        ],
        showRowTotals: true,
        showColumnTotals: true,
      },
      'http://127.0.0.1:47317/s/bench',
      { showBranding: false },
    )
    const message = `The prefill ladder passed.\n\n${mdPivot}\n\nNext steps below.`
    const blocks = parseTinyPivotMessage(message)

    expect(blocks).not.toBeNull()
    expect(blocks?.map(b => b.kind)).toEqual(['markdown', 'pivot', 'markdown'])
    const pivot = blocks?.[1]
    expect(pivot?.kind).toBe('pivot')
    if (pivot?.kind === 'pivot') {
      expect(pivot.title).toContain('Inkling 2 Mini Pi Bench')
      expect(pivot.badge).toContain('Total ')
      expect(pivot.headers.some(h => h.includes('pi-adapted') && h.includes('wall_s'))).toBe(true)
      expect(pivot.headers.some(h => h.includes('pi-adapted') && h.includes('tokens'))).toBe(true)
      expect(pivot.rows).toHaveLength(2)
      expect(pivot.totalRow?.[0]).toBe('Total')
      expect(pivot.trendColIndex).toBeGreaterThan(0)
      expect(pivot.studioUrl).toBe('http://127.0.0.1:47317/s/bench')
    }
  })

  it('parses framed pivot cards alongside surrounding Markdown prose', () => {
    const ds = new DatasetStore().register({ name: 'Inkling 2 Mini Pi Bench', source: 'test', rows })
    const framedPivot = formatPivotSummary(
      ds,
      {
        rowFields: ['task'],
        columnFields: ['variant'],
        valueFields: [
          { field: 'wall_s', aggregation: 'sum' },
          { field: 'tokens', aggregation: 'sum' },
        ],
        showRowTotals: true,
        showColumnTotals: true,
      },
      'http://127.0.0.1:47317/s/bench',
      { framed: true, showBranding: false },
    )
    const message = `The prefill ladder passed cleanly.\n\n${framedPivot}\n\n### Details\n- Fast decode.`
    const blocks = parseTinyPivotMessage(message)

    expect(blocks).not.toBeNull()
    expect(blocks?.map(b => b.kind)).toEqual(['markdown', 'pivot', 'markdown'])
    const pivot = blocks?.[1]
    expect(pivot?.kind).toBe('pivot')
    if (pivot?.kind === 'pivot') {
      expect(pivot.title).toContain('Inkling 2 Mini Pi Bench')
      expect(pivot.headers[0]).toBe('task')
      expect(pivot.rows).toHaveLength(2)
      expect(pivot.totalRow?.[0]).toBe('Total')
      expect(pivot.trendColIndex).toBeGreaterThan(0)
      expect(pivot.studioUrl).toBe('http://127.0.0.1:47317/s/bench')
    }
  })

  it('parses open-right bar charts with trailing Studio links into native bar blocks', () => {
    const ds = new DatasetStore().register({
      name: 'MRR by Plan',
      source: 'test',
      rows: [
        { plan: 'Enterprise', mrr: 32400 },
        { plan: 'Business', mrr: 27600 },
        { plan: 'Starter', mrr: 18000 },
      ],
    })
    const card = formatTerminalChart(
      ds,
      {
        type: 'bar',
        xAxis: { field: 'plan', role: 'dimension' },
        yAxis: { field: 'mrr', role: 'measure', aggregation: 'sum' },
      },
      { companionUrl: 'http://127.0.0.1:47317/s/mrr', showBranding: false },
    )
    const blocks = parseTinyPivotMessage(`Summary:\n\n${card}`)
    expect(blocks).not.toBeNull()
    const bars = blocks?.find(b => b.kind === 'bars')
    expect(bars?.kind).toBe('bars')
    if (bars?.kind === 'bars') {
      expect(bars.title).toContain('MRR by Plan')
      expect(bars.items).toHaveLength(3)
      expect(bars.items[0].label).toBe('Enterprise')
      expect(bars.items[0].ratio).toBe(1)
      expect(bars.items[2].ratio).toBeLessThan(1)
      expect(bars.studioUrl).toBe('http://127.0.0.1:47317/s/mrr')
      expect(bars.stats).toContain('Peak:')
    }
  })

  it('keeps long series names intact in open grouped bars so mobile shows full labels', () => {
    // Regression: open cards capped bar labels at 14 columns, so Paseo rendered
    // "Qwen4 Loop T…" even though its native layout had room for the full name.
    const ds = new DatasetStore().register({
      name: 'Private Bench',
      source: 'test',
      rows: [
        { task: 'csv_query_cli', model: 'Qwen4 Loop Test', score: 91.7 },
        { task: 'csv_query_cli', model: 'Inkling 2 Mini', score: 66.7 },
        { task: 'csv_query_cli', model: 'Inkling 2 Small', score: 100 },
        { task: 'wal_kv_store', model: 'Qwen4 Loop Test', score: 74.2 },
        { task: 'wal_kv_store', model: 'Inkling 2 Mini', score: 81.3 },
        { task: 'wal_kv_store', model: 'Inkling 2 Small', score: 88.9 },
      ],
    })
    const card = formatTerminalChart(
      ds,
      {
        type: 'bar',
        xAxis: { field: 'task', role: 'dimension' },
        yAxis: { field: 'score', role: 'measure', aggregation: 'avg' },
        seriesField: { field: 'model', role: 'dimension' },
      },
      { companionUrl: 'http://127.0.0.1:47317/s/bench', showBranding: false },
    )

    // The card text is all Paseo ever sees: full names must survive truncation.
    expect(card).toContain('Qwen4 Loop Test')
    expect(card).toContain('Inkling 2 Mini')
    expect(card).toContain('Inkling 2 Small')

    const blocks = parseTinyPivotMessage(card)
    const bars = blocks?.find(b => b.kind === 'bars')
    expect(bars?.kind).toBe('bars')
    if (bars?.kind === 'bars') {
      const labels = bars.items.map(item => item.label)
      expect(labels).toContain('Qwen4 Loop Test')
      expect(labels).toContain('Inkling 2 Mini')
      expect(labels).toContain('Inkling 2 Small')
      expect(labels.some(label => label.includes('…'))).toBe(false)
      expect(bars.items.every(item => item.ratio > 0)).toBe(true)
    }
  })

  it('parses Braille line charts into monospace blocks so mobile forces Menlo/monospace', () => {
    const ds = new DatasetStore().register({
      name: 'Monthly Revenue',
      source: 'test',
      rows: [
        { month: '2026-01', revenue: 100 },
        { month: '2026-02', revenue: 150 },
        { month: '2026-03', revenue: 240 },
        { month: '2026-04', revenue: 310 },
      ],
    })
    const card = formatTerminalChart(
      ds,
      {
        type: 'line',
        xAxis: { field: 'month', role: 'dimension' },
        yAxis: { field: 'revenue', role: 'measure', aggregation: 'sum' },
      },
      { companionUrl: 'http://127.0.0.1:47317/s/rev', showBranding: false },
    )
    const blocks = parseTinyPivotMessage(card)
    expect(blocks).toHaveLength(1)
    const mono = blocks?.[0]
    expect(mono?.kind).toBe('monospace')
    if (mono?.kind === 'monospace') {
      expect(mono.title).toContain('Monthly Revenue')
      expect(mono.lines.some(line => /[\u2800-\u28FF]/.test(line))).toBe(true)
      expect(mono.studioUrl).toBe('http://127.0.0.1:47317/s/rev')
    }
  })
})
