import type { LineageGraph as LineageGraphData, LineageGraphNode } from '../src/lineage'
import React, { useMemo, useState } from 'react'

/**
 * Interactive layered DAG visualization for SQL + Chart/Pivot lineage:
 *   Sources (tables/files) -> CTE stages -> Output Data Frame -> Visual (Chart / Pivot)
 *
 * Renders exact SVG cubic Bézier edges connecting positioned HTML cards so text stays crisp
 * on every theme, and lets users highlight column flow across nodes or inspect any CTE's SQL.
 */

interface LineageGraphProps {
  graph: LineageGraphData
  onJumpToStep?: (stepId: string) => void
  onOpenSql?: () => void
}

interface PlacedNode {
  node: LineageGraphNode
  x: number
  y: number
  w: number
  h: number
}

const NODE_WIDTH = 196
const COL_GAP = 42
const ROW_GAP = 12
const PAD_X = 12
const PAD_Y = 10

function estimateNodeHeight(node: LineageGraphNode): number {
  const headerH = node.subtitle ? 48 : 36
  const colRows = node.columns.length > 0 ? Math.ceil(node.columns.length / 2) : 0
  const colsH = colRows > 0 ? colRows * 20 + 8 : 0
  const metaH = node.meta.length > 0 ? node.meta.length * 14 + 8 : 0
  return Math.max(68, headerH + colsH + metaH + 6)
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

export function LineageGraph({ graph, onJumpToStep, onOpenSql }: LineageGraphProps) {
  const [selectedCol, setSelectedCol] = useState<string | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)

  const layout = useMemo(() => layoutGraph(graph), [graph])

  const activeColLower = selectedCol?.toLowerCase() ?? null
  const matchingNodeIds = useMemo(() => {
    if (!activeColLower)
      return null
    const matched = new Set<string>()
    for (const node of graph.nodes) {
      if (node.columns.some(c => c.name.toLowerCase() === activeColLower))
        matched.add(node.id)
    }
    return matched
  }, [activeColLower, graph.nodes])

  const focusNodeId = hoveredNodeId ?? selectedNodeId
  const selectedNode = useMemo(
    () => (selectedNodeId ? graph.nodes.find(n => n.id === selectedNodeId) : undefined),
    [graph.nodes, selectedNodeId],
  )

  const isEdgeHighlighted = (from: string, to: string): boolean => {
    if (focusNodeId && (from === focusNodeId || to === focusNodeId))
      return true
    if (matchingNodeIds && matchingNodeIds.has(from) && matchingNodeIds.has(to))
      return true
    return false
  }

  return (
    <div className="tp-lg-wrap">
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
            const canClick = Boolean(node.stepId && onJumpToStep) || Boolean(node.sql)
            return (
              <div
                key={node.id}
                className={`tp-lg-node is-${node.kind} ${isSelected ? 'is-selected' : ''} ${!matchesCol ? 'is-dim' : ''} ${canClick ? 'is-clickable' : ''}`}
                style={{ left: `${x}px`, top: `${y}px`, width: `${w}px`, minHeight: `${h}px` }}
                title={node.fullName ?? node.title}
                onMouseEnter={() => setHoveredNodeId(node.id)}
                onMouseLeave={() => setHoveredNodeId(prev => (prev === node.id ? null : prev))}
                onClick={() => {
                  if (node.stepId && onJumpToStep) {
                    onJumpToStep(node.stepId)
                    return
                  }
                  if (node.sql)
                    setSelectedNodeId(prev => (prev === node.id ? null : node.id))
                }}
              >
                <div className="tp-lg-node-head">
                  <span className={`tp-lg-badge is-${node.kind}`}>{node.badge}</span>
                  {node.stepId && onJumpToStep && <span className="tp-lg-jump">↗</span>}
                </div>
                <div className="tp-lg-title">{node.title}</div>
                {node.subtitle && <div className="tp-lg-sub" title={node.fullName ?? node.subtitle}>{node.subtitle}</div>}

                {node.columns.length > 0 && (
                  <div className="tp-lg-cols" aria-label={`Columns for ${node.title}`}>
                    {node.columns.map((col, idx) => {
                      const isColActive = activeColLower === col.name.toLowerCase()
                      return (
                        <button
                          key={`${col.name}-${col.role ?? idx}`}
                          type="button"
                          className={`tp-lg-col ${isColActive ? 'is-active' : ''} ${col.role ? 'has-role' : ''}`}
                          title={`Click to trace column "${col.name}" across the graph`}
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelectedCol(prev => (prev?.toLowerCase() === col.name.toLowerCase() ? null : col.name))
                          }}
                        >
                          {col.role && <span className="tp-lg-col-role">{col.role}</span>}
                          <span className="tp-lg-col-name">{col.name}</span>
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

      {selectedNode?.sql && (
        <div className="tp-lg-sql-inspect">
          <div className="tp-lg-sql-inspect-head">
            <span>
              <strong>{selectedNode.badge}</strong>
              {' · '}
              <code>{selectedNode.title}</code>
            </span>
            <div className="tp-lg-sql-inspect-actions">
              {onOpenSql && (
                <button type="button" className="tp-run-link" onClick={onOpenSql}>Open in SQL editor</button>
              )}
              <button type="button" className="tp-run-link" onClick={() => setSelectedNodeId(null)}>Close</button>
            </div>
          </div>
          <pre className="tp-ws-fyi-code"><code>{selectedNode.sql}</code></pre>
        </div>
      )}
    </div>
  )
}
