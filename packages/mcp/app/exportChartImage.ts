import type { GifFrame } from './gifEncoder'
import { encodeGif89a } from './gifEncoder'

/**
 * Exports the rendered chart inside a Studio Visual pane (D3 exhibit or ApexCharts)
 * as a crisp 2x HiDPI PNG image OR an animated GIF89a (capturing live SVG animations
 * or generating a smooth reveal animation for static exhibits).
 */

export function slugFilename(name: string, ext: 'png' | 'gif'): string {
  const clean = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `${clean || 'tinypivot-chart'}.${ext}`
}

export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length === 0)
    return []
  const lines: string[] = []
  let current = words[0]
  for (let i = 1; i < words.length; i++) {
    const candidate = `${current} ${words[i]}`
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate
    }
    else {
      lines.push(current)
      current = words[i]
    }
  }
  lines.push(current)
  return lines
}

export function resolveBackground(container: HTMLElement): string {
  let node: HTMLElement | null = container
  while (node) {
    const bg = window.getComputedStyle(node).backgroundColor
    if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)')
      return bg
    node = node.parentElement
  }
  return '#ffffff'
}

const TRANSIENT_SVG_SELECTORS = [
  '.apexcharts-xcrosshairs',
  '.apexcharts-ycrosshairs',
  '.apexcharts-ycrosshairs-hidden',
  '.apexcharts-zoom-rect',
  '.apexcharts-selection-rect',
  '.svg_select_shape',
  '.svg_select_handle',
  '.apexcharts-tooltip',
  '.apexcharts-xaxistooltip',
  '.apexcharts-yaxistooltip',
  '.apexcharts-toolbar',
  '.apexcharts-element-hidden',
  '.apexcharts-series-collapsed',
  '.apexcharts-hide .apexcharts-series-points',
  '.vpg-d3-crosshair',
].join(', ')

const IDENTITY_COLOR_MATRIX = '1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0'

/**
 * Clears transient hover, crosshair, focus, and tooltip state on a chart
 * container before capturing or exporting an image so cursor movement toward
 * Export/Share buttons never leaves a column highlighted in the output.
 */
export function unfocusChart(container: HTMLElement | null): void {
  if (!container || typeof document === 'undefined')
    return

  const active = document.activeElement
  if (active && container.contains(active) && typeof (active as HTMLElement).blur === 'function')
    (active as HTMLElement).blur()

  // ApexCharts: dispatch mouseout/mouseleave on chart + any hover-filtered marks
  // so ApexCharts resets hover filters, enlarged markers, and active crosshairs.
  const apexLeaveTargets = container.querySelectorAll(
    '.apexcharts-svg, .apexcharts-inner, .apexcharts-grid, .apexcharts-legend-series',
  )
  for (const el of apexLeaveTargets) {
    el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))
  }

  const apexFilteredMarks = container.querySelectorAll(
    '.apexcharts-bar-area[filter], .apexcharts-pie-area[filter], .apexcharts-area[filter], .apexcharts-marker[filter]',
  )
  for (const el of apexFilteredMarks)
    el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))

  container
    .querySelectorAll('.apexcharts-xcrosshairs, .apexcharts-ycrosshairs, .apexcharts-tooltip, .apexcharts-xaxistooltip, .apexcharts-yaxistooltip')
    .forEach(el => el.classList.remove('apexcharts-active'))
  container
    .querySelectorAll('.apexcharts-canvas')
    .forEach(el => el.classList.remove('apexcharts-tooltip-active'))
  container
    .querySelectorAll('.legend-mouseover-inactive')
    .forEach(el => el.classList.remove('legend-mouseover-inactive'))

  // D3 exhibits: clear focus-dimming, hover crosshairs, and floating tooltips.
  const d3Targets = container.querySelectorAll('.vpg-d3-mark, .vpg-d3-host svg, .vpg-d3-host rect[style*="crosshair"]')
  for (const el of d3Targets) {
    if (typeof PointerEvent !== 'undefined')
      el.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false }))
    el.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))
    el.dispatchEvent(new FocusEvent('blur', { bubbles: false }))
  }
  container.querySelectorAll('.vpg-d3-host svg').forEach(el => el.classList.remove('vpg-d3-focus'))
  container.querySelectorAll('.vpg-d3-mark').forEach(el => el.classList.remove('vpg-d3-on'))
  container.querySelectorAll('.vpg-d3-crosshair').forEach(el => el.setAttribute('opacity', '0'))
  container.querySelectorAll<HTMLElement>('.vpg-d3-tooltip').forEach((el) => {
    el.hidden = true
  })
}

