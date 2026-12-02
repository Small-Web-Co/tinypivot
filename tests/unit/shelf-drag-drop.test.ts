import type { ChartConfig } from '@smallwebco/tinypivot-core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChartBuilder } from '../../packages/react/src/components/ChartBuilder'
import { PivotSkeleton } from '../../packages/react/src/components/PivotSkeleton'

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-apexcharts', () => ({
  default: () => React.createElement('div', { className: 'mock-apex-chart' }),
}))

function createDataTransfer() {
  const store = new Map<string, string>()
  return {
    effectAllowed: 'all',
    dropEffect: 'move',
    setData: (type: string, value: string) => { store.set(type, value) },
    getData: (type: string) => store.get(type) ?? '',
  }
}

function dispatchDrag(target: Element, type: 'dragstart' | 'dragover' | 'drop' | 'dragend', dataTransfer: ReturnType<typeof createDataTransfer>) {
  const event = new Event(type, { bubbles: true, cancelable: true }) as Event & { dataTransfer: ReturnType<typeof createDataTransfer> }
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer })
  target.dispatchEvent(event)
}

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0)
    cleanups.pop()?.()
})

function mountReact(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(element)
  })
  cleanups.push(() => {
    act(() => root.unmount())
    host.remove()
  })
  return host
}

describe('pivot shelf pill drag-and-drop', () => {
  function setupPivot(overrides: Partial<React.ComponentProps<typeof PivotSkeleton>> = {}) {
    const callbacks = {
      onAddRowField: vi.fn(),
      onRemoveRowField: vi.fn(),
      onAddColumnField: vi.fn(),
      onRemoveColumnField: vi.fn(),
      onAddValueField: vi.fn(),
      onRemoveValueField: vi.fn(),
      onReorderRowFields: vi.fn(),
      onReorderColumnFields: vi.fn(),
    }
    const host = mountReact(
      React.createElement(PivotSkeleton, {
        rowFields: ['region', 'country'],
        columnFields: ['quarter'],
        valueFields: [{ field: 'revenue', aggregation: 'sum' }],
        isConfigured: true,
        draggingField: null,
        pivotResult: null,
        ...callbacks,
        ...overrides,
      }),
    )
    return { host, callbacks }
  }

  it('moves a placed Column pill when dragged onto the Rows shelf', () => {
    const { host, callbacks } = setupPivot()
    const colChip = host.querySelector('.vpg-column-chip')!
    const rowZone = host.querySelector('.vpg-row-zone')!
    const dt = createDataTransfer()

    act(() => dispatchDrag(colChip, 'dragstart', dt))
    act(() => dispatchDrag(rowZone, 'dragover', dt))
    act(() => dispatchDrag(rowZone, 'drop', dt))

    expect(callbacks.onRemoveColumnField).toHaveBeenCalledWith('quarter')
    expect(callbacks.onAddRowField).toHaveBeenCalledWith('quarter')
  })

  it('moves a placed Row pill even when dropped directly on an existing Column pill', () => {
    const { host, callbacks } = setupPivot()
    const rowChip = host.querySelector('.vpg-row-chip')!
    const colChip = host.querySelector('.vpg-column-chip')!
    const dt = createDataTransfer()

    act(() => dispatchDrag(rowChip, 'dragstart', dt))
    act(() => dispatchDrag(colChip, 'dragover', dt))
    act(() => dispatchDrag(colChip, 'drop', dt))

    expect(callbacks.onRemoveRowField).toHaveBeenCalledWith('region')
    expect(callbacks.onAddColumnField).toHaveBeenCalledWith('region')
  })

  it('moves a placed Value pill when dragged onto the Columns shelf', () => {
    const { host, callbacks } = setupPivot()
    const valueChip = host.querySelector('.vpg-value-chip') as HTMLElement
    const colZone = host.querySelector('.vpg-column-zone')!
    const dt = createDataTransfer()

    expect(valueChip.getAttribute('draggable')).toBe('true')
    act(() => dispatchDrag(valueChip, 'dragstart', dt))
    act(() => dispatchDrag(colZone, 'dragover', dt))
    act(() => dispatchDrag(colZone, 'drop', dt))

    expect(callbacks.onRemoveValueField).toHaveBeenCalledWith('revenue', 'sum')
    expect(callbacks.onAddColumnField).toHaveBeenCalledWith('revenue')
  })

  it('keeps same-shelf reordering working on Row pills', () => {
    const { host, callbacks } = setupPivot()
    const rowChips = host.querySelectorAll('.vpg-row-chip')
    const dt = createDataTransfer()

    act(() => dispatchDrag(rowChips[0], 'dragstart', dt))
    act(() => dispatchDrag(rowChips[1], 'dragover', dt))
    act(() => dispatchDrag(rowChips[1], 'drop', dt))

    expect(callbacks.onReorderRowFields).toHaveBeenCalledWith(['country', 'region'])
    expect(callbacks.onRemoveRowField).not.toHaveBeenCalled()
  })
})

