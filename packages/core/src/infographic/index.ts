/**
 * TinyPivot infographics: `@smallwebco/tinypivot-core/infographic`.
 *
 * Draws a tailored page (headline, big numbers, text, charts, signature visuals, freeform HTML) in
 * the style of a newspaper graphic. Charts inside it use the same engines as everywhere else and
 * load on first use. Text from the agent and the data only ever becomes text nodes; its markup
 * and code run in the sandbox.
 */
import type { D3ChartTheme } from '../chart/d3-theme.js'
import type { D3ChartHandle, D3ChartSpec, D3ChartStatus } from '../d3/index.js'
import type { SandboxHandle } from '../d3/sandbox.js'
import type { InfographicBlock } from '../types/index.js'
import type { VisualContext } from './visuals.js'
import { CHART_FONT_MONO, CHART_FONT_SERIF, mixColor } from '../chart/d3-theme.js'
import { CHART_SETTLE_EVENT, chartEngine } from '../chart/index.js'
import { createTooltip, luminance } from '../d3/context.js'
import { mountSandbox } from '../d3/sandbox.js'
import { findColumn, resolveFacts } from './facts.js'
import { blockKind, chartBlockConfig, checkInfographic, expandInfographic } from './spec.js'
import { drawDots, drawLeak, drawSwarm, drawWhy } from './visuals.js'

const CHART_HEIGHT = 300
/** The page is set like an article: no wider than this, however wide the pane. */
const PAGE_MAX_WIDTH = 880
/** In a pane this wide, a page too tall for the view is set as a spread: words left, pictures right. */
const SPREAD_MIN_WIDTH = 860
const SPREAD_MAX_WIDTH = 1240
/** A spread holds this many pictures side by side; a page with more reads better as an article. */
const SPREAD_MAX_VISUALS = 2
const SPREAD_PADDING = 18
const SPREAD_FOOTER = 42

