import type { StudioSnapshot } from '../../packages/mcp/src/studio-protocol'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatCalloutTitle, resolveCalloutTone } from '../../packages/mcp/app/markdown'
import { DataFilterTracePanel } from '../../packages/mcp/app/SqlPane'
import { AnswerText, StudioPanel } from '../../packages/mcp/app/StudioPanel'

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

  it('parses generic GFM/Obsidian [!TYPE] callouts, adjacent callouts, nested lists, links, and strikethrough', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    cleanups.push(() => {
      act(() => { root.unmount() })
      container.remove()
    })

    const markdown = [
      '> [!BLUF] **North America drove $142,350** (up ~14% vs ~~$125,000~~).',
      '> [!SOURCE]',
      '> **Table:** `orders_2026`',
      '> - Q1–Q4 active accounts',
      '> - Excludes pending refunds',
      '',
      '> [!NOTE] Governed data',
      '> Use the [official spec](https://tiny-pivot.com/docs) and ignore [bad](javascript:alert(1)).',
      '',
      '> [!DATA_QUALITY]',
      '> Custom unknown token still renders cleanly.',
      '',
      '##### Minor Caveat',
      '> Plain blockquote line',
      '> - With nested bullet',
    ].join('\n')

    act(() => {
      root.render(React.createElement(AnswerText, {
        step: {
          id: 's-md',
          at: '2026-12-02T18:00:00Z',
          actor: 'agent',
          tool: 'reply',
          why: markdown,
          claims: [
            { text: '$142,350', value: 142350, status: 'found', where: 'orders_2026.rev' },
          ],
        },
      }))
    })

    const callouts = container.querySelectorAll<HTMLElement>('.tp-run-callout')
    expect(callouts).toHaveLength(4)

    // 1. Single-line [!BLUF] keeps headline as body, preserves verified claim mark, keeps ~14% literal, strikes ~~$125,000~~
    expect(callouts[0].dataset.callout).toBe('bluf')
    expect(callouts[0].classList.contains('is-info')).toBe(true)
    expect(callouts[0].querySelector('.tp-run-callout-title')?.textContent).toBe('BLUF')
    expect(callouts[0].querySelector('.tp-run-callout-body')?.textContent).toContain('$142,350')
    expect(callouts[0].querySelector('mark.tp-claim-found')?.textContent).toBe('$142,350')
    expect(callouts[0].querySelector('del')?.textContent).toBe('$125,000')
    expect(callouts[0].textContent).toContain('~14%')
    expect(callouts[0].textContent).not.toContain('[!BLUF]')

    // 2. Adjacent [!SOURCE] split into separate muted callout with nested bullet list
    expect(callouts[1].dataset.callout).toBe('source')
    expect(callouts[1].classList.contains('is-muted')).toBe(true)
    expect(callouts[1].querySelector('.tp-run-callout-title')?.textContent).toBe('Source')
    expect(callouts[1].querySelectorAll('.tp-run-callout-body li')).toHaveLength(2)

    // 3. [!NOTE] with custom title + safe https link + rejected javascript: link
    expect(callouts[2].dataset.callout).toBe('note')
    expect(callouts[2].querySelector('.tp-run-callout-title')?.textContent).toBe('Governed data')
    const links = callouts[2].querySelectorAll<HTMLAnchorElement>('a.tp-run-link')
    expect(links).toHaveLength(1)
    expect(links[0].getAttribute('href')).toBe('https://tiny-pivot.com/docs')
    expect(links[0].textContent).toBe('official spec')
    expect(callouts[2].textContent).toContain('[bad](javascript:alert(1))')

    // 4. Arbitrary unknown token humanizes cleanly and falls back to info tone
    expect(callouts[3].dataset.callout).toBe('data_quality')
    expect(callouts[3].classList.contains('is-info')).toBe(true)
    expect(callouts[3].querySelector('.tp-run-callout-title')?.textContent).toBe('Data Quality')

    // h5 heading + plain blockquote with nested list
    expect(container.querySelector('.tp-run-h5')?.textContent).toBe('Minor Caveat')
    const quote = container.querySelector('blockquote.tp-run-quote')
    expect(quote).not.toBeNull()
    expect(quote?.querySelectorAll('li')).toHaveLength(1)

    // Helper checks
    expect(formatCalloutTitle('TLDR')).toBe('TL;DR')
    expect(formatCalloutTitle('RECOMMENDATION')).toBe('Recommendation')
    expect(resolveCalloutTone('WARNING')).toBe('warning')
    expect(resolveCalloutTone('CAUTION')).toBe('caution')
    expect(resolveCalloutTone('TIP')).toBe('tip')
    expect(resolveCalloutTone('IMPORTANT')).toBe('important')
    expect(resolveCalloutTone('CUSTOM_TOKEN')).toBe('info')
  })

  it('renders scannable Data Sources & Filtering Trace in RunCard, VerificationModal, and DataFilterTracePanel', () => {
    const traceStep = {
      id: 's-csv',
      at: '2026-12-09T10:00:00Z',
      actor: 'agent' as const,
      tool: 'load_file',
      datasetId: 'sales_q4',
      datasetName: 'Q4 Enterprise ARR',
      rows: 240,
      file: '/tmp/q4_enterprise.csv',
      where: [{ field: 'region', equals: ['NA', 'EMEA'] }],
      sql: `SELECT region, net_arr FROM analytics.orders WHERE status = 'completed'`,
      fingerprint: { rows: 240, hash: '1234567890abcdef' },
      agentTrace: [
        {
          id: 'at-1',
          category: 'export' as const,
          badge: 'POSTGRES → CSV',
          tool: 'Bash',
          title: 'Exported analytics.orders → q4_enterprise.csv',
          sources: ['analytics.orders'],
          filters: [`status = 'completed'`, `is_test = false`],
          outputFile: '/tmp/q4_enterprise.csv',
          sql: `SELECT region, net_arr FROM analytics.orders WHERE status = 'completed'`,
          dialect: 'PostgreSQL SQL',
          outcome: '310 rows',
        },
        {
          id: 'at-2',
          category: 'filter' as const,
          badge: 'PYTHON → CSV',
          tool: 'Bash',
          title: 'Filtered outliers in Python',
          sources: ['/tmp/q4_enterprise.csv'],
          filters: ['net_arr > 0'],
          code: `df = df[df['net_arr'] > 0]`,
          language: 'python',
        },
      ],
    }

    const { container } = renderPanel({
      snapshot: makeSnapshot([
        { id: 's-note', at: '2026-12-09T09:59:55Z', actor: 'user', tool: 'note', why: 'Show Q4 enterprise ARR from local CSV' },
        traceStep,
      ]),
      activeDatasetId: 'sales_q4',
      activeStepId: 's-csv',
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
    })

    // RunCard displays distinct source & filter pills + chronological trace steps immediately on open
    const runTrace = container.querySelector('.tp-run-trace')
    expect(runTrace).not.toBeNull()
    expect(runTrace?.textContent).toContain('analytics.orders')
    expect(runTrace?.textContent).toContain(`status = 'completed'`)
    expect(runTrace?.textContent).toContain('net_arr > 0')
    expect(runTrace?.querySelectorAll('.tp-run-trace-step').length).toBeGreaterThanOrEqual(3)

    // Clicking "Hide steps ▴" collapses the trace steps cleanly
    const stepsBtn = runTrace?.querySelector<HTMLButtonElement>('.tp-run-link')
    act(() => { stepsBtn?.click() })
    expect(runTrace?.querySelectorAll('.tp-run-trace-step')).toHaveLength(0)

    // DataFilterTracePanel renders SQL & Code inspection buttons cleanly
    const onInspectSql = vi.fn()
    const panelHost = document.createElement('div')
    document.body.appendChild(panelHost)
    const panelRoot = createRoot(panelHost)
    act(() => {
      panelRoot.render(
        React.createElement(DataFilterTracePanel, {
          items: traceStep.agentTrace,
          defaultOpen: true,
          onInspectSql,
          notify: vi.fn(),
        }),
      )
    })
    cleanups.push(() => {
      act(() => { panelRoot.unmount() })
      panelHost.remove()
    })

    expect(panelHost.textContent).toContain('Data Sources & Filtering Trace')
    expect(panelHost.textContent).toContain('2 steps · 2 sources · 3 filters')
    const actBtns = panelHost.querySelectorAll<HTMLButtonElement>('.tp-trace-act-btn')
    expect(actBtns).toHaveLength(2)
    act(() => { actBtns[0].click() })
    expect(onInspectSql).toHaveBeenCalledWith(
      `SELECT region, net_arr FROM analytics.orders WHERE status = 'completed'`,
      'postgres',
      expect.objectContaining({ id: 'at-1' }),
    )
    act(() => { actBtns[1].click() })
    expect(panelHost.querySelector('.tp-trace-code-box')?.textContent).toContain(`df = df[df['net_arr'] > 0]`)
  })
})