/**
 * Strips interactive hover/crosshair/selection overlays and neutralizes hover
 * brightness filters on a cloned chart SVG before serialization.
 */
export function sanitizeSvgCloneForExport(
  clone: SVGSVGElement,
  options: { stripEmbeddedTitle?: boolean } = {},
): void {
  clone.querySelectorAll(TRANSIENT_SVG_SELECTORS).forEach(el => el.remove())

  // Neutralize ApexCharts hover/active lighten/darken feColorMatrix while preserving
  // any theme drop-shadow/glow filters chained after it.
  clone.querySelectorAll('filter feColorMatrix[result="brightness"]').forEach((matrix) => {
    matrix.setAttribute('values', IDENTITY_COLOR_MATRIX)
  })

  clone.querySelectorAll('[selected]').forEach(el => el.removeAttribute('selected'))
  clone.querySelectorAll('.legend-mouseover-inactive').forEach(el => el.classList.remove('legend-mouseover-inactive'))

  // Remove dynamic hover-only markers (line/area charts with default-marker-size="0").
  clone.querySelectorAll('.apexcharts-marker[default-marker-size="0"]').forEach(el => el.remove())

  // Remove D3 focus-dimming state if any lingered on the clone.
  clone.classList.remove('vpg-d3-focus')
  clone.querySelectorAll('.vpg-d3-on').forEach(el => el.classList.remove('vpg-d3-on'))

  if (options.stripEmbeddedTitle)
    clone.querySelectorAll('.apexcharts-title-text, .apexcharts-subtitle-text').forEach(el => el.remove())
}

export function prepareSvgDataUrl(
  svg: SVGSVGElement,
  width: number,
  height: number,
  options: { stripEmbeddedTitle?: boolean } = {},
): string {
  const clone = svg.cloneNode(true) as SVGSVGElement
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink')
  clone.setAttribute('width', String(width))
  clone.setAttribute('height', String(height))
  if (!clone.getAttribute('viewBox'))
    clone.setAttribute('viewBox', `0 0 ${width} ${height}`)

  const origTexts = svg.querySelectorAll('text')
  const cloneTexts = clone.querySelectorAll('text')
  for (let i = 0; i < Math.min(origTexts.length, cloneTexts.length); i++) {
    const style = window.getComputedStyle(origTexts[i])
    const target = cloneTexts[i]
    if (!target.getAttribute('font-family'))
      target.setAttribute('font-family', style.fontFamily)
    if (!target.getAttribute('font-size'))
      target.setAttribute('font-size', style.fontSize)
    if (!target.getAttribute('fill') && style.fill)
      target.setAttribute('fill', style.fill)
  }

  sanitizeSvgCloneForExport(clone, options)

  const xml = new XMLSerializer().serializeToString(clone)
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not rasterize chart SVG to image.'))
    img.src = src
  })
}

export interface ExhibitLegendItem {
  label: string
  swatchColor: string
  textColor: string
}

export interface ExhibitLayout {
  svg: SVGSVGElement
  svgW: number
  svgH: number
  canvasW: number
  totalH: number
  padX: number
  padY: number
  bg: string
  chartY: number
  kickerText: string
  headlineText: string
  dekText: string
  footerLines: string[]
  keyMeta: ExhibitLegendItem[]
  drawChrome: (ctx: CanvasRenderingContext2D) => void
}