// No ">" selectors: exports carry this sheet through XML, where the sign would be escaped.
const PAGE_CSS = `
.vpg-ig { height: 100%; min-height: 0; overflow-y: auto; color: var(--ig-ink); background: var(--ig-surface); font-family: var(--ig-sans); }
.vpg-ig-page { box-sizing: border-box; max-width: ${PAGE_MAX_WIDTH}px; margin: 0 auto; padding: 20px 24px 24px; }
.vpg-ig-page p, .vpg-ig-page h2, .vpg-ig-page h3 { margin: 0; }
.vpg-ig-page .vpg-ig-kicker { margin-bottom: 8px; color: var(--ig-accent); font-size: 13px; font-weight: 600; }
.vpg-ig-page .vpg-ig-headline { color: var(--ig-title); font-family: var(--ig-display); font-size: 36px; font-weight: 700; line-height: 1.12; letter-spacing: -0.012em; text-wrap: balance; }
.vpg-ig-page .vpg-ig-dek { max-width: 62ch; margin-top: 10px; color: var(--ig-muted); font-size: 17px; line-height: 1.45; text-wrap: pretty; }
.vpg-ig-blocks { display: flex; flex-wrap: wrap; gap: 30px 28px; margin-top: 26px; }
.vpg-ig-block { box-sizing: border-box; flex: 0 0 100%; min-width: 0; }
.vpg-ig-block[data-w=half] { flex-basis: calc(50% - 14px); }
.vpg-ig-block[data-w=third] { flex-basis: calc(33.333% - 19px); }
.vpg-ig-narrow .vpg-ig-block { flex-basis: 100%; }
.vpg-ig-page .vpg-ig-title { margin-bottom: 10px; color: var(--ig-title); font-family: var(--ig-sans); font-size: 16px; font-weight: 700; line-height: 1.3; }
.vpg-ig-page .vpg-ig-text { max-width: 64ch; font-family: var(--ig-display); font-size: 18px; line-height: 1.55; text-wrap: pretty; }
.vpg-ig-text strong { font-weight: 700; }
.vpg-ig-text strong.vpg-ig-lit { color: var(--ig-accent); }
.vpg-ig-page .vpg-ig-note { margin-top: 8px; color: var(--ig-muted); font-size: 12px; line-height: 1.45; }
.vpg-ig-stats { display: flex; flex-wrap: wrap; gap: 18px 36px; }
.vpg-ig-stat { flex: 1 1 130px; min-width: 0; max-width: 260px; }
.vpg-ig-page .vpg-ig-value { color: var(--ig-title); font-family: var(--ig-display); font-size: 42px; font-weight: 700; line-height: 1.05; letter-spacing: -0.02em; }
.vpg-ig-stat.vpg-ig-lit .vpg-ig-value { color: var(--ig-accent); }
.vpg-ig-page .vpg-ig-label { margin-top: 4px; font-size: 14px; line-height: 1.35; }
.vpg-ig-page .vpg-ig-stat-note { color: var(--ig-muted); font-size: 12px; line-height: 1.4; }
.vpg-ig-plot { position: relative; display: flex; flex-direction: column; width: 100%; }
.vpg-ig-plot .vpg-d3-footer, .vpg-ig-plot .vpg-ec-menu { display: none; }
.vpg-ig-visual { position: relative; }
.vpg-ig-page .vpg-ig-footer { margin-top: 28px; padding-top: 10px; border-top: 1px solid var(--ig-grid); color: var(--ig-muted); font-size: 12px; line-height: 1.5; }
.vpg-ig-narrow .vpg-ig-page { padding: 16px 16px 20px; }
.vpg-ig-narrow .vpg-ig-headline { font-size: 27px; }
.vpg-ig-narrow .vpg-ig-dek { font-size: 15px; }
.vpg-ig-narrow .vpg-ig-text { font-size: 16px; }
.vpg-ig-narrow .vpg-ig-value { font-size: 28px; }
.vpg-ig-narrow .vpg-ig-stats { gap: 16px; }
.vpg-ig-narrow .vpg-ig-stat { flex-basis: 88px; }
.vpg-ig-spread .vpg-ig-page { display: grid; grid-template-columns: minmax(0, 34fr) minmax(0, 66fr); gap: 0 32px; align-items: center; max-width: ${SPREAD_MAX_WIDTH}px; padding: ${SPREAD_PADDING}px 24px; }
.vpg-ig-spread .vpg-ig-headline { font-size: 26px; }
.vpg-ig-spread .vpg-ig-kicker { margin-bottom: 6px; }
.vpg-ig-spread .vpg-ig-dek { margin-top: 8px; font-size: 14px; }
.vpg-ig-spread .vpg-ig-blocks .vpg-ig-block { flex: 0 0 100%; }
.vpg-ig-spread .vpg-ig-blocks[data-visuals="2"] .vpg-ig-block { flex-basis: calc(50% - 14px); }
.vpg-ig-spread .vpg-ig-side .vpg-ig-block { margin-top: 14px; }
.vpg-ig-spread .vpg-ig-text { font-size: 15px; line-height: 1.45; }
.vpg-ig-spread .vpg-ig-stats { gap: 12px 18px; }
.vpg-ig-spread .vpg-ig-stat { flex-basis: 80px; }
.vpg-ig-spread .vpg-ig-value { font-size: 26px; }
.vpg-ig-spread .vpg-ig-label { font-size: 13px; }
.vpg-ig-spread .vpg-ig-blocks { flex-wrap: nowrap; align-items: center; margin-top: 0; }
.vpg-ig-spread .vpg-ig-footer { grid-column: 1 / -1; margin-top: 12px; padding-top: 8px; }
.vpg-ig-spread .vpg-ig-footer p { display: inline; margin-right: 12px; }
.vpg-ig-page .vpg-ig-error { font-size: 14px; line-height: 1.5; }
`

const NARROW = 560

/** What exports need from a live page; looked up by its root element. */
const pages = new WeakMap<Element, { sandboxes: Array<{ host: HTMLElement, handle: SandboxHandle }> }>()

function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined)
    node.textContent = text
  return node
}

