/**
 * TinyPivot D3 charts — `@smallwebco/tinypivot-core/d3`.
 *
 * A framework-agnostic renderer for the D3 chart types (see `isD3ChartType`).
 * React and Vue import this module lazily, so D3 and the map data stay out of
 * the main bundle until someone picks one of these charts.
 */
import type { D3ChartTheme } from '../chart/d3-theme.js'
import type { ChartStory } from '../chart/story.js'
import type { ChartConfig, ChartType } from '../types/index.js'
import type { DrawContext } from './context.js'
import { select } from 'd3-selection'
import { inferChartValueFormat, resolveChartPercentScale } from '../chart/d3-theme.js'
import { buildChartStory } from '../chart/story.js'
import { drawBullet } from './bullet.js'
import { drawChoropleth } from './choropleth.js'
import { createChrome } from './chrome.js'
import { createTooltip, writeDefs } from './context.js'
import { drawCustomD3 } from './custom.js'
import { drawBoxplot, drawBump, drawCalendar, drawStreamgraph } from './distributions.js'
import { drawLollipop, drawMarimekko, drawWaterfall } from './expressive.js'
import { drawCandlestick } from './financial.js'
import { drawNetwork, drawSankey } from './flows.js'
import { drawGeoBubble, drawGeoSpike } from './geo-overlays.js'
import { drawSunburst, drawTreemap } from './hierarchy.js'
import { drawRadialArea, drawRadialBar } from './radial.js'
import { mountSandboxedD3 } from './sandbox.js'
import { drawSlope } from './slope.js'
import { drawSmallMultiples } from './small-multiples.js'
import 'd3-transition'

export { loadMapShapes } from './choropleth.js'
export type { DrawContext } from './context.js'
export { computeSma, extractOhlcData } from './financial.js'
export { buildSandboxSrcdoc } from './sandbox.js'

export interface D3ChartSpec {
  config: ChartConfig
  data: Record<string, unknown>[]
  theme: D3ChartTheme
  /** Animate entering marks; ignored when the user prefers reduced motion */
  animate?: boolean
}

export interface D3ChartStatus {
  /** Plain-language notes about what the chart left out (unmatched regions, truncation) */
  notes: string[]
}

export interface D3ChartHandle {
  update: (spec: D3ChartSpec) => void
  destroy: () => void
}

export type D3Drawer = (ctx: DrawContext) => void | Promise<void>

const DRAWERS: Record<string, D3Drawer> = {
  bullet: drawBullet,
  choropleth: drawChoropleth,
  geoSpike: drawGeoSpike,
  geoBubble: drawGeoBubble,
  waterfall: drawWaterfall,
  lollipop: drawLollipop,
  marimekko: drawMarimekko,
  sankey: drawSankey,
  streamgraph: drawStreamgraph,
  boxplot: drawBoxplot,
  bump: drawBump,
  calendar: drawCalendar,
  network: drawNetwork,
  radialBar: drawRadialBar,
  radialArea: drawRadialArea,
  treemap: drawTreemap,
  sunburst: drawSunburst,
  slope: drawSlope,
  candlestick: drawCandlestick,
  custom: drawCustomD3,
}

/** Register or override a custom D3 chart drawer at runtime for unlimited visual types. */
export function registerD3Chart(type: string, drawer: D3Drawer): void {
  DRAWERS[type] = drawer
}

