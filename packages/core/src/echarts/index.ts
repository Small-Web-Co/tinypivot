/**
 * TinyPivot core charts — `@smallwebco/tinypivot-core/echarts`.
 *
 * Draws the everyday chart types (bar, line, area, pie, scatter, heatmap, radar) with Apache
 * ECharts, inside the same exhibit frame as the D3 charts. React and Vue import this lazily, so
 * ECharts stays out of the main bundle until a chart is shown. It renders SVG, which is what the
 * image, GIF and HTML exports read.
 */
import type { ChartStory } from '../chart/story.js'
import type { D3ChartHandle, D3ChartSpec, D3ChartStatus } from '../d3/index.js'
import type { EChartBuild } from './options.js'
import { BarChart, HeatmapChart, LineChart, PieChart, RadarChart, ScatterChart } from 'echarts/charts'
import {
  DataZoomSliderComponent,
  GridComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  RadarComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapContinuousComponent,
} from 'echarts/components'
import { init, use } from 'echarts/core'
import { LabelLayout } from 'echarts/features'
import { SVGRenderer } from 'echarts/renderers'
import { CHART_SETTLE_EVENT } from '../chart/index.js'
import { buildChartStory } from '../chart/story.js'
import { createChrome } from '../d3/chrome.js'
import { createChartMenu } from './menu.js'
import { buildEChart } from './options.js'

export { buildEChart, canDrawWithECharts } from './options.js'
export type { EChartBuild, EChartInput, EChartKeyEntry } from './options.js'

use([
  BarChart,
  HeatmapChart,
  LineChart,
  PieChart,
  RadarChart,
  ScatterChart,
  DataZoomSliderComponent,
  GridComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  RadarComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapContinuousComponent,
  LabelLayout,
  SVGRenderer,
])

/** Canvas text measurement cannot read CSS variables, so resolve the font stack the way the page does. */
function resolveFont(container: HTMLElement, family: string): string {
  if (!family.includes('var('))
    return family
  const probe = document.createElement('span')
  probe.style.fontFamily = family
  container.append(probe)
  const resolved = getComputedStyle(probe).fontFamily
  probe.remove()
  return resolved && !resolved.includes('var(') ? resolved : 'system-ui, sans-serif'
}