/** What a reader sees at once: the first scrolling box around the page, or none when the window itself scrolls. */
function findView(root: HTMLElement): HTMLElement | null {
  for (let node: HTMLElement | null = root; node && node !== document.body; node = node.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(node).overflowY))
      return node
  }
  return null
}

function isVisual(block: InfographicBlock): boolean {
  const kind = blockKind(block)
  return kind !== null && kind !== 'text' && kind !== 'stats'
}

/** Text with `**bold**`; a bold name that is highlighted on the page takes the accent, like its mark. */
function richText(text: string, lit: Set<string>): HTMLElement {
  const paragraph = el('p', 'vpg-ig-text')
  text.split(/\*\*(.+?)\*\*/).forEach((part, i) => {
    if (i % 2 === 0) {
      paragraph.append(part)
      return
    }
    paragraph.append(el('strong', lit.has(part.toLowerCase()) ? 'vpg-ig-lit' : '', part))
  })
  return paragraph
}

function statList(stats: string[]): HTMLElement {
  const list = el('div', 'vpg-ig-stats')
  stats.forEach((stat, i) => {
    const [value, label = '', note = ''] = stat.split('|').map(part => part.trim())
    // The last number is the point the others lead up to.
    const item = el('div', `vpg-ig-stat${stats.length > 1 && i === stats.length - 1 ? ' vpg-ig-lit' : ''}`)
    item.append(el('p', 'vpg-ig-value', value), el('p', 'vpg-ig-label', label))
    if (note)
      item.append(el('p', 'vpg-ig-stat-note', note))
    list.append(item)
  })
  return list
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
}

/** Contrast an accent needs to carry large numbers and names, not just fill a bar. */
const MIN_ACCENT_CONTRAST = 3.6

/**
 * The chart theme with an accent strong enough for text. Marks take the same colour, so a name in a
 * sentence and its arrow in the picture match.
 */
function pageTheme(theme: D3ChartTheme): D3ChartTheme {
  const contrast = (color: string): number => {
    const [a, b] = [luminance(color), luminance(theme.surface)]
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  }
  let accent = theme.accent
  for (let step = 1; step <= 6 && contrast(accent) < MIN_ACCENT_CONTRAST; step++)
    accent = mixColor(theme.accent, theme.isDark ? '#ffffff' : '#000000', step * 0.1)
  return { ...theme, accent, palette: [accent, ...theme.palette.slice(1)] }
}

function applyTheme(root: HTMLElement, theme: D3ChartTheme): void {
  // Newspaper graphics set their words in a serif; terminal looks stay monospaced throughout.
  const display = theme.fontDisplay === CHART_FONT_MONO ? CHART_FONT_MONO : CHART_FONT_SERIF
  const vars = { ink: theme.ink, title: theme.title, muted: theme.muted, accent: theme.fillMode === 'pattern' ? theme.ink : theme.accent, surface: theme.surface, grid: theme.grid, sans: theme.fontLabel, display }
  for (const [name, value] of Object.entries(vars))
    root.style.setProperty(`--ig-${name}`, value)
}