export function measureExhibit(container: HTMLElement): ExhibitLayout {
  unfocusChart(container)
  const svg = (container.querySelector('.vpg-d3-host svg') ?? container.querySelector('.apexcharts-svg') ?? container.querySelector('svg')) as SVGSVGElement | null
  if (!svg)
    throw new Error('No SVG chart found to export.')

  const svgRect = svg.getBoundingClientRect()
  const svgW = Math.max(320, Math.round(svgRect.width || Number(svg.getAttribute('width')) || 720))
  const svgH = Math.max(200, Math.round(svgRect.height || Number(svg.getAttribute('height')) || 420))

  const hostEl = (container.querySelector('.vpg-d3-host') ?? container) as HTMLElement
  const bg = resolveBackground(hostEl)
  const kickerEl = container.querySelector<HTMLElement>('.vpg-d3-kicker')
  const headlineEl = container.querySelector<HTMLElement>('.vpg-d3-headline')
  const dekEl = container.querySelector<HTMLElement>('.vpg-d3-dek')
  const keyItems = [...container.querySelectorAll<HTMLElement>('.vpg-d3-key-item')]
  const footerEls = [...container.querySelectorAll<HTMLElement>('.vpg-d3-footnote, .tp-visual-footer-line')]

  const padX = 24
  const padY = 20
  const canvasW = svgW + padX * 2
  const contentW = svgW

  const measureCanvas = document.createElement('canvas')
  const mctx = measureCanvas.getContext('2d')
  if (!mctx)
    throw new Error('Canvas 2D context is unavailable.')

  const kickerText = kickerEl && !kickerEl.hidden ? kickerEl.textContent?.trim() ?? '' : ''
  const headlineText = headlineEl && !headlineEl.hidden ? headlineEl.textContent?.trim() ?? '' : ''
  const dekText = dekEl && !dekEl.hidden ? dekEl.textContent?.trim() ?? '' : ''
  const footerLines = footerEls
    .filter(el => !el.hidden)
    .map(el => el.textContent?.trim() ?? '')
    .filter(Boolean)

  const headlineFont = headlineEl ? window.getComputedStyle(headlineEl) : null
  const kickerFont = kickerEl ? window.getComputedStyle(kickerEl) : null
  const dekFont = dekEl ? window.getComputedStyle(dekEl) : null
  const footerFont = footerEls[0] ? window.getComputedStyle(footerEls[0]) : null
  const fallbackSans = 'system-ui, -apple-system, sans-serif'

  let headerH = 0
  if (kickerText)
    headerH += 26
  let wrappedHeadline: string[] = []
  if (headlineText) {
    mctx.font = `700 18px ${headlineFont?.fontFamily || fallbackSans}`
    wrappedHeadline = wrapText(mctx, headlineText, contentW)
    headerH += wrappedHeadline.length * 24 + 4
  }
  let wrappedDek: string[] = []
  if (dekText) {
    mctx.font = `400 13px ${dekFont?.fontFamily || fallbackSans}`
    wrappedDek = wrapText(mctx, dekText, contentW)
    headerH += wrappedDek.length * 18 + 6
  }
  if (keyItems.length > 0)
    headerH += 22
  if (headerH > 0)
    headerH += 6

  const wrappedFooter: string[] = []
  if (footerLines.length > 0) {
    mctx.font = `400 11px ${footerFont?.fontFamily || fallbackSans}`
    for (const line of footerLines)
      wrappedFooter.push(...wrapText(mctx, line, contentW))
  }
  const footerH = wrappedFooter.length > 0 ? 16 + wrappedFooter.length * 16 : 0
  const chartY = padY + headerH
  const totalH = chartY + svgH + footerH + padY

  const d3KeyMeta: ExhibitLegendItem[] = keyItems
    .map((item) => {
      const label = item.textContent?.trim() ?? ''
      const swatch = item.querySelector<HTMLElement>('.vpg-d3-swatch')
      return {
        label,
        swatchColor: swatch ? window.getComputedStyle(swatch).backgroundColor : '#38bdf8',
        textColor: window.getComputedStyle(item).color || '#334155',
      }
    })
    .filter(k => k.label.length > 0)

  const apexSeriesFills = [...svg.querySelectorAll<SVGElement>('.apexcharts-series')]
    .map((g) => {
      const shape = g.querySelector<SVGElement>('path, rect, circle')
      const attr = shape?.getAttribute('fill')
      if (attr && attr !== 'none' && attr !== 'transparent')
        return attr
      const comp = shape ? window.getComputedStyle(shape).fill : ''
      return comp && comp !== 'none' && comp !== 'rgba(0, 0, 0, 0)' ? comp : ''
    })

  const apexKeyMeta: ExhibitLegendItem[] = d3KeyMeta.length > 0
    ? []
    : [...container.querySelectorAll<HTMLElement>('.apexcharts-legend-series')]
        .map((item, idx) => {
          const textEl = item.querySelector<HTMLElement>('.apexcharts-legend-text')
          const marker = item.querySelector<HTMLElement>('.apexcharts-legend-marker')
          const markerSvgFill = marker?.querySelector<SVGElement>('path, rect, circle')?.getAttribute('fill')
          const markerBg = marker ? window.getComputedStyle(marker).backgroundColor : ''
          const markerStyleColor = marker?.style.color || ''
          const validColor = [markerSvgFill, markerBg, markerStyleColor, apexSeriesFills[idx]]
            .find(c => Boolean(c && c !== 'none' && c !== 'transparent' && c !== 'rgba(0, 0, 0, 0)'))
          return {
            label: (textEl?.textContent ?? item.textContent ?? '').trim(),
            swatchColor: validColor || '#38bdf8',
            textColor: textEl ? window.getComputedStyle(textEl).color || '#334155' : '#334155',
          }
        })
        .filter(k => k.label.length > 0)

  const keyMeta = d3KeyMeta.length > 0 ? d3KeyMeta : apexKeyMeta

  const drawChrome = (ctx: CanvasRenderingContext2D) => {
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, canvasW, totalH)

    let y = padY
    if (kickerText) {
      const color = kickerFont?.color || '#0284c7'
      ctx.font = `600 11px ${kickerFont?.fontFamily || fallbackSans}`
      const pillW = ctx.measureText(kickerText).width + 16
      ctx.save()
      ctx.globalAlpha = 0.12
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.roundRect(padX, y, pillW, 20, 10)
      ctx.fill()
      ctx.restore()
      ctx.fillStyle = color
      ctx.textBaseline = 'middle'
      ctx.fillText(kickerText, padX + 8, y + 10.5)
      y += 26
    }

    ctx.textBaseline = 'top'
    if (wrappedHeadline.length > 0) {
      ctx.font = `700 18px ${headlineFont?.fontFamily || fallbackSans}`
      ctx.fillStyle = headlineFont?.color || '#0f172a'
      for (const line of wrappedHeadline) {
        ctx.fillText(line, padX, y)
        y += 24
      }
      y += 2
    }

    if (wrappedDek.length > 0) {
      ctx.font = `400 13px ${dekFont?.fontFamily || fallbackSans}`
      ctx.fillStyle = dekFont?.color || '#64748b'
      for (const line of wrappedDek) {
        ctx.fillText(line, padX, y)
        y += 18
      }
      y += 4
    }

    if (keyMeta.length > 0) {
      let kx = padX
      ctx.font = `500 11px ${fallbackSans}`
      for (const item of keyMeta) {
        const itemW = 14 + ctx.measureText(item.label).width + 14
        if (kx + itemW > padX + contentW)
          break
        ctx.fillStyle = item.swatchColor || '#38bdf8'
        ctx.fillRect(kx, y + 2, 10, 10)
        ctx.fillStyle = item.textColor
        ctx.fillText(item.label, kx + 14, y + 1)
        kx += itemW
      }
    }

    if (wrappedFooter.length > 0) {
      let fy = chartY + svgH + 8
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(padX, fy)
      ctx.lineTo(padX + contentW, fy)
      ctx.stroke()
      fy += 8
      ctx.font = `400 11px ${footerFont?.fontFamily || fallbackSans}`
      ctx.fillStyle = footerFont?.color || '#64748b'
      for (const line of wrappedFooter) {
        ctx.fillText(line, padX, fy)
        fy += 16
      }
    }
  }

  return {
    svg,
    svgW,
    svgH,
    canvasW,
    totalH,
    padX,
    padY,
    bg,
    chartY,
    kickerText,
    headlineText,
    dekText,
    footerLines,
    keyMeta,
    drawChrome,
  }
}

