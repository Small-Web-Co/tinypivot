import type { LineageGraph as LineageGraphData, LineageGraphNode } from '../src/lineage'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { postToStudio } from './companionApi'
import { formatSql } from './sqlFormat'

/**
 * Interactive layered DAG visualization for SQL + Chart/Pivot lineage:
 *   Sources (fully-qualified tables/files) -> Upstream Steps & CTE stages -> Output Data Frame -> Visual (Chart / Pivot)
 *
 * Renders exact SVG cubic Bézier edges connecting positioned HTML cards so text stays crisp
 * on every theme, attaches inspectable SQL to every lineage step/CTE/query node, and lets users
 * highlight column flow across nodes or open any step's SQL directly in the SQL editor.
 */

interface LineageGraphProps {
  graph: LineageGraphData
  sqlFontSize?: number
  activeNodeId?: string | null
  compact?: boolean
  onInspectNode?: (node: LineageGraphNode | null) => void
  onJumpToStep?: (stepId: string) => void
  onOpenSql?: (sql?: string, dialect?: string) => void
  notify?: (message: string) => void
}

interface PlacedNode {
  node: LineageGraphNode
  x: number
  y: number
  w: number
  h: number
}

const NODE_WIDTH = 224
const COL_GAP = 42
const ROW_GAP = 14
const PAD_X = 12
const PAD_Y = 10

function estimateNodeHeight(node: LineageGraphNode): number {
  const titleLines = Math.max(1, Math.ceil(node.title.length / 26))
  const subLines = node.subtitle ? Math.max(1, Math.ceil(node.subtitle.length / 30)) : 0
  const headerH = 22 + titleLines * 15 + subLines * 13
  const colRows = node.columns.length > 0 ? Math.ceil(node.columns.length / 2) : 0
  const colsH = colRows > 0 ? colRows * 20 + 8 : 0
  const metaH = node.meta.length > 0 ? node.meta.length * 14 + 8 : 0
  return Math.max(74, headerH + colsH + metaH + 10)
}

function dialectArgFromLabel(label?: string): string | undefined {
  if (!label)
    return undefined
  const lower = label.toLowerCase()
  if (lower.includes('snowflake'))
    return 'snowflake'
  if (lower.includes('bigquery'))
    return 'bigquery'
  if (lower.includes('postgres'))
    return 'postgres'
  if (lower.includes('databricks'))
    return 'databricks'
  if (lower.includes('clickhouse'))
    return 'clickhouse'
  if (lower.includes('mysql'))
    return 'mysql'
  return 'duckdb'
}

function layoutGraph(graph: LineageGraphData): {
  placed: PlacedNode[]
  byId: Map<string, PlacedNode>
  width: number
  height: number
} {
  const layers = new Map<number, LineageGraphNode[]>()
  for (const node of graph.nodes) {
    const list = layers.get(node.layer) ?? []
    list.push(node)
    layers.set(node.layer, list)
  }

  const layerIndices = [...layers.keys()].sort((a, b) => a - b)
  const layerHeights = layerIndices.map((layerIdx) => {
    const list = layers.get(layerIdx) ?? []
    const sum = list.reduce((acc, n) => acc + estimateNodeHeight(n), 0)
    return sum + Math.max(0, list.length - 1) * ROW_GAP
  })
  const maxLayerH = Math.max(120, ...layerHeights)

  const placed: PlacedNode[] = []
  const byId = new Map<string, PlacedNode>()

  layerIndices.forEach((layerIdx, colPos) => {
    const list = layers.get(layerIdx) ?? []
    const totalH = layerHeights[colPos]
    let curY = PAD_Y + Math.round((maxLayerH - totalH) / 2)
    const x = PAD_X + colPos * (NODE_WIDTH + COL_GAP)

    for (const node of list) {
      const h = estimateNodeHeight(node)
      const entry: PlacedNode = { node, x, y: curY, w: NODE_WIDTH, h }
      placed.push(entry)
      byId.set(node.id, entry)
      curY += h + ROW_GAP
    }
  })

  const width = PAD_X * 2 + Math.max(1, layerIndices.length) * NODE_WIDTH + Math.max(0, layerIndices.length - 1) * COL_GAP
  const height = PAD_Y * 2 + maxLayerH
  return { placed, byId, width, height }
}