export function mountInfographic(container: HTMLElement, initial: D3ChartSpec, onStatus?: (status: D3ChartStatus) => void): D3ChartHandle {
  const root = el('div', 'vpg-ig')
  const style = document.createElement('style')
  style.textContent = PAGE_CSS
  const page = el('div', 'vpg-ig-page')
  page.setAttribute('role', 'article')
  root.append(style, page)
  container.append(root)
  const tooltip = createTooltip(container)
  let spec = initial
  let width = 0
  let viewHeight = 0
  let generation = 0
  let charts: D3ChartHandle[] = []
  let sandboxes: Array<{ host: HTMLElement, handle: SandboxHandle }> = []

  function clear(): void {
    charts.forEach(chart => chart.destroy())
    sandboxes.forEach(({ handle }) => handle.destroy())
    charts = []
    sandboxes = []
    tooltip.hide()
  }

  function mountChart(host: HTMLElement, block: InfographicBlock, height: number): void {
    const current = generation
    const config = chartBlockConfig(block.chart!, spec.data)
    host.style.height = `${height}px`
    const theme = pageTheme(spec.theme)
    // One highlighted series wears the page's accent, whatever its place in the palette.
    const chartTheme = block.chart!.highlight?.length === 1 ? { ...theme, palette: theme.palette.map(() => theme.accent) } : theme
    const chartSpec: D3ChartSpec = { config, data: spec.data, theme: chartTheme, animate: spec.animate }
    const load = chartEngine(config) === 'echarts'
      ? import('../echarts/index.js').then(m => m.mountEChart)
      : import('../d3/index.js').then(m => m.mountD3Chart)
    load.then((mount) => {
      if (current === generation)
        charts.push(mount(host, chartSpec))
    }).catch((error: unknown) => {
      host.textContent = `Could not draw this chart: ${error instanceof Error ? error.message : String(error)}`
    })
  }

  /** Whether the page could be set as a spread at all; a freeform visual only knows its height later. */
  function canSpread(): boolean {
    if (width < SPREAD_MIN_WIDTH)
      return false
    try {
      const { blocks } = expandInfographic(spec.config, spec.data)
      const visuals = blocks.filter(isVisual)
      return visuals.length > 0 && visuals.length <= SPREAD_MAX_VISUALS && !blocks.some(block => block.html || block.code)
    }
    catch {
      return false
    }
  }

  /** The page fits one view where it can: as an article, else as a spread, else as an article that scrolls. */
  function render(): void {
    build(false)
    viewHeight = findView(root)?.clientHeight ?? 0
    if (viewHeight === 0 || page.offsetHeight <= viewHeight || !canSpread())
      return
    build(true)
    if (page.offsetHeight > viewHeight)
      build(false)
  }

  function build(spread: boolean): void {
    const next = Math.floor(root.clientWidth || container.clientWidth)
    if (next <= 0)
      return
    width = next
    generation++
    clear()
    root.classList.toggle('vpg-ig-narrow', width < NARROW)
    root.classList.toggle('vpg-ig-spread', spread)
    const { config, data } = spec
    const theme = pageTheme(spec.theme)
    applyTheme(root, theme)
    const notes: string[] = []
    page.replaceChildren()
    const { errors } = checkInfographic(config, data)
    const text = (value: string): string => resolveFacts(value, data).text
    let content: ReturnType<typeof expandInfographic>
    try {
      content = expandInfographic(config, data)
    }
    catch (error) {
      page.append(el('p', 'vpg-ig-error', `This infographic could not be drawn: ${(error as Error).message}`))
      onStatus?.({ notes: errors })
      return
    }

    // A spread keeps the words together in their own column; an article runs straight down the page.
    const side = spread ? el('div', 'vpg-ig-side') : page
    if (spread)
      page.append(side)
    if (content.kicker)
      side.append(el('p', 'vpg-ig-kicker', text(content.kicker)))
    if (content.headline)
      side.append(el('h2', 'vpg-ig-headline', text(content.headline)))
    if (content.dek)
      side.append(el('p', 'vpg-ig-dek', text(content.dek)))
    const lit = new Set(content.blocks.flatMap(block => [...(block.chart?.highlight ?? []), ...(block.dots?.highlight ?? []), ...(block.swarm?.highlight ?? [])]).map(name => name.toLowerCase()))
    const list = el('div', 'vpg-ig-blocks')
    // Set before drawing, because each visual measures the space it is given.
    list.dataset.visuals = String(content.blocks.filter(isVisual).length)
    page.append(list)

    for (const block of content.blocks) {
      const kind = blockKind(block)
      if (!kind)
        continue
      const item = el('section', 'vpg-ig-block')
      if (block.w)
        item.dataset.w = block.w
      if (block.title)
        item.append(el('h3', 'vpg-ig-title', text(block.title)))
      const parent = spread && !isVisual(block) ? side : list
      parent.append(item)
      const host = el('div', kind === 'chart' ? 'vpg-ig-plot' : 'vpg-ig-visual')
      // In a spread a visual may give up some height, so that the page fits the view.
      const room = spread ? viewHeight - 2 * SPREAD_PADDING - SPREAD_FOOTER - (block.title ? 32 : 0) - (block.note ? 28 : 0) : undefined
      try {
        if (kind === 'text') {
          item.append(richText(text(block.text!), lit))
        }
        else if (kind === 'stats') {
          item.append(statList(block.stats!.map(text)))
        }
        else {
          item.append(host)
          if (kind === 'chart') {
            const height = block.h ?? CHART_HEIGHT
            mountChart(host, block, room ? Math.min(height, Math.max(200, room)) : height)
          }
          else if (kind === 'html' || kind === 'code') {
            const only = content.blocks.length === 1
            const handle = mountSandbox(host, {
              html: block.html && resolveFacts(block.html, data, escapeHtml).text,
              css: block.css,
              code: block.code,
              data,
              width: host.clientWidth || width,
              height: block.h ?? (only ? Math.max(CHART_HEIGHT, container.clientHeight - page.offsetHeight - 40) : CHART_HEIGHT),
              theme,
              autoHeight: true,
              onError: (message) => {
                notes.push(`Custom visual: ${message}`)
                // A frame that was taken off the page cannot show its own error.
                if (!host.querySelector('iframe'))
                  host.replaceChildren(el('p', 'vpg-ig-error', `This visual could not be drawn: ${message}`))
                onStatus?.({ notes: [...errors, ...notes] })
              },
            })
            sandboxes.push({ host, handle })
          }
          else {
            const ctx: VisualContext = { theme, rows: data, width: Math.max(240, host.clientWidth || width), tooltip, notes, room }
            const named = Object.fromEntries(Object.entries(block[kind]!).map(([role, name]) =>
              [role, typeof name === 'string' && role !== 'from' && role !== 'to' ? findColumn(data, name) ?? name : name]))
            const draw = { why: drawWhy, leak: drawLeak, dots: drawDots, swarm: drawSwarm }[kind] as (host: HTMLElement, ctx: VisualContext, spec: unknown) => void
            draw(host, ctx, named)
          }
        }
      }
      catch (error) {
        item.append(el('p', 'vpg-ig-error', `Could not draw this part: ${error instanceof Error ? error.message : String(error)}`))
      }
      if (block.note)
        item.append(el('p', 'vpg-ig-note', text(block.note)))
    }

    const options = config.options ?? {}
    const footer = el('footer', 'vpg-ig-footer')
    const source = [options.source ? `Source: ${options.source}` : '', `${data.length.toLocaleString('en-US')} rows`].filter(Boolean).join(' · ')
    footer.append(...[source, content.footnote, options.footnote ?? '', ...notes, ...errors].filter(Boolean).map(line => el('p', '', line)))
    page.append(footer)
    pages.set(root, { sandboxes })
    onStatus?.({ notes: [...errors, ...notes] })
  }

  let frame = 0
  const view = findView(root)
  // Height follows the content, so only a new width calls for a redraw, or a new view height when the layout depends on it.
  const observer = typeof ResizeObserver === 'undefined'
    ? null
    : new ResizeObserver(() => {
        const sameWidth = Math.abs(Math.floor(root.clientWidth) - width) < 2
        const sameView = Math.abs((view?.clientHeight ?? 0) - viewHeight) < 2
        if (sameWidth && (sameView || !canSpread()))
          return
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(render)
      })
  observer?.observe(root)
  if (view && view !== root)
    observer?.observe(view)
  const settle = (): void => {
    tooltip.hide()
    page.querySelectorAll('.vpg-ig-plot').forEach(plot => plot.dispatchEvent(new Event(CHART_SETTLE_EVENT)))
  }
  container.addEventListener(CHART_SETTLE_EVENT, settle)
  render()

  return {
    update(next) {
      spec = next
      render()
    },
    destroy() {
      generation++
      cancelAnimationFrame(frame)
      observer?.disconnect()
      container.removeEventListener(CHART_SETTLE_EVENT, settle)
      clear()
      root.remove()
      container.querySelector('.vpg-d3-tooltip')?.remove()
    },
  }
}