/** Draw a chart into `container` and keep it sized to it. Same contract as `mountD3Chart`. */
export function mountEChart(container: HTMLElement, initial: D3ChartSpec, onStatus?: (status: D3ChartStatus) => void): D3ChartHandle {
  container.classList.add('vpg-d3-chart')
  const chrome = createChrome()
  const plot = document.createElement('div')
  plot.className = 'vpg-ec-plot'
  plot.setAttribute('role', 'img')
  let spec = initial
  let built: EChartBuild | null = null
  let hidden = new Set<string>()
  let frame = 0
  let size = { width: 0, height: 0 }
  let hasDrawn = false

  const storyFor = (next: D3ChartSpec): ChartStory | null =>
    next.config.options?.annotations === false ? null : buildChartStory(next.data, next.config)
  let story = storyFor(spec)

  /** The takeaway speaks for what is on screen, so rows of a series switched off are left out of it. */
  function visibleStory(): ChartStory | null {
    const { config, data } = spec
    const field = (config.type === 'pie' || config.type === 'donut' ? config.xAxis : config.seriesField)?.field
    if (hidden.size === 0 || !field)
      return storyFor(spec)
    const off = new Set([...hidden].flatMap(name => built?.key.find(entry => entry.name === name)?.members ?? [name]))
    return storyFor({ ...spec, data: data.filter(row => !off.has(String(row[field] ?? '(blank)'))) })
  }

  const chart = init(plot, null, { renderer: 'svg', width: 1, height: 1 })
  const menu = createChartMenu({
    svg: () => chart.getDataURL({ type: 'svg' }),
    size: () => size,
    surface: () => spec.theme.surface,
    table: () => built?.table ?? [],
  })
  container.append(chrome.header, chrome.key, plot, chrome.footer, menu)

  const highlight = (name: string | null): void => {
    const target = spec.config.type === 'pie' || spec.config.type === 'donut' || spec.config.type === 'radar'
      ? { seriesIndex: 0, name: name ?? undefined }
      : { seriesName: name ?? undefined }
    chart.dispatchAction(name === null ? { type: 'downplay' } : { type: 'highlight', ...target })
  }

  /** Key entries switch their series off and on, and point it out on hover. */
  function wireKey(entries: EChartBuild['key']): void {
    ;[...chrome.key.children].forEach((node, i) => {
      const name = entries[i]?.name
      if (!(node instanceof HTMLElement) || name === null || name === undefined)
        return
      const off = hidden.has(name)
      const toggle = (): void => {
        const next = new Set(hidden)
        if (!next.delete(name))
          next.add(name)
        // An empty chart says nothing, so the last series stays on.
        if (next.size < entries.length) {
          hidden = next
          story = visibleStory()
          draw(true)
          const again = chrome.key.children[i]
          if (again instanceof HTMLElement)
            again.focus()
        }
      }
      node.classList.add('vpg-ec-key-toggle')
      node.classList.toggle('is-off', off)
      node.setAttribute('role', 'button')
      node.setAttribute('tabindex', '0')
      node.setAttribute('aria-pressed', String(!off))
      node.title = off ? `Show ${name}` : `Hide ${name}`
      node.addEventListener('click', toggle)
      node.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          toggle()
        }
      })
      node.addEventListener('pointerenter', () => highlight(name))
      node.addEventListener('pointerleave', () => highlight(null))
    })
  }

  function draw(animate: boolean): void {
    const { config, data } = spec
    const options = config.options ?? {}
    chrome.renderHeader(story, spec.theme, options.variant)
    const build = (width: number, height: number): EChartBuild => buildEChart({
      config,
      data,
      theme: {
        ...spec.theme,
        fontLabel: resolveFont(container, spec.theme.fontLabel),
        fontDisplay: resolveFont(container, spec.theme.fontDisplay),
      },
      story,
      width,
      height,
      animate: animate && (spec.animate ?? true) && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
      hidden,
    })
    // The key and footer take their space first, so the plot is measured at its final size.
    const frameParts = (from: EChartBuild): void => {
      const entries = options.showLegend === false ? [] : from.key
      chrome.renderKey(entries, spec.theme)
      wireKey(entries)
      chrome.renderFooter({ story, source: options.source, footnote: options.footnote, rows: data.length, notes: hidden.size > 0 ? [`Switched off: ${[...hidden].join(', ')}.`, ...from.notes] : from.notes, variant: options.variant }, spec.theme)
    }
    frameParts(build(plot.clientWidth || container.clientWidth || 1, plot.clientHeight || container.clientHeight || 1))
    const width = plot.clientWidth
    const height = plot.clientHeight
    size = { width, height }
    if (width <= 0 || height <= 0)
      return
    hasDrawn = true
    built = build(width, height)
    frameParts(built)
    plot.setAttribute('aria-label', [story?.headline, story?.dek].filter(Boolean).join('. ') || options.title || `${config.type} chart`)
    chart.resize({ width, height })
    chart.setOption(built.option, { notMerge: true })
    onStatus?.({ notes: built.notes })
  }

  const settle = (): void => {
    chart.dispatchAction({ type: 'hideTip' })
    chart.dispatchAction({ type: 'downplay' })
    chart.getZr().flush()
  }
  container.addEventListener(CHART_SETTLE_EVENT, settle)

  const observer = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
          if (plot.clientWidth !== size.width || plot.clientHeight !== size.height)
            draw(!hasDrawn)
        })
      })
    : null
  observer?.observe(container)
  draw(true)

  return {
    update(next) {
      if (next.config.seriesField?.field !== spec.config.seriesField?.field || next.config.xAxis?.field !== spec.config.xAxis?.field || next.data !== spec.data)
        hidden = new Set()
      spec = next
      story = storyFor(next)
      draw(true)
    },
    destroy() {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      container.removeEventListener(CHART_SETTLE_EVENT, settle)
      chart.dispose()
      for (const node of [chrome.header, chrome.key, plot, chrome.footer, menu])
        node.remove()
      container.classList.remove('vpg-d3-chart')
    },
  }
}
