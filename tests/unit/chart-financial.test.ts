import type { ChartConfig } from '../../packages/core/src/types'
import { describe, expect, it } from 'vitest'
import { computeSma, extractOhlcData, mountD3Chart } from '../../packages/core/src/d3/index'
import {
  applySeriesValueTransform,
  CHART_TYPES,
  getChartLook,
  getD3ChartTheme,
  groupChartTypesByCategory,
  processChartData,
  resolveChartType,
} from '../../packages/core/src/index'
import { suggestVisualConfigs } from '../../packages/mcp/src/store'

function makeStockRows(count = 30) {
  let price = 118
  return Array.from({ length: count }, (_, i) => {
    const day = String((i % 28) + 1).padStart(2, '0')
    const month = String(10 + Math.floor(i / 28)).padStart(2, '0')
    const delta = Math.sin(i * 0.45) * 3.2 + 0.85
    const open = Number(price.toFixed(2))
    const close = Number((price + delta).toFixed(2))
    const high = Number((Math.max(open, close) + 1.8).toFixed(2))
    const low = Number((Math.min(open, close) - 1.5).toFixed(2))
    const volume = Math.round(42_000_000 + Math.abs(delta) * 9_500_000)
    price = close
    return { date: `2026-${month}-${day}`, open, high, low, close, volume }
  })
}

describe('stock analysis charting & categorized chart dropdown helpers', () => {
  it('resolves candlestick aliases and categorizes every registered chart type', () => {
    expect(resolveChartType('candlestick')).toBe('candlestick')
    expect(resolveChartType('OHLC')).toBe('candlestick')
    expect(resolveChartType('stock')).toBe('candlestick')

    const groups = groupChartTypesByCategory()
    const total = groups.reduce((acc, g) => acc + g.items.length, 0)
    expect(total).toBe(CHART_TYPES.length)
    expect(groups.some(g => g.category === 'financial' && g.items.some(i => i.type === 'candlestick'))).toBe(true)

    const filtered = groupChartTypesByCategory('stock')
    expect(filtered).toHaveLength(1)
    expect(filtered[0].items.map(i => i.type)).toContain('candlestick')
  })

  it('computes SMAs and extracts OHLCV data cleanly', () => {
    expect(computeSma([10, 20, 30, 40, 50], 3)).toEqual([null, null, 20, 30, 40])

    const rows = makeStockRows(30)
    const config: ChartConfig = {
      type: 'candlestick',
      xAxis: { field: 'date', role: 'temporal' },
      yAxis: { field: 'close', role: 'measure', aggregation: 'avg' },
    }
    const ohlc = extractOhlcData(rows, config)
    expect(ohlc.bars).toHaveLength(30)
    expect(ohlc.hasVolume).toBe(true)
    expect(ohlc.movingAverages.map(m => m.window)).toEqual([10, 20])
  })

  it('mounts a D3 candlestick chart with candles, wicks, SMA curves, and volume sub-panel', () => {
    const container = document.createElement('div')
    Object.defineProperty(container, 'clientWidth', { value: 820 })
    Object.defineProperty(container, 'clientHeight', { value: 420 })
    document.body.appendChild(container)

    const config: ChartConfig = {
      type: 'candlestick',
      xAxis: { field: 'date', role: 'temporal' },
      yAxis: { field: 'close', role: 'measure', aggregation: 'avg' },
      options: { title: 'ACME Daily OHLC', movingAverages: [5, 10], showVolume: true, animated: false },
    }
    const handle = mountD3Chart(container, {
      config,
      data: makeStockRows(24),
      theme: getD3ChartTheme(getChartLook('light', 'paper'), 'paper'),
      animate: false,
    })

    expect(container.querySelectorAll('g.vpg-candle')).toHaveLength(24)
    expect(container.querySelectorAll('svg path').length).toBeGreaterThanOrEqual(2) // SMA 5 + SMA 10
    expect(container.textContent).toContain('VOL')

    handle.destroy()
    container.remove()
  })

  it('transforms line/area series to indexed100, pctChange, and drawdown', () => {
    const data = [
      { day: 'D1', close: 100 },
      { day: 'D2', close: 120 },
      { day: 'D3', close: 90 },
      { day: 'D4', close: 150 },
    ]
    const base: ChartConfig = {
      type: 'line',
      xAxis: { field: 'day', role: 'dimension' },
      yAxis: { field: 'close', role: 'measure', aggregation: 'avg' },
      options: { sortOrder: 'data' },
    }

    const indexed = processChartData(data, { ...base, options: { ...base.options, valueTransform: 'indexed100' } })
    expect(indexed.series[0].data).toEqual([100, 120, 90, 150])

    const pct = processChartData(data, { ...base, options: { ...base.options, valueTransform: 'pctChange' } })
    expect(pct.series[0].data).toEqual([0, 20, -10, 50])

    const dd = processChartData(data, { ...base, options: { ...base.options, valueTransform: 'drawdown' } })
    expect(dd.series[0].data).toEqual([0, 0, -25, 0])

    expect(applySeriesValueTransform([{ name: 'A', data: [50, 75] }], 'indexed100')[0].data).toEqual([100, 150])
  })

  it('auto-suggests candlestick in MCP store when OHLC columns are present', () => {
    const suggestion = suggestVisualConfigs([
      { name: 'date', type: 'date', nullCount: 0, distinctCount: 30, sampleValues: ['2026-10-01'] },
      { name: 'open', type: 'number', nullCount: 0, distinctCount: 30, sampleValues: [120] },
      { name: 'high', type: 'number', nullCount: 0, distinctCount: 30, sampleValues: [125] },
      { name: 'low', type: 'number', nullCount: 0, distinctCount: 30, sampleValues: [118] },
      { name: 'close', type: 'number', nullCount: 0, distinctCount: 30, sampleValues: [123] },
      { name: 'volume', type: 'number', nullCount: 0, distinctCount: 30, sampleValues: [54000000] },
    ], 'NVDA')

    expect(suggestion.chartConfig?.type).toBe('candlestick')
    expect(suggestion.chartConfig?.openField).toBe('open')
    expect(suggestion.chartConfig?.closeField).toBe('close')
    expect(suggestion.chartConfig?.volumeField).toBe('volume')
  })
})