export function triggerDownload(url: string, filename: string): void {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
}

export async function exportChartElementToPng(container: HTMLElement | null, chartTitle: string): Promise<string> {
  if (!container)
    throw new Error('No chart container is visible.')
  const layout = measureExhibit(container)
  const scale = 2
  const canvas = document.createElement('canvas')
  canvas.width = layout.canvasW * scale
  canvas.height = layout.totalH * scale
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)
  layout.drawChrome(ctx)

  const img = await loadImage(prepareSvgDataUrl(layout.svg, layout.svgW, layout.svgH))
  ctx.drawImage(img, layout.padX, layout.chartY, layout.svgW, layout.svgH)

  const filename = slugFilename(chartTitle, 'png')
  triggerDownload(canvas.toDataURL('image/png'), filename)
  return filename
}

/**
 * Exports an animated GIF89a of the chart exhibit.
 * Samples live SVG changes over ~1.4s; if the chart is static, renders a smooth
 * left-to-right reveal animation with a hold on the final frame for slide decks & Slack.
 */
export async function exportChartElementToGif(container: HTMLElement | null, chartTitle: string): Promise<string> {
  if (!container)
    throw new Error('No chart container is visible.')
  const layout = measureExhibit(container)

  const maxW = 840
  const scale = layout.canvasW > maxW ? maxW / layout.canvasW : 1
  const outW = Math.max(160, Math.round(layout.canvasW * scale))
  const outH = Math.max(120, Math.round(layout.totalH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!

  // Sample 10 live frames (120ms apart) to capture running animations or transitions.
  const snapshots: string[] = []
  for (let i = 0; i < 10; i++) {
    snapshots.push(prepareSvgDataUrl(layout.svg, layout.svgW, layout.svgH))
    if (i < 9)
      await new Promise(resolve => setTimeout(resolve, 120))
  }
  const hasLiveMotion = new Set(snapshots).size > 1
  const frames: GifFrame[] = []

  if (hasLiveMotion) {
    for (let i = 0; i < snapshots.length; i++) {
      ctx.save()
      ctx.scale(scale, scale)
      layout.drawChrome(ctx)
      const img = await loadImage(snapshots[i])
      ctx.drawImage(img, layout.padX, layout.chartY, layout.svgW, layout.svgH)
      ctx.restore()
      const rgba = ctx.getImageData(0, 0, outW, outH).data
      frames.push({ rgba: new Uint8ClampedArray(rgba), delayCs: i === snapshots.length - 1 ? 120 : 12 })
    }
  }
  else {
    const img = await loadImage(snapshots[0])
    const steps = 14
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      const eased = 1 - (1 - t) ** 3
      ctx.save()
      ctx.scale(scale, scale)
      layout.drawChrome(ctx)
      ctx.save()
      ctx.beginPath()
      ctx.rect(layout.padX, layout.chartY, layout.svgW * eased, layout.svgH)
      ctx.clip()
      ctx.globalAlpha = Math.min(1, 0.35 + 0.65 * eased)
      ctx.drawImage(img, layout.padX, layout.chartY, layout.svgW, layout.svgH)
      ctx.restore()
      ctx.restore()
      const rgba = ctx.getImageData(0, 0, outW, outH).data
      frames.push({ rgba: new Uint8ClampedArray(rgba), delayCs: i === steps ? 160 : 7 })
    }
  }

  const gifBytes = encodeGif89a(outW, outH, frames)
  const blob = new Blob([gifBytes.buffer as ArrayBuffer], { type: 'image/gif' })
  const url = URL.createObjectURL(blob)
  const filename = slugFilename(chartTitle, 'gif')
  triggerDownload(url, filename)
  setTimeout(() => URL.revokeObjectURL(url), 5000)
  return filename
}