const XHTML = 'http://www.w3.org/1999/xhtml'

function svgDataUrl(markup: string, width: number, height: number, root: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject width="100%" height="100%"><div xmlns="${XHTML}" ${root}>${markup}</div></foreignObject></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/** Chart rules from the host page's stylesheets, which a picture cannot reach by itself. */
function chartCss(): string {
  const rules: string[] = []
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        if (/\.vpg-(?:d3|ec)-/.test(rule.cssText) && !/[<>&]/.test(rule.cssText))
          rules.push(rule.cssText)
      }
    }
    catch {
      // A stylesheet from another origin; charts carry their colours inline, so little is lost.
    }
  }
  return rules.join('\n')
}

export interface InfographicPicture {
  /** The whole page as an SVG `data:` URL, including the parts scrolled out of view */
  url: string
  width: number
  height: number
}

/**
 * The whole infographic as one picture. Freeform visuals go in as images of their own: inside an
 * image no script runs and nothing loads, so agent markup stays contained in an exported file too.
 * `frame: false` leaves out the headline and footer, for a card that has its own.
 */
export async function pictureInfographic(root: HTMLElement, { frame = true }: { frame?: boolean } = {}): Promise<InfographicPicture> {
  const page = root.querySelector<HTMLElement>('.vpg-ig-page')!
  const width = Math.ceil(page.offsetWidth)
  // In a spread the words stand beside the pictures, so the taller of the two columns counts.
  const words = Array.from(page.querySelectorAll<HTMLElement>('.vpg-ig-side .vpg-ig-block')).reduce((sum, block) => sum + block.offsetHeight + 14, 0)
  const height = frame ? Math.ceil(page.offsetHeight) : Math.ceil(Math.max(words, page.querySelector<HTMLElement>('.vpg-ig-blocks')!.offsetHeight)) + 32
  const copy = root.cloneNode(true) as HTMLElement
  const fonts = getComputedStyle(root).fontFamily.replace(/"/g, '\'')
  const parsed = await Promise.all((pages.get(root)?.sandboxes ?? []).map(async ({ host, handle }) => {
    const box = { width: Math.ceil(host.clientWidth), height: Math.ceil(host.clientHeight) }
    const markup = await handle.snapshot()
    return { ...box, url: markup && svgDataUrl(markup, box.width, box.height, '') }
  }))
  copy.querySelectorAll('.vpg-d3-sandbox-frame').forEach((frame, i) => {
    const { url, width: w, height: h } = parsed[i] ?? {}
    const image = document.createElement('img')
    if (url)
      image.src = url
    image.setAttribute('style', `display:block;width:${w}px;height:${h}px`)
    frame.replaceWith(image)
  })
  const canvases = root.querySelectorAll('canvas')
  copy.querySelectorAll('canvas').forEach((canvas, i) => {
    const image = document.createElement('img')
    image.src = canvases[i].toDataURL('image/png')
    image.className = canvas.className
    image.setAttribute('style', canvas.getAttribute('style') ?? '')
    canvas.replaceWith(image)
  })
  copy.querySelectorAll('.vpg-ec-menu,.vpg-d3-tooltip,.vpg-ec-tooltip').forEach(node => node.remove())
  if (!frame) {
    copy.querySelectorAll('.vpg-ig-kicker,.vpg-ig-headline,.vpg-ig-dek,.vpg-ig-footer').forEach(node => node.remove())
    copy.querySelector<HTMLElement>('.vpg-ig-page')!.style.padding = '16px 24px'
    copy.querySelector<HTMLElement>('.vpg-ig-blocks')!.style.marginTop = '0'
  }
  const extra = document.createElement('style')
  extra.textContent = chartCss()
  copy.prepend(extra)
  copy.style.height = `${height}px`
  copy.style.overflow = 'hidden'
  const markup = new XMLSerializer().serializeToString(copy)
  return { url: svgDataUrl(markup, width, height, `style="font-family:${escapeHtml(fonts)};--font-sans:${escapeHtml(fonts)}"`), width, height }
}
