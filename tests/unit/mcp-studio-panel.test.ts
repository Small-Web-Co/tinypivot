import type { StudioSnapshot } from '../../packages/mcp/src/studio-protocol'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StudioPanel } from '../../packages/mcp/app/StudioPanel'

;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0)
    cleanups.pop()?.()
})

function makeSnapshot(steps: StudioSnapshot['steps']): StudioSnapshot {
  return {
    version: 1,
    sessionId: 'sess-1',
    liveSessionId: 'sess-1',
    activeDatasetId: 'sales_q4',
    loadedIds: ['sales_q4'],
    steps,
    sessions: [],
    history: [],
    historyEnabled: true,
    connectors: [{ id: 'duckdb', label: 'DuckDB', dialect: 'duckdb' }],
    agent: { name: 'Claude', live: ['mcp'], busy: false },
  }
}

function renderPanel(props: React.ComponentProps<typeof StudioPanel>) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(React.createElement(StudioPanel, props))
  })
  const rerender = (nextProps: React.ComponentProps<typeof StudioPanel>) => {
    act(() => {
      root.render(React.createElement(StudioPanel, nextProps))
    })
  }
  cleanups.push(() => {
    act(() => { root.unmount() })
    container.remove()
  })
  return { container, rerender }
}

describe('studioPanel chat UX, auto-open last question, and Data Check modal', () => {
  it('auto-opens the last question even when activeStepId points to an earlier run, and auto-opens newly arriving questions', () => {
    const step1 = {
      id: 's1',
      at: '2026-12-02T12:00:00Z',
      actor: 'user' as const,
      tool: 'note',
      why: 'First question about revenue',
    }
    const step2 = {
      id: 's2',
      at: '2026-12-02T12:00:05Z',
      actor: 'agent' as const,
      tool: 'query',
      datasetId: 'sales_q4',
      datasetName: 'Sales Q4',
      rows: 42,
      sql: 'SELECT region, SUM(revenue) AS rev FROM sales GROUP BY region',
      fingerprint: { rows: 42, hash: 'abcdef1234567890' },
    }
    const step3 = {
      id: 's3',
      at: '2026-12-02T12:01:00Z',
      actor: 'user' as const,
      tool: 'note',
      why: 'Second (latest) question about margin',
    }
    const step4 = {
      id: 's4',
      at: '2026-12-02T12:01:10Z',
      actor: 'agent' as const,
      tool: 'reply',
      why: 'Margin reached $142,350 across 4 regions, up 14.2% QoQ and 999999 projected.',
      claims: [
        { text: '$142,350', value: 142350, status: 'found' as const, where: 'sales_q4.revenue total' },
        { text: '14.2%', value: 14.2, status: 'unchecked' as const },
        { text: '999999', value: 999999, status: 'not-found' as const },
      ],
    }

    const baseProps: React.ComponentProps<typeof StudioPanel> = {
      snapshot: makeSnapshot([step1, step2, step3, step4]),
      activeDatasetId: 'sales_q4',
      activeStepId: 's2', // belongs to the FIRST run — latest run should still auto-open!
      attachment: null,
      onClearAttachment: vi.fn(),
      notify: vi.fn(),
      busy: false,
      onOpenStep: vi.fn(),
      onEditSql: vi.fn(),
      onNewSql: vi.fn(),
      onOpenHistory: vi.fn(),
      onSelectSession: vi.fn(),
      onTogglePinSession: vi.fn(),
      agentSide: 'left',
      agentDock: 'left',
      onToggleAgentSide: vi.fn(),
      onDockAgentOuter: vi.fn(),
    }

    const { container, rerender } = renderPanel(baseProps)
    const heads = container.querySelectorAll<HTMLButtonElement>('.tp-run-head')
    expect(heads).toHaveLength(2)
    expect(heads[0].getAttribute('aria-expanded')).toBe('false')
    expect(heads[1].getAttribute('aria-expanded')).toBe('true')

    // User clicks the first run to inspect it
    act(() => { heads[0].click() })
    expect(container.querySelectorAll('.tp-run-head')[0].getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('.tp-run-head')[1].getAttribute('aria-expanded')).toBe('false')

    // A brand new 3rd question arrives -> auto-opens the new last question!
    const step5 = {
      id: 's5',
      at: '2026-12-02T12:02:00Z',
      actor: 'user' as const,
      tool: 'note',
      why: 'Third question just asked',
    }
    rerender({ ...baseProps, snapshot: makeSnapshot([step1, step2, step3, step4, step5]) })
    const updatedHeads = container.querySelectorAll<HTMLButtonElement>('.tp-run-head')
    expect(updatedHeads).toHaveLength(3)
    expect(updatedHeads[2].getAttribute('aria-expanded')).toBe('true')
    expect(updatedHeads[0].getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps raw "X of Y numbers found in the data" out of chat prose and opens a Data Check & Confidence modal on demand', () => {
    const onDockAgentOuter = vi.fn()
    const snapshot = makeSnapshot([
      {
        id: 's1',
        at: '2026-12-02T12:00:00Z',
        actor: 'user',
        tool: 'note',
        why: 'Break down Q4 sales',
      },
      {
        id: 's2',
        at: '2026-12-02T12:00:05Z',
        actor: 'agent',
        tool: 'query',
        datasetId: 'sales_q4',
        datasetName: 'Sales Q4',
        rows: 120,
        sql: 'SELECT region, SUM(revenue) AS rev FROM sales GROUP BY region',
        fingerprint: { rows: 120, hash: 'deadbeef12345678' },
      },
      {
        id: 's3',
        at: '2026-12-02T12:00:08Z',
        actor: 'agent',
        tool: 'reply',
        why: 'Total revenue was $142,350 (+14.2%), vs target $150,000.',
        claims: [
          { text: '$142,350', value: 142350, status: 'found', where: 'sales_q4.rev total' },
          { text: '14.2%', value: 14.2, status: 'unchecked' },
          { text: '$150,000', value: 150000, status: 'not-found' },
        ],
      },
    ])

    const { container } = renderPanel({
      snapshot,
      activeDatasetId: 'sales_q4',
      activeStepId: 's2',
      attachment: null,
      onClearAttachment: vi.fn(),
      notify: vi.fn(),
      busy: false,
      onOpenStep: vi.fn(),
      onEditSql: vi.fn(),
      onNewSql: vi.fn(),
      onOpenHistory: vi.fn(),
      onSelectSession: vi.fn(),
      onTogglePinSession: vi.fn(),
      agentSide: 'left',
      agentDock: 'left',
      onToggleAgentSide: vi.fn(),
      onDockAgentOuter,
    })

    // No raw "1 of 2 numbers found in the data" or "1/2 numbers" surfaced inline
    expect(container.textContent).not.toContain('found in the data')
    expect(container.textContent).not.toContain('1/2 numbers')
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    // Click Data check button -> opens the Data Check & Confidence popup modal
    const verifyBtn = container.querySelector<HTMLButtonElement>('.tp-verify-trigger')
    expect(verifyBtn).not.toBeNull()
    act(() => { verifyBtn!.click() })

    const modal = container.querySelector('[role="dialog"]')
    expect(modal).not.toBeNull()
    expect(modal?.textContent).toContain('Data Check & Confidence')
    expect(modal?.textContent).toContain('$142,350')
    expect(modal?.textContent).toContain('sales_q4.rev total')
    expect(modal?.textContent).toContain('14.2%')
    expect(modal?.textContent).toContain('$150,000')
    expect(modal?.textContent).toContain('#deadbeef')

    // Escape closes the modal cleanly
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(container.querySelector('[role="dialog"]')).toBeNull()

    // Dock position menu lets user arrange Agent Chat to top/bottom/left/right
    const dockBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Arrange Agent Chat position"]')
    expect(dockBtn).not.toBeNull()
    act(() => { dockBtn!.click() })
    const dockTop = Array.from(container.querySelectorAll<HTMLButtonElement>('.tp-agent-dock-popover button'))
      .find(b => b.textContent?.includes('Dock Top'))
    expect(dockTop).not.toBeNull()
    act(() => { dockTop!.click() })
    expect(onDockAgentOuter).toHaveBeenCalledWith('top')
  })
})