describe('chart builder shelf pill drag-and-drop', () => {
  const sampleRows = [
    { region: 'North', quarter: 'Q1', revenue: 100, profit: 30 },
    { region: 'South', quarter: 'Q2', revenue: 200, profit: 75 },
  ]

  function setupChart(initialConfig: Partial<ChartConfig>) {
    const onConfigChange = vi.fn()
    const host = mountReact(
      React.createElement(ChartBuilder, {
        data: sampleRows,
        initialConfig,
        onConfigChange,
      }),
    )
    return { host, onConfigChange }
  }

  it('allows dragging a placed pill from one shelf to an empty shelf and swaps when target is occupied', () => {
    const { host, onConfigChange } = setupChart({
      type: 'bar',
      xAxis: { field: 'region', label: 'Region', role: 'dimension' },
      yAxis: { field: 'revenue', label: 'Revenue', role: 'measure', aggregation: 'sum' },
    })
    const zones = host.querySelectorAll('.vpg-chart-drop-zone')
    const xZone = zones[0] as HTMLElement
    const seriesZone = zones[2] as HTMLElement

    expect(xZone.getAttribute('draggable')).toBe('true')
    expect(seriesZone.getAttribute('draggable')).toBe('false')

    // Move X-Axis -> empty Series shelf
    const dt1 = createDataTransfer()
    act(() => dispatchDrag(xZone, 'dragstart', dt1))
    act(() => dispatchDrag(seriesZone, 'dragover', dt1))
    act(() => dispatchDrag(seriesZone, 'drop', dt1))

    const afterMove = onConfigChange.mock.calls.at(-1)?.[0] as ChartConfig
    expect(afterMove.seriesField?.field).toBe('region')
    expect(afterMove.xAxis).toBeUndefined()

    // Drop a dimension onto X-Axis, then swap X-Axis <-> Series
    const dimChips = host.querySelectorAll('.vpg-field-dimension')
    const quarterChip = [...dimChips].find(el => el.textContent?.includes('Quarter'))!
    const dt2 = createDataTransfer()
    act(() => dispatchDrag(quarterChip, 'dragstart', dt2))
    act(() => dispatchDrag(xZone, 'dragover', dt2))
    act(() => dispatchDrag(xZone, 'drop', dt2))

    const dt3 = createDataTransfer()
    act(() => dispatchDrag(xZone, 'dragstart', dt3))
    act(() => dispatchDrag(seriesZone, 'dragover', dt3))
    act(() => dispatchDrag(seriesZone, 'drop', dt3))

    const afterSwap = onConfigChange.mock.calls.at(-1)?.[0] as ChartConfig
    expect(afterSwap.seriesField?.field).toBe('quarter')
    expect(afterSwap.xAxis?.field).toBe('region')
  })

  it('removes a placed shelf pill when dragged back onto the fields panel', () => {
    const { host, onConfigChange } = setupChart({
      type: 'bar',
      xAxis: { field: 'region', label: 'Region', role: 'dimension' },
      yAxis: { field: 'revenue', label: 'Revenue', role: 'measure', aggregation: 'sum' },
      seriesField: { field: 'quarter', label: 'Quarter', role: 'dimension' },
    })
    const zones = host.querySelectorAll('.vpg-chart-drop-zone')
    const seriesZone = zones[2] as HTMLElement
    const fieldsPanel = host.querySelector('.vpg-chart-fields-panel')!
    const dt = createDataTransfer()

    act(() => dispatchDrag(seriesZone, 'dragstart', dt))
    act(() => dispatchDrag(fieldsPanel, 'dragover', dt))
    act(() => dispatchDrag(fieldsPanel, 'drop', dt))

    const afterRemove = onConfigChange.mock.calls.at(-1)?.[0] as ChartConfig
    expect(afterRemove.seriesField).toBeUndefined()
    expect(afterRemove.xAxis?.field).toBe('region')
  })
})