function edgePath(from: PlacedNode, to: PlacedNode): { d: string, midX: number, midY: number } {
  const x1 = from.x + from.w
  const y1 = from.y + from.h / 2
  const x2 = to.x
  const y2 = to.y + to.h / 2
  const dx = Math.max(24, (x2 - x1) * 0.5)
  return {
    d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
    midX: (x1 + x2) / 2,
    midY: (y1 + y2) / 2,
  }
}

export function LineageGraph({
  graph,
  sqlFontSize = 13,
  activeNodeId,
  compact = false,
  onInspectNode,
  onJumpToStep,
  onOpenSql,
  notify,
}: LineageGraphProps) {
  const [selectedCol, setSelectedCol] = useState<string | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [internalSelectedNodeId, setInternalSelectedNodeId] = useState<string | null>(null)
  const [fluffSqlByKey, setFluffSqlByKey] = useState<Record<string, string>>({})
  const inspectRef = useRef<HTMLDivElement | null>(null)
  const selectedNodeId = activeNodeId !== undefined ? activeNodeId : internalSelectedNodeId

  useEffect(() => {
    if (selectedNodeId)
      inspectRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }, [selectedNodeId])

  const layout = useMemo(() => layoutGraph(graph), [graph])

  const activeColLower = selectedCol?.toLowerCase() ?? null
  const matchingNodeIds = useMemo(() => {
    if (!activeColLower)
      return null
    const matched = new Set<string>()
    for (const node of graph.nodes) {
      if (node.columns.some(c => typeof c.name === 'string' && c.name.toLowerCase() === activeColLower))
        matched.add(node.id)
    }
    return matched
  }, [activeColLower, graph.nodes])

  const focusNodeId = hoveredNodeId ?? selectedNodeId
  const selectedNode = useMemo(
    () => (selectedNodeId ? graph.nodes.find(n => n.id === selectedNodeId) : undefined),
    [graph.nodes, selectedNodeId],
  )

  const selectedSqlKey = selectedNode?.sql ? `${selectedNode.dialect ?? ''}\0${selectedNode.sql}` : null
  const displayedNodeSql = useMemo(() => {
    if (!selectedNode?.sql)
      return ''
    if (selectedSqlKey && fluffSqlByKey[selectedSqlKey])
      return fluffSqlByKey[selectedSqlKey]
    return formatSql(selectedNode.sql)
  }, [fluffSqlByKey, selectedNode?.sql, selectedSqlKey])

  // Auto-format the selected lineage step's SQL via SQLFluff on the server when available.
  useEffect(() => {
    if (!selectedNode?.sql || !selectedSqlKey || fluffSqlByKey[selectedSqlKey])
      return
    let cancelled = false
    const dialect = dialectArgFromLabel(selectedNode.dialect)
    void postToStudio<{ sql: string | null }>('/api/studio/format', { sql: selectedNode.sql, ...(dialect ? { dialect } : {}) })
      .then((out) => {
        if (!cancelled && out.sql) {
          setFluffSqlByKey(prev => (prev[selectedSqlKey] === out.sql ? prev : { ...prev, [selectedSqlKey]: out.sql! }))
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [fluffSqlByKey, selectedNode?.dialect, selectedNode?.sql, selectedSqlKey])

  const copySelectedContent = async () => {
    const content = selectedNode?.sql ? displayedNodeSql : (selectedNode?.code ?? '')
    if (!content)
      return
    try {
      await navigator.clipboard.writeText(content)
      notify?.(selectedNode?.sql ? 'Copied step SQL' : 'Copied step code')
    }
    catch {
      notify?.('Copy blocked')
    }
  }

  const isEdgeHighlighted = (from: string, to: string): boolean => {
    if (focusNodeId && (from === focusNodeId || to === focusNodeId))
      return true
    if (matchingNodeIds && matchingNodeIds.has(from) && matchingNodeIds.has(to))
      return true
    return false
  }

  return (
    <div className={`tp-lg-wrap ${compact ? 'is-compact' : ''}`}>
      {selectedCol && (
        <div className="tp-lg-filter-bar">
          <span>
            Tracing column
            {' '}
            <code>{selectedCol}</code>
          </span>
          <button type="button" className="tp-run-link" onClick={() => setSelectedCol(null)}>Clear</button>
        </div>
      )}

      <div className="tp-lg-scroll">
        <div className="tp-lg-canvas" style={{ width: `${layout.width}px`, height: `${layout.height}px` }}>
          <svg
            className="tp-lg-edges"
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            aria-hidden="true"
          >
            <defs>
              <marker id="tp-lg-arrow" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="tp-lg-arrowhead" />
              </marker>
              <marker id="tp-lg-arrow-hi" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" className="tp-lg-arrowhead is-hi" />
              </marker>
            </defs>
            {graph.edges.map((edge, idx) => {
              const from = layout.byId.get(edge.from)
              const to = layout.byId.get(edge.to)
              if (!from || !to)
                return null
              const hi = isEdgeHighlighted(edge.from, edge.to)
              const dimmed = Boolean((focusNodeId || matchingNodeIds) && !hi)
              const { d, midX, midY } = edgePath(from, to)
              return (
                <g key={`${edge.from}->${edge.to}-${idx}`}>
                  <path
                    d={d}
                    className={`tp-lg-edge ${hi ? 'is-hi' : ''} ${dimmed ? 'is-dim' : ''}`}
                    markerEnd={hi ? 'url(#tp-lg-arrow-hi)' : 'url(#tp-lg-arrow)'}
                  />
                  {edge.label && (
                    <g transform={`translate(${midX}, ${midY})`}>
                      <rect x="-18" y="-8" width="36" height="16" rx="3" className={`tp-lg-edge-bg ${hi ? 'is-hi' : ''}`} />
                      <text textAnchor="middle" dominantBaseline="central" className={`tp-lg-edge-lbl ${hi ? 'is-hi' : ''}`}>
                        {edge.label}
                      </text>
                    </g>
                  )}
                </g>
              )
            })}
          </svg>

          {layout.placed.map(({ node, x, y, w, h }) => {
            const matchesCol = !matchingNodeIds || matchingNodeIds.has(node.id)
            const isSelected = selectedNodeId === node.id
            const canClick = Boolean(node.sql || node.code) || Boolean(node.stepId && onJumpToStep)
            return (
              <div
                key={node.id}
                className={`tp-lg-node is-${node.kind} ${isSelected ? 'is-selected' : ''} ${!matchesCol ? 'is-dim' : ''} ${canClick ? 'is-clickable' : ''}`}
                style={{ left: `${x}px`, top: `${y}px`, width: `${w}px`, minHeight: `${h}px` }}
                title={node.fullName ?? node.title}
                onMouseEnter={() => setHoveredNodeId(node.id)}
                onMouseLeave={() => setHoveredNodeId(prev => (prev === node.id ? null : prev))}
                onClick={() => {
                  if (node.sql || node.code) {
                    const nextId = selectedNodeId === node.id ? null : node.id
                    if (onInspectNode && node.sql) {
                      onInspectNode(nextId ? node : null)
                    }
                    else if (onInspectNode && node.code) {
                      onInspectNode(nextId ? node : null)
                    }
                    else {
                      setInternalSelectedNodeId(nextId)
                    }
                    return
                  }
                  if (node.stepId && onJumpToStep)
                    onJumpToStep(node.stepId)
                }}
              >
                <div className="tp-lg-node-head">
                  <span className={`tp-lg-badge is-${node.kind}`}>{node.badge}</span>
                  <span className="tp-lg-node-flags">
                    {node.sql
                      ? <span className="tp-lg-sql-chip" title="Click to inspect attached SQL">SQL</span>
                      : node.code
                        ? <span className="tp-lg-sql-chip is-code" title="Click to inspect upstream script or filter pipeline">CODE</span>
                        : null}
                    {node.stepId && onJumpToStep && <span className="tp-lg-jump" title="Links to earlier session step">↗</span>}
                  </span>
                </div>
                {node.subtitle && (
                  <div className="tp-lg-sub" title={node.fullName ?? node.subtitle}>
                    {node.subtitle.split('.').map((seg, i, arr) => (
                      <React.Fragment key={`${seg}-${i}`}>
                        {seg}
                        {i < arr.length - 1 && (
                          <>
                            .
                            <wbr />
                          </>
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                )}
                <div className="tp-lg-title" title={node.fullName ?? node.title}>{node.title}</div>

                {node.columns.length > 0 && (
                  <div className="tp-lg-cols" aria-label={`Columns for ${node.title}`}>
                    {node.columns.map((col, idx) => {
                      const colName = typeof col.name === 'string' ? col.name : String(col.name ?? '')
                      const isColActive = activeColLower === colName.toLowerCase()
                      return (
                        <button
                          key={`${colName}-${col.role ?? idx}`}
                          type="button"
                          className={`tp-lg-col ${isColActive ? 'is-active' : ''} ${col.role ? 'has-role' : ''}`}
                          title={`Click to trace column "${colName}" across the graph`}
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelectedCol(prev => (prev?.toLowerCase() === colName.toLowerCase() ? null : colName))
                          }}
                        >
                          {col.role && <span className="tp-lg-col-role">{col.role}</span>}
                          <span className="tp-lg-col-name">{colName}</span>
                        </button>
                      )
                    })}
                  </div>
                )}

                {node.meta.length > 0 && (
                  <div className="tp-lg-meta">
                    {node.meta.map((line, idx) => (
                      <span key={idx} className="tp-lg-meta-item" title={line}>{line}</span>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {!onInspectNode && (selectedNode?.sql || selectedNode?.code) && (
        <div ref={inspectRef} className="tp-lg-sql-inspect">
          <div className="tp-lg-sql-inspect-head">
            <span className="tp-lg-sql-inspect-title">
              <strong>{selectedNode.badge}</strong>
              {' · '}
              <code>{selectedNode.fullName ?? selectedNode.title}</code>
              {(selectedNode.dialect || selectedNode.language) && (
                <span className="tp-lg-sql-dialect">{` · ${selectedNode.dialect ?? selectedNode.language}`}</span>
              )}
            </span>
            <div className="tp-lg-sql-inspect-actions">
              <button type="button" className="tp-run-link" onClick={() => void copySelectedContent()}>
                {selectedNode.sql ? 'Copy SQL' : 'Copy code'}
              </button>
              {onOpenSql && selectedNode.sql && (
                <button
                  type="button"
                  className="tp-run-link"
                  onClick={() => onOpenSql(selectedNode.fullSql ?? selectedNode.sql, dialectArgFromLabel(selectedNode.dialect))}
                >
                  Open in SQL editor
                </button>
              )}
              {selectedNode.stepId && onJumpToStep && (
                <button type="button" className="tp-run-link" onClick={() => onJumpToStep(selectedNode.stepId!)}>
                  View step rows ↗
                </button>
              )}
              <button type="button" className="tp-run-link" onClick={() => setInternalSelectedNodeId(null)}>Close</button>
            </div>
          </div>
          <pre className="tp-ws-fyi-code" style={{ fontSize: `${sqlFontSize}px` }}>
            <code>{selectedNode.sql ? displayedNodeSql : selectedNode.code}</code>
          </pre>
        </div>
      )}
    </div>
  )
}