/** Whether `mountD3Chart` can draw this type. */
export function canDrawWithD3(type: ChartType): boolean {
  return type in DRAWERS
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

let instanceCount = 0

/**
 * Draw a D3 chart into `container` and keep it sized to it. Returns a handle to
 * redraw with new data or theme, and to clean up.
 */
export function mountD3Chart(container: HTMLElement, initial: D3ChartSpec, onStatus?: (status: D3ChartStatus) => void): D3ChartHandle {
  const uid = `vpg-d3-${++instanceCount}`
  container.classList.add('vpg-d3-chart')
  const chrome = createChrome()
  const svgNode = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const sandboxHost = document.createElement('div')
  sandboxHost.className = 'vpg-d3-sandbox-host'
  sandboxHost.style.display = 'none'
  sandboxHost.style.width = '100%'
  sandboxHost.style.flex = '1 1 auto'
  container.append(chrome.header, chrome.key, svgNode, sandboxHost, chrome.footer)
  const tooltip = createTooltip(container)
  const svg = select(svgNode)
  let spec = initial
  let generation = 0
  let hasDrawn = false
  let pendingLayoutRetry = false
  let unmountSandbox: (() => void) | null = null

  const storyFor = (next: D3ChartSpec): ChartStory | null =>
    next.config.options?.annotations === false ? null : buildChartStory(next.data, next.config)
  // Computed per spec, not per resize: it walks every row.
  let story = storyFor(spec)

  function render(): void {
    chrome.renderHeader(story, spec.theme, spec.config.options?.variant)
    const width = svgNode.clientWidth || sandboxHost.clientWidth || container.clientWidth
    const height = svgNode.clientHeight || sandboxHost.clientHeight || container.clientHeight
    // A hidden or newly mounted container retries once on the next frame; ResizeObserver handles later opens.
    if (width <= 0 || height <= 0) {
      if (!pendingLayoutRetry && typeof requestAnimationFrame !== 'undefined') {
        pendingLayoutRetry = true
        frame = requestAnimationFrame(() => {
          pendingLayoutRetry = false
          render()
        })
      }
      return
    }
    pendingLayoutRetry = false
    const current = ++generation
    unmountSandbox?.()
    unmountSandbox = null
    svg.selectAll('*').remove()
    tooltip.hide()

    const customCode = spec.config.type === 'custom' ? spec.config.options?.customSpec?.code?.trim() : undefined
    if (customCode) {
      svgNode.style.display = 'none'
      sandboxHost.style.display = 'block'
      const notes: string[] = []
      unmountSandbox = mountSandboxedD3(sandboxHost, {
        code: customCode,
        data: spec.data,
        width,
        height,
        theme: spec.theme,
        onError: (msg) => {
          notes.push(`Custom D3 sandbox error: ${msg}`)
          onStatus?.({ notes })
        },
      })
      const options = spec.config.options ?? {}
      chrome.renderKey([], spec.theme)
      chrome.renderFooter({ story, source: options.source, footnote: options.footnote, rows: spec.data.length, notes, variant: options.variant }, spec.theme)
      onStatus?.({ notes })
      return
    }

    svgNode.style.display = ''
    sandboxHost.style.display = 'none'
    svg.attr('viewBox', `0 0 ${width} ${height}`)
      .attr('role', 'img')
      .attr('aria-label', spec.config.options?.title || `${spec.config.type} chart`)
    const valueFmt = spec.config.options?.valueFormat
      ?? inferChartValueFormat(spec.config.yAxis?.field, spec.config.options?.title, spec.config.yAxis?.aggregation)
    const ctx: DrawContext = {
      svg,
      width,
      height,
      theme: spec.theme,
      config: spec.config,
      data: spec.data,
      // Only the first draw animates; resizes and theme switches redraw in place.
      animate: !hasDrawn && (spec.animate ?? true) && !prefersReducedMotion(),
      uid,
      tooltip,
      notes: [],
      isStale: () => current !== generation,
      story,
      key: [],
      percentScale: valueFmt === 'percent' ? resolveChartPercentScale(spec.data, spec.config.yAxis?.field) : 1,
    }
    hasDrawn = true
    writeDefs(ctx)
    const finish = (): void => {
      if (ctx.isStale())
        return
      const options = spec.config.options ?? {}
      chrome.renderKey(options.showLegend === false ? [] : ctx.key, spec.theme)
      chrome.renderFooter({ story, source: options.source, footnote: options.footnote, rows: spec.data.length, notes: ctx.notes, variant: options.variant }, spec.theme)
      onStatus?.({ notes: ctx.notes })
    }
    const drawer = spec.config.facetField ? drawSmallMultiples : DRAWERS[spec.config.type]
    if (!drawer) {
      ctx.notes.push(`"${spec.config.type}" is not a D3 chart type.`)
      finish()
      return
    }
    container.classList.add('vpg-d3-loading')
    Promise.resolve(drawer(ctx)).then(() => {
      container.classList.remove('vpg-d3-loading')
      finish()
    }, (error: unknown) => {
      container.classList.remove('vpg-d3-loading')
      ctx.notes.push(`Could not draw this chart: ${error instanceof Error ? error.message : String(error)}`)
      finish()
    })
  }

  let frame = 0
  const observer = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(render)
      })
    : null
  observer?.observe(container)
  render()

  return {
    update(next) {
      const typeOrDataChanged = next.config.type !== spec.config.type || next.data !== spec.data || next.config.facetField?.field !== spec.config.facetField?.field
      spec = next
      story = storyFor(next)
      if (typeOrDataChanged)
        hasDrawn = false
      render()
    },
    destroy() {
      generation++
      cancelAnimationFrame(frame)
      observer?.disconnect()
      unmountSandbox?.()
      unmountSandbox = null
      chrome.header.remove()
      chrome.key.remove()
      svgNode.remove()
      sandboxHost.remove()
      chrome.footer.remove()
      container.querySelector('.vpg-d3-tooltip')?.remove()
      container.classList.remove('vpg-d3-chart')
    },
  }
}
