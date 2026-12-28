/**
 * TinyPivot React - chart host.
 * Loads the engine that draws the chart type on first use and keeps it in sync with the spec.
 */
import type { D3ChartHandle, D3ChartSpec } from '@smallwebco/tinypivot-core/d3'
import { isD3ChartConfig } from '@smallwebco/tinypivot-core'
import React, { useEffect, useRef, useState } from 'react'

interface ChartHostProps {
  spec: D3ChartSpec
}

const loadMount = {
  d3: () => import('@smallwebco/tinypivot-core/d3').then(m => m.mountD3Chart),
  echarts: () => import('@smallwebco/tinypivot-core/echarts').then(m => m.mountEChart),
}

export function ChartHost({ spec }: ChartHostProps) {
  const engine = isD3ChartConfig(spec.config) ? 'd3' : 'echarts'
  // A new engine starts from an empty host.
  return <MountedChart key={engine} engine={engine} spec={spec} />
}

function MountedChart({ spec, engine }: ChartHostProps & { engine: keyof typeof loadMount }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const handleRef = useRef<D3ChartHandle | null>(null)
  const specRef = useRef(spec)
  const [loadError, setLoadError] = useState<string | null>(null)
  specRef.current = spec

  useEffect(() => {
    let cancelled = false
    loadMount[engine]()
      .then((mount) => {
        if (!cancelled && hostRef.current)
          handleRef.current = mount(hostRef.current, specRef.current)
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setLoadError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      cancelled = true
      handleRef.current?.destroy()
      handleRef.current = null
    }
  }, [engine])

  useEffect(() => {
    handleRef.current?.update(spec)
  }, [spec])

  if (loadError) {
    return (
      <div className="vpg-chart-loading">
        <span>
          Could not load the chart renderer:
          {' '}
          {loadError}
        </span>
      </div>
    )
  }
  return <div ref={hostRef} className="vpg-d3-host" data-chart-type={spec.config.type} />
}
