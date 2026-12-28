import type { ExhibitLayout } from './exportChartImage'
import { legendSwatchWidth, loadImage, measureExhibit, prepareSvgDataUrl, slugFilename, triggerDownload, wrapText } from './exportChartImage'

/**
 * Ray.so / Carbon-style Social Card renderer for TinyPivot charts and tables.
 *
 * Composes a floating 2x HiDPI editorial card (SVG chart exhibit OR rendered
 * pivot/data table with tabular numbers, totals, and peak highlights) over a
 * curated gradient mesh + subtle film grain backdrop, ready for 1-click Copy PNG
 * or Download PNG on X, LinkedIn, Slack, and Reddit.
 */

export type SocialBackdropId = 'linen' | 'slate' | 'terracotta' | 'pine' | 'obsidian' | 'clean'
export type SocialChromeStyle = 'macos' | 'editorial' | 'none'
export type SocialAspectPreset = 'auto' | 'wide' | 'portrait' | 'square'
export type SocialPaddingPreset = 'compact' | 'balanced' | 'generous'
export type SocialCardSurface = 'auto' | 'light' | 'paper' | 'dark'

export interface SocialBackdropPreset {
  id: SocialBackdropId
  label: string
  /** Multi-stop linear base gradient (top-left -> bottom-right). */
  stops: [string, string, string]
  /** Soft radial mesh glows layered over the base gradient. */
  glows: Array<{ x: number, y: number, r: number, color: string }>
  /** Badge & attribution ink that reads crisply on this backdrop. */
  badgeInk: string
  badgeSubInk: string
  /** CSS preview swatch for the modal picker. */
  swatchCss: string
  /** Recommended default surface when card surface is set to 'auto' on tables. */
  defaultTableSurface: 'light' | 'paper' | 'dark'
}

export const SOCIAL_BACKDROPS: readonly SocialBackdropPreset[] = [
  {
    id: 'linen',
    label: 'Sunlit Linen',
    stops: ['#faf1e4', '#f2dbc1', '#e4c2a2'],
    glows: [
      { x: 0.16, y: 0.14, r: 0.58, color: 'rgba(255, 251, 244, 0.75)' },
      { x: 0.88, y: 0.84, r: 0.52, color: 'rgba(217, 119, 6, 0.18)' },
    ],
    badgeInk: 'rgba(54, 34, 20, 0.82)',
    badgeSubInk: 'rgba(54, 34, 20, 0.52)',
    swatchCss: 'linear-gradient(135deg, #faf1e4 0%, #f2dbc1 55%, #dfba96 100%)',
    defaultTableSurface: 'paper',
  },
  {
    id: 'slate',
    label: 'Nordic Slate',
    stops: ['#0b1324', '#162d4f', '#0d4f6c'],
    glows: [
      { x: 0.18, y: 0.12, r: 0.52, color: 'rgba(56, 189, 248, 0.24)' },
      { x: 0.85, y: 0.85, r: 0.55, color: 'rgba(20, 184, 166, 0.22)' },
    ],
    badgeInk: 'rgba(241, 245, 249, 0.88)',
    badgeSubInk: 'rgba(203, 213, 225, 0.62)',
    swatchCss: 'linear-gradient(135deg, #0b1324 0%, #162d4f 52%, #0e7490 100%)',
    defaultTableSurface: 'light',
  },
  {
    id: 'terracotta',
    label: 'Terracotta Dusk',
    stops: ['#7c2d12', '#c2410c', '#f59e0b'],
    glows: [
      { x: 0.14, y: 0.18, r: 0.55, color: 'rgba(254, 215, 170, 0.28)' },
      { x: 0.86, y: 0.82, r: 0.52, color: 'rgba(124, 45, 18, 0.35)' },
    ],
    badgeInk: 'rgba(255, 250, 244, 0.92)',
    badgeSubInk: 'rgba(255, 237, 213, 0.68)',
    swatchCss: 'linear-gradient(135deg, #7c2d12 0%, #c2410c 50%, #f59e0b 100%)',
    defaultTableSurface: 'paper',
  },
  {
    id: 'pine',
    label: 'Botanical Pine',
    stops: ['#052e2b', '#065f46', '#0f766e'],
    glows: [
      { x: 0.2, y: 0.15, r: 0.55, color: 'rgba(52, 211, 153, 0.22)' },
      { x: 0.84, y: 0.88, r: 0.5, color: 'rgba(251, 191, 36, 0.14)' },
    ],
    badgeInk: 'rgba(236, 253, 245, 0.9)',
    badgeSubInk: 'rgba(167, 243, 208, 0.66)',
    swatchCss: 'linear-gradient(135deg, #052e2b 0%, #065f46 52%, #0d9488 100%)',
    defaultTableSurface: 'light',
  },
  {
    id: 'obsidian',
    label: 'Obsidian',
    stops: ['#09090b', '#18181b', '#27272a'],
    glows: [
      { x: 0.5, y: 0.02, r: 0.65, color: 'rgba(255, 255, 255, 0.08)' },
      { x: 0.88, y: 0.92, r: 0.45, color: 'rgba(14, 165, 233, 0.12)' },
    ],
    badgeInk: 'rgba(244, 244, 245, 0.84)',
    badgeSubInk: 'rgba(161, 161, 170, 0.65)',
    swatchCss: 'linear-gradient(135deg, #09090b 0%, #18181b 55%, #3f3f46 100%)',
    defaultTableSurface: 'dark',
  },
  {
    id: 'clean',
    label: 'Gallery Stone',
    stops: ['#f8fafc', '#eef1f5', '#e2e8f0'],
    glows: [
      { x: 0.2, y: 0.1, r: 0.5, color: 'rgba(255, 255, 255, 0.85)' },
    ],
    badgeInk: 'rgba(30, 41, 59, 0.78)',
    badgeSubInk: 'rgba(71, 85, 105, 0.58)',
    swatchCss: 'linear-gradient(135deg, #f8fafc 0%, #e2e8f0 100%)',
    defaultTableSurface: 'light',
  },
]

export interface SocialTableRow {
  cells: string[]
  isTotal?: boolean
  isSubtotal?: boolean
}

export interface SocialTableData {
  headers: string[]
  rows: SocialTableRow[]
  totalRowCount: number
  numericCols: boolean[]
}

export type SocialCardSource
  = | {
    kind: 'chart'
    exhibit: ExhibitLayout
    defaultTitle: string
    defaultSubtitle: string
    defaultKicker: string
    defaultFooter: string
    windowLabel: string
  }
  | {
    kind: 'table'
    table: SocialTableData
    defaultTitle: string
    defaultSubtitle: string
    defaultKicker: string
    defaultFooter: string
    windowLabel: string
  }

export interface SocialCardOptions {
  backdrop: SocialBackdropId
  chrome: SocialChromeStyle
  aspect: SocialAspectPreset
  padding: SocialPaddingPreset
  surface: SocialCardSurface
  title: string
  subtitle: string
  kicker: string
  footer: string
  windowLabel: string
  showBadge: boolean
  highlightPeaks: boolean
}

interface CardPalette {
  bg: string
  headerBg: string
  chromeBg: string
  ink: string
  mutedInk: string
  faintInk: string
  border: string
  outerBorder: string
  rowStripe: string
  totalBg: string
  accent: string
  peakBg: string
  peakInk: string
  posInk: string
  negInk: string
  isDark: boolean
}

const PADDING_PX: Record<SocialPaddingPreset, { x: number, y: number }> = {
  compact: { x: 40, y: 36 },
  balanced: { x: 64, y: 54 },
  generous: { x: 92, y: 74 },
}

const SANS_FONT = '"Plus Jakarta Sans", "Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
const SERIF_FONT = '"Newsreader", "Iowan Old Style", Georgia, serif'
const MONO_FONT = '"JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace'
const MAX_TABLE_ROWS = 14
const MAX_TABLE_COLS = 8

export function getBackdropPreset(id: SocialBackdropId): SocialBackdropPreset {
  return SOCIAL_BACKDROPS.find(b => b.id === id) ?? SOCIAL_BACKDROPS[0]
}

export function isNumericCellText(raw: string): boolean {
  const s = raw.trim()
  if (!s || s === '—' || s === '-' || s === 'N/A' || s === 'null')
    return false
  return /^[+-]?[$€£¥]?\s*\d[\d,]*(?:\.\d+)?\s*(?:[%kKmMbBtTxX×s]|pts?|ms|tok)?$/.test(s)
}

export function parseNumericValue(raw: string): number | null {
  const s = raw.trim()
  if (!isNumericCellText(s))
    return null
  const cleaned = s.replace(/[$€£¥,\s%×x]|pts?|ms|tok/gi, '')
  const mult = /b$/i.test(cleaned) ? 1e9 : /m$/i.test(cleaned) ? 1e6 : /k$/i.test(cleaned) ? 1e3 : 1
  const num = Number.parseFloat(cleaned.replace(/[kmb]$/i, ''))
  return Number.isFinite(num) ? num * mult : null
}

function isDarkColor(color: string): boolean {
  const match = color.match(/\d+/g)
  if (match && match.length >= 3) {
    const [r, g, b] = match.slice(0, 3).map(Number)
    return (r * 299 + g * 587 + b * 114) / 1000 < 135
  }
  const hex = color.replace('#', '')
  if (hex.length === 6) {
    const r = Number.parseInt(hex.slice(0, 2), 16)
    const g = Number.parseInt(hex.slice(2, 4), 16)
    const b = Number.parseInt(hex.slice(4, 6), 16)
    return (r * 299 + g * 587 + b * 114) / 1000 < 135
  }
  return false
}

function resolveCardPalette(surface: SocialCardSurface, backdrop: SocialBackdropPreset, chartBg?: string): CardPalette {
  const mode = surface === 'auto'
    ? (chartBg ? (isDarkColor(chartBg) ? 'dark' : 'light') : backdrop.defaultTableSurface)
    : surface

  if (mode === 'dark') {
    return {
      bg: chartBg && isDarkColor(chartBg) && surface === 'auto' ? chartBg : '#111622',
      headerBg: 'rgba(255, 255, 255, 0.04)',
      chromeBg: 'rgba(255, 255, 255, 0.03)',
      ink: '#f1f5f9',
      mutedInk: '#94a3b8',
      faintInk: '#64748b',
      border: 'rgba(148, 163, 184, 0.16)',
      outerBorder: 'rgba(255, 255, 255, 0.14)',
      rowStripe: 'rgba(255, 255, 255, 0.025)',
      totalBg: 'rgba(56, 189, 248, 0.10)',
      accent: '#38bdf8',
      peakBg: 'rgba(52, 211, 153, 0.16)',
      peakInk: '#6ee7b7',
      posInk: '#34d399',
      negInk: '#fb7185',
      isDark: true,
    }
  }

  if (mode === 'paper') {
    return {
      bg: '#fcf9f4',
      headerBg: '#f4ede1',
      chromeBg: '#f6f0e6',
      ink: '#1c1917',
      mutedInk: '#57534e',
      faintInk: '#78716c',
      border: 'rgba(120, 113, 108, 0.18)',
      outerBorder: 'rgba(255, 255, 255, 0.72)',
      rowStripe: 'rgba(120, 113, 108, 0.04)',
      totalBg: 'rgba(194, 65, 12, 0.08)',
      accent: '#c2410c',
      peakBg: 'rgba(194, 65, 12, 0.12)',
      peakInk: '#9a3412',
      posInk: '#047857',
      negInk: '#be123c',
      isDark: false,
    }
  }

  return {
    bg: chartBg && !isDarkColor(chartBg) && surface === 'auto' ? chartBg : '#ffffff',
    headerBg: '#f8fafc',
    chromeBg: 'rgba(15, 23, 42, 0.035)',
    ink: '#0f172a',
    mutedInk: '#475569',
    faintInk: '#64748b',
    border: 'rgba(148, 163, 184, 0.22)',
    outerBorder: 'rgba(255, 255, 255, 0.78)',
    rowStripe: 'rgba(15, 23, 42, 0.022)',
    totalBg: 'rgba(14, 116, 144, 0.07)',
    accent: '#0369a1',
    peakBg: 'rgba(14, 165, 233, 0.12)',
    peakInk: '#0369a1',
    posInk: '#047857',
    negInk: '#be123c',
    isDark: false,
  }
}

/**
 * Extracts a clean table matrix from a rendered TinyPivot `.vpg-pivot-table` or `.vpg-table`,
 * expanding rowspans so grouped pivot labels render cleanly on Canvas.
 */
export function extractTableFromElement(container: HTMLElement): SocialTableData | null {
  const tableEl = container.querySelector('.vpg-pivot-table, .vpg-table') as HTMLTableElement | null
  if (!tableEl)
    return null

  const rawTrs = Array.from(tableEl.querySelectorAll('tr'))
  if (rawTrs.length === 0)
    return null

  // Expand rowspans/colspans across a virtual grid so grouped pivots keep clean labels.
  const grid: Array<{ cells: string[], isHeader: boolean, isTotal: boolean, isSubtotal: boolean }> = []
  const carry: Array<{ text: string, remaining: number }> = []

  for (const tr of rawTrs) {
    const rowCells: string[] = []
    const domCells = Array.from(tr.querySelectorAll('th, td'))
    if (domCells.length === 0)
      continue

    let colIdx = 0
    const flushCarry = () => {
      while (carry[colIdx] && carry[colIdx].remaining > 0) {
        rowCells.push(carry[colIdx].text)
        carry[colIdx].remaining -= 1
        colIdx += 1
      }
    }

    for (const cell of domCells) {
      flushCarry()
      const text = (cell.textContent ?? '').replace(/[▸▾▲▼⇅↑↓]/g, '').replace(/\s+/g, ' ').trim()
      const colSpan = Math.max(1, Number(cell.getAttribute('colspan') || 1))
      const rowSpan = Math.max(1, Number(cell.getAttribute('rowspan') || 1))
      for (let c = 0; c < colSpan; c++) {
        rowCells.push(c === 0 ? text : '')
        if (rowSpan > 1)
          carry[colIdx] = { text: '', remaining: rowSpan - 1 }
        colIdx += 1
      }
    }
    flushCarry()

    const isHeader = Boolean(tr.closest('thead')) || domCells.every(c => c.tagName === 'TH')
    const cls = tr.className || ''
    const firstLower = (rowCells[0] ?? '').toLowerCase()
    const isTotal = /grand-total|total-row/.test(cls) || firstLower === 'total' || firstLower === 'grand total'
    const isSubtotal = !isTotal && (/subtotal/.test(cls) || firstLower.endsWith(' total'))
    grid.push({ cells: rowCells, isHeader, isTotal, isSubtotal })
  }

  const headerRow = grid.find(r => r.isHeader) ?? grid[0]
  const bodyRows = grid.filter(r => r !== headerRow && !r.isHeader)
  if (!headerRow || bodyRows.length === 0)
    return null

  const colCount = Math.min(MAX_TABLE_COLS, headerRow.cells.length)
  const headers = headerRow.cells.slice(0, colCount)
  const totalRowCount = bodyRows.length

  // Keep total row at bottom even if body is capped at MAX_TABLE_ROWS.
  const pinnedTotals = bodyRows.filter(r => r.isTotal)
  const regularRows = bodyRows.filter(r => !r.isTotal)
  const visibleRegular = regularRows.slice(0, Math.max(1, MAX_TABLE_ROWS - pinnedTotals.length))
  const rows: SocialTableRow[] = [...visibleRegular, ...pinnedTotals].map(r => ({
    cells: headers.map((_, idx) => r.cells[idx] ?? ''),
    isTotal: r.isTotal,
    isSubtotal: r.isSubtotal,
  }))

  const numericCols = headers.map((_, colIdx) => {
    if (colIdx === 0)
      return false
    const samples = rows.map(r => r.cells[colIdx]).filter(Boolean)
    if (samples.length === 0)
      return false
    const numericCount = samples.filter(isNumericCellText).length
    return numericCount / samples.length >= 0.6
  })

  return { headers, rows, totalRowCount, numericCols }
}

export function extractSocialCardSource(
  container: HTMLElement | null,
  meta: {
    mode: 'chart' | 'pivot' | 'grid'
    datasetName: string
    sourceLabel?: string
    totalRows?: number
    chartTitle?: string
  },
): SocialCardSource {
  if (!container)
    throw new Error('Nothing visible to share right now.')

  const fallbackFooter = meta.sourceLabel
    ? `${meta.sourceLabel}${meta.totalRows ? ` · ${meta.totalRows.toLocaleString()} rows` : ''}`
    : meta.totalRows
      ? `${meta.datasetName} · ${meta.totalRows.toLocaleString()} rows`
      : meta.datasetName

  if (meta.mode === 'chart') {
    const exhibit = measureExhibit(container)
    return {
      kind: 'chart',
      exhibit,
      defaultTitle: exhibit.headlineText || meta.chartTitle || meta.datasetName,
      defaultSubtitle: exhibit.dekText || '',
      defaultKicker: exhibit.kickerText || '',
      defaultFooter: exhibit.footerLines[0] || fallbackFooter,
      windowLabel: `${meta.datasetName || 'tinypivot'} · chart`,
    }
  }

  const table = extractTableFromElement(container)
  if (!table)
    throw new Error('No table rows found to build a share card.')

  return {
    kind: 'table',
    table,
    defaultTitle: meta.datasetName || 'Data Summary',
    defaultSubtitle: meta.mode === 'pivot'
      ? `Interactive pivot · ${table.headers.length} columns`
      : `${(meta.totalRows ?? table.totalRowCount).toLocaleString()} rows`,
    defaultKicker: meta.mode === 'pivot' ? 'PIVOT TABLE' : 'DATA TABLE',
    defaultFooter: fallbackFooter,
    windowLabel: `${meta.datasetName || 'tinypivot'} · ${meta.mode}`,
  }
}

function drawBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number, backdrop: SocialBackdropPreset): void {
  const grad = ctx.createLinearGradient(0, 0, w, h)
  grad.addColorStop(0, backdrop.stops[0])
  grad.addColorStop(0.52, backdrop.stops[1])
  grad.addColorStop(1, backdrop.stops[2])
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, w, h)

  for (const glow of backdrop.glows) {
    const cx = w * glow.x
    const cy = h * glow.y
    const radius = Math.max(w, h) * glow.r
    const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius)
    rg.addColorStop(0, glow.color)
    rg.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = rg
    ctx.fillRect(0, 0, w, h)
  }
}

function drawGrainOverlay(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  if (typeof document === 'undefined')
    return
  const tile = document.createElement('canvas')
  tile.width = 64
  tile.height = 64
  const tctx = tile.getContext('2d')
  if (!tctx)
    return
  const imgData = tctx.createImageData(64, 64)
  let seed = 1337
  for (let i = 0; i < imgData.data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    const v = (seed >>> 24) & 0xFF
    imgData.data[i] = v
    imgData.data[i + 1] = v
    imgData.data[i + 2] = v
    imgData.data[i + 3] = 8
  }
  tctx.putImageData(imgData, 0, 0)
  const pattern = ctx.createPattern(tile, 'repeat')
  if (pattern) {
    ctx.fillStyle = pattern
    ctx.fillRect(0, 0, w, h)
  }
}

function drawWindowChrome(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  chromeH: number,
  windowLabel: string,
  palette: CardPalette,
): void {
  ctx.save()
  ctx.fillStyle = palette.chromeBg
  ctx.fillRect(x, y, w, chromeH)

  const dotY = y + chromeH / 2
  const dots = palette.isDark
    ? ['#ef4444', '#f59e0b', '#22c55e']
    : ['#f87171', '#fbbf24', '#34d399']
  for (let i = 0; i < dots.length; i++) {
    ctx.fillStyle = dots[i]
    ctx.globalAlpha = 0.85
    ctx.beginPath()
    ctx.arc(x + 20 + i * 16, dotY, 4.6, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1

  if (windowLabel) {
    ctx.font = `500 11px ${MONO_FONT}`
    ctx.fillStyle = palette.faintInk
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(windowLabel, x + w / 2, dotY + 0.5)
    ctx.textAlign = 'left'
  }

  ctx.strokeStyle = palette.border
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(x, y + chromeH - 0.5)
  ctx.lineTo(x + w, y + chromeH - 0.5)
  ctx.stroke()
  ctx.restore()
}

function drawAttributionBadge(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  cardBottomY: number,
  canvasH: number,
  cardRightX: number,
  backdrop: SocialBackdropPreset,
): void {
  const label = 'Made with TinyPivot'
  const domain = 'tiny-pivot.com'
  const y = Math.min(canvasH - 18, cardBottomY + Math.max(20, (canvasH - cardBottomY) / 2))

  ctx.save()
  ctx.textBaseline = 'middle'
  ctx.font = `600 11.5px ${SANS_FONT}`
  const labelW = ctx.measureText(label).width
  ctx.font = `500 11px ${MONO_FONT}`
  const domainW = ctx.measureText(` · ${domain}`).width
  const markSize = 11
  const totalW = markSize + 7 + labelW + domainW
  const startX = Math.min(canvasW - 24, cardRightX) - totalW

  // Vector 2x2 TinyPivot grid mark
  const gx = startX
  const gy = y - markSize / 2
  const cell = 4.6
  const gap = 1.8
  ctx.fillStyle = backdrop.badgeInk
  ctx.fillRect(gx, gy, cell, cell)
  ctx.fillRect(gx + cell + gap, gy, cell, cell)
  ctx.fillRect(gx, gy + cell + gap, cell, cell)
  ctx.globalAlpha = 0.45
  ctx.fillRect(gx + cell + gap, gy + cell + gap, cell, cell)
  ctx.globalAlpha = 1

  ctx.font = `600 11.5px ${SANS_FONT}`
  ctx.fillStyle = backdrop.badgeInk
  ctx.fillText(label, startX + markSize + 7, y + 0.5)

  ctx.font = `500 11px ${MONO_FONT}`
  ctx.fillStyle = backdrop.badgeSubInk
  ctx.fillText(` · ${domain}`, startX + markSize + 7 + labelW, y + 0.5)
  ctx.restore()
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW)
    return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxW)
      lo = mid
    else
      hi = mid - 1
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : '…'
}

function measureNaturalTableWidth(ctx: CanvasRenderingContext2D, table: SocialTableData): number {
  let total = 0
  for (let idx = 0; idx < table.headers.length; idx++) {
    ctx.font = `600 11px ${SANS_FONT}`
    let colW = ctx.measureText(table.headers[idx].toUpperCase()).width + 28
    ctx.font = table.numericCols[idx] ? `600 12.5px ${MONO_FONT}` : `500 12.5px ${SANS_FONT}`
    for (const row of table.rows)
      colW = Math.max(colW, ctx.measureText(row.cells[idx] ?? '').width + 28)
    total += Math.min(idx === 0 ? 300 : 240, Math.max(84, colW))
  }
  return Math.round(total)
}

function computeTableColWidths(
  ctx: CanvasRenderingContext2D,
  table: SocialTableData,
  innerW: number,
): number[] {
  const desired = table.headers.map((header, idx) => {
    ctx.font = `600 11px ${SANS_FONT}`
    let maxW = ctx.measureText(header.toUpperCase()).width + 28
    ctx.font = table.numericCols[idx] ? `600 12.5px ${MONO_FONT}` : `500 12.5px ${SANS_FONT}`
    for (const row of table.rows)
      maxW = Math.max(maxW, ctx.measureText(row.cells[idx] ?? '').width + 28)
    return Math.min(idx === 0 ? 300 : 240, Math.max(84, maxW))
  })
  const sum = desired.reduce((a, b) => a + b, 0)
  const scale = innerW / Math.max(1, sum)
  return desired.map(w => w * scale)
}

function drawTableContent(
  ctx: CanvasRenderingContext2D,
  table: SocialTableData,
  x: number,
  y: number,
  w: number,
  palette: CardPalette,
  highlightPeaks: boolean,
): number {
  const colWidths = computeTableColWidths(ctx, table, w)
  const headH = 34
  const rowH = 32

  // Compute max numeric value per column (excluding totals) for subtle peak pills.
  const colMax = table.headers.map((_, colIdx) => {
    if (!highlightPeaks || !table.numericCols[colIdx])
      return null
    let best: number | null = null
    for (const row of table.rows) {
      if (row.isTotal || row.isSubtotal)
        continue
      const val = parseNumericValue(row.cells[colIdx] ?? '')
      if (val !== null && val > 0 && (best === null || val > best))
        best = val
    }
    return best
  })

  // Rounded table frame
  const totalTableH = headH + table.rows.length * rowH
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(x, y, w, totalTableH, 8)
  ctx.clip()

  // Header band
  ctx.fillStyle = palette.headerBg
  ctx.fillRect(x, y, w, headH)
  ctx.font = `600 11px ${SANS_FONT}`
  ctx.fillStyle = palette.mutedInk
  ctx.textBaseline = 'middle'

  let cx = x
  for (let i = 0; i < table.headers.length; i++) {
    const cw = colWidths[i]
    const label = truncateText(ctx, table.headers[i].toUpperCase(), cw - 20)
    if (table.numericCols[i]) {
      ctx.textAlign = 'right'
      ctx.fillText(label, cx + cw - 12, y + headH / 2 + 0.5)
    }
    else {
      ctx.textAlign = 'left'
      ctx.fillText(label, cx + 12, y + headH / 2 + 0.5)
    }
    cx += cw
  }

  ctx.strokeStyle = palette.border
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(x, y + headH - 0.5)
  ctx.lineTo(x + w, y + headH - 0.5)
  ctx.stroke()

  // Body rows
  for (let r = 0; r < table.rows.length; r++) {
    const row = table.rows[r]
    const ry = y + headH + r * rowH
    if (row.isTotal) {
      ctx.fillStyle = palette.totalBg
      ctx.fillRect(x, ry, w, rowH)
    }
    else if (r % 2 === 1) {
      ctx.fillStyle = palette.rowStripe
      ctx.fillRect(x, ry, w, rowH)
    }

    if (r > 0) {
      ctx.strokeStyle = row.isTotal ? palette.accent : palette.border
      ctx.globalAlpha = row.isTotal ? 0.35 : 0.75
      ctx.beginPath()
      ctx.moveTo(x, ry + 0.5)
      ctx.lineTo(x + w, ry + 0.5)
      ctx.stroke()
      ctx.globalAlpha = 1
    }

    let rx = x
    for (let c = 0; c < table.headers.length; c++) {
      const cw = colWidths[c]
      const raw = row.cells[c] ?? ''
      const isNum = table.numericCols[c]
      const val = isNum ? parseNumericValue(raw) : null
      const isPeak = !row.isTotal && !row.isSubtotal && val !== null && colMax[c] !== null && val === colMax[c]

      ctx.font = isNum
        ? `${row.isTotal || isPeak ? 600 : 500} 12.5px ${MONO_FONT}`
        : `${row.isTotal || c === 0 ? 600 : 400} 12.5px ${SANS_FONT}`

      const text = truncateText(ctx, raw, cw - 22)
      const isPosDelta = isNum && /^\+\d/.test(raw.trim())
      const isNegDelta = isNum && /^-\d/.test(raw.trim())

      if (isPeak && text) {
        const pillW = Math.min(cw - 12, ctx.measureText(text).width + 14)
        ctx.fillStyle = palette.peakBg
        ctx.beginPath()
        ctx.roundRect(rx + cw - 7 - pillW, ry + 5, pillW, rowH - 10, 5)
        ctx.fill()
      }

      ctx.fillStyle = isPeak
        ? palette.peakInk
        : isPosDelta
          ? palette.posInk
          : isNegDelta
            ? palette.negInk
            : row.isTotal || c === 0
              ? palette.ink
              : palette.mutedInk

      if (isNum) {
        ctx.textAlign = 'right'
        ctx.fillText(text, rx + cw - 12, ry + rowH / 2 + 0.5)
      }
      else {
        ctx.textAlign = 'left'
        ctx.fillText(text, rx + 12, ry + rowH / 2 + 0.5)
      }
      rx += cw
    }
  }

  ctx.restore()

  // Crisp border around the table container
  ctx.strokeStyle = palette.border
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(x + 0.5, y + 0.5, w - 1, totalTableH - 1, 8)
  ctx.stroke()

  return totalTableH
}

function resolveCanvasDimensions(
  cardW: number,
  cardH: number,
  pad: { x: number, y: number },
  aspect: SocialAspectPreset,
  badgeSpace: number,
): { canvasW: number, canvasH: number, cardX: number, cardY: number } {
  const minW = cardW + pad.x * 2
  const minH = cardH + pad.y * 2 + badgeSpace

  if (aspect === 'wide') {
    const targetRatio = 16 / 9
    let canvasW = Math.max(minW, 1080)
    let canvasH = Math.round(canvasW / targetRatio)
    if (canvasH < minH) {
      canvasH = minH
      canvasW = Math.round(canvasH * targetRatio)
    }
    return {
      canvasW,
      canvasH,
      cardX: Math.round((canvasW - cardW) / 2),
      cardY: Math.round((canvasH - badgeSpace - cardH) / 2),
    }
  }

  if (aspect === 'portrait') {
    const targetRatio = 4 / 5
    let canvasW = Math.max(minW, 760)
    let canvasH = Math.round(canvasW / targetRatio)
    if (canvasH < minH) {
      canvasH = minH
      canvasW = Math.round(canvasH * targetRatio)
    }
    return {
      canvasW,
      canvasH,
      cardX: Math.round((canvasW - cardW) / 2),
      cardY: Math.round((canvasH - badgeSpace - cardH) / 2),
    }
  }

  if (aspect === 'square') {
    const side = Math.max(minW, minH, 920)
    return {
      canvasW: side,
      canvasH: side,
      cardX: Math.round((side - cardW) / 2),
      cardY: Math.round((side - badgeSpace - cardH) / 2),
    }
  }

  return {
    canvasW: minW,
    canvasH: minH,
    cardX: pad.x,
    cardY: pad.y,
  }
}

export async function renderSocialCardToCanvas(
  source: SocialCardSource,
  options: SocialCardOptions,
  scale = 2,
): Promise<HTMLCanvasElement> {
  const backdrop = getBackdropPreset(options.backdrop)
  const palette = resolveCardPalette(
    options.surface,
    backdrop,
    source.kind === 'chart' ? source.exhibit.bg : undefined,
  )
  const pad = PADDING_PX[options.padding]
  const cardPadX = 28
  const cardPadTop = 24
  const cardPadBottom = 22
  const chromeH = options.chrome === 'macos' ? 34 : 0

  const measureCanvas = document.createElement('canvas')
  const mctx = measureCanvas.getContext('2d')
  if (!mctx)
    throw new Error('Canvas 2D context is unavailable.')

  // Determine card width (charts follow SVG width; tables size cleanly to content)
  const baseContentW = source.kind === 'chart'
    ? Math.max(580, Math.min(860, source.exhibit.svgW))
    : Math.max(600, Math.min(900, measureNaturalTableWidth(mctx, source.table)))
  const cardW = baseContentW + cardPadX * 2
  const contentW = baseContentW

  const title = options.title.trim()
  const subtitle = options.subtitle.trim()
  const kicker = options.kicker.trim()
  const footer = options.footer.trim()

  const headlineFont = options.surface === 'paper' || options.backdrop === 'linen'
    ? `700 22px ${SERIF_FONT}`
    : `700 20px ${SANS_FONT}`

  let headerH = 0
  if (kicker)
    headerH += 26
  let titleLines: string[] = []
  if (title) {
    mctx.font = headlineFont
    titleLines = wrapText(mctx, title, contentW)
    headerH += titleLines.length * 28 + 4
  }
  let subLines: string[] = []
  if (subtitle) {
    mctx.font = `400 13.5px ${SANS_FONT}`
    subLines = wrapText(mctx, subtitle, contentW)
    headerH += subLines.length * 20 + 6
  }
  const legendItems = source.kind === 'chart' ? source.exhibit.keyMeta : []
  if (legendItems.length > 0)
    headerH += 24
  if (headerH > 0)
    headerH += 8

  // Body height (SVG scaled proportionally or rendered table)
  const bodyH = source.kind === 'chart'
    ? Math.round(source.exhibit.svgH * (contentW / source.exhibit.svgW))
    : 34 + source.table.rows.length * 32

  const hiddenRowCount = source.kind === 'table'
    ? Math.max(0, source.table.totalRowCount - source.table.rows.length)
    : 0
  const overflowNoteH = hiddenRowCount > 0 ? 24 : 0
  const footerH = footer ? 30 : 0

  const cardH = chromeH + cardPadTop + headerH + bodyH + overflowNoteH + footerH + cardPadBottom
  const badgeSpace = options.showBadge ? 28 : 0
  const { canvasW, canvasH, cardX, cardY } = resolveCanvasDimensions(cardW, cardH, pad, options.aspect, badgeSpace)

  const canvas = document.createElement('canvas')
  canvas.width = Math.round(canvasW * scale)
  canvas.height = Math.round(canvasH * scale)
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)

  // 1. Backdrop mesh + film grain
  drawBackdrop(ctx, canvasW, canvasH, backdrop)
  drawGrainOverlay(ctx, canvasW, canvasH)

  // 2. Layered studio drop shadows + card surface
  const radius = options.chrome === 'none' ? 10 : 16
  ctx.save()
  ctx.shadowColor = 'rgba(15, 23, 42, 0.28)'
  ctx.shadowBlur = 44
  ctx.shadowOffsetY = 20
  ctx.fillStyle = palette.bg
  ctx.beginPath()
  ctx.roundRect(cardX, cardY, cardW, cardH, radius)
  ctx.fill()
  ctx.restore()

  ctx.save()
  ctx.shadowColor = 'rgba(15, 23, 42, 0.14)'
  ctx.shadowBlur = 10
  ctx.shadowOffsetY = 4
  ctx.fillStyle = palette.bg
  ctx.beginPath()
  ctx.roundRect(cardX, cardY, cardW, cardH, radius)
  ctx.fill()
  ctx.restore()

  // Clip interior of card
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(cardX, cardY, cardW, cardH, radius)
  ctx.clip()

  ctx.fillStyle = palette.bg
  ctx.fillRect(cardX, cardY, cardW, cardH)

  if (options.chrome === 'macos')
    drawWindowChrome(ctx, cardX, cardY, cardW, chromeH, options.windowLabel, palette)

  // 3. Header block (kicker, title, subtitle)
  let y = cardY + chromeH + cardPadTop
  const ix = cardX + cardPadX

  if (kicker) {
    ctx.font = `700 10.5px ${MONO_FONT}`
    const pillW = ctx.measureText(kicker.toUpperCase()).width + 16
    ctx.save()
    ctx.globalAlpha = palette.isDark ? 0.18 : 0.11
    ctx.fillStyle = palette.accent
    ctx.beginPath()
    ctx.roundRect(ix, y, pillW, 20, 999)
    ctx.fill()
    ctx.restore()
    ctx.fillStyle = palette.accent
    ctx.textBaseline = 'middle'
    ctx.fillText(kicker.toUpperCase(), ix + 8, y + 10.5)
    y += 26
  }

  ctx.textBaseline = 'top'
  if (titleLines.length > 0) {
    ctx.font = headlineFont
    ctx.fillStyle = palette.ink
    for (const line of titleLines) {
      ctx.fillText(line, ix, y)
      y += 28
    }
    y += 4
  }

  if (subLines.length > 0) {
    ctx.font = `400 13.5px ${SANS_FONT}`
    ctx.fillStyle = palette.mutedInk
    for (const line of subLines) {
      ctx.fillText(line, ix, y)
      y += 20
    }
    y += 6
  }

  if (legendItems.length > 0) {
    let lx = ix
    ctx.font = `600 11.5px ${SANS_FONT}`
    ctx.textBaseline = 'middle'
    for (const item of legendItems) {
      const swatchW = legendSwatchWidth(item)
      const itemW = swatchW + 4 + ctx.measureText(item.label).width + 18
      if (lx + itemW > ix + contentW)
        break
      if (item.swatchImage) {
        ctx.drawImage(item.swatchImage, lx, y + 4, swatchW, 10)
      }
      else {
        ctx.fillStyle = item.swatchColor
        ctx.beginPath()
        ctx.roundRect(lx, y + 4, 10, 10, 3)
        ctx.fill()
      }
      ctx.fillStyle = palette.mutedInk
      ctx.fillText(item.label, lx + swatchW + 5, y + 9.5)
      lx += itemW
    }
    ctx.textBaseline = 'top'
    y += 24
  }

  if (headerH > 0)
    y += 8

  // 4. Visual body (Chart SVG or Canvas Table)
  if (source.kind === 'chart') {
    const img = await loadImage(
      prepareSvgDataUrl(source.exhibit.svg, source.exhibit.svgW, source.exhibit.svgH),
    )
    ctx.drawImage(img, ix, y, contentW, bodyH)
    y += bodyH
  }
  else {
    y += drawTableContent(ctx, source.table, ix, y, contentW, palette, options.highlightPeaks)
    if (hiddenRowCount > 0) {
      y += 8
      ctx.font = `500 11px ${MONO_FONT}`
      ctx.fillStyle = palette.faintInk
      ctx.textBaseline = 'top'
      ctx.fillText(`+ ${hiddenRowCount.toLocaleString()} more rows in TinyPivot Studio`, ix + 2, y)
      y += 16
    }
  }

  // 5. Card footer
  if (footer) {
    y += 12
    ctx.strokeStyle = palette.border
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(ix, y)
    ctx.lineTo(ix + contentW, y)
    ctx.stroke()
    y += 10
    ctx.font = `500 11px ${SANS_FONT}`
    ctx.fillStyle = palette.faintInk
    ctx.textBaseline = 'top'
    ctx.fillText(truncateText(ctx, footer, contentW), ix, y)
  }

  ctx.restore()

  // Crisp translucent outer card ring
  ctx.strokeStyle = palette.outerBorder
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.roundRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1, radius)
  ctx.stroke()

  // 6. Tasteful viral attribution in backdrop margin
  if (options.showBadge)
    drawAttributionBadge(ctx, canvasW, cardY + cardH, canvasH, cardX + cardW, backdrop)

  return canvas
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob)
        resolve(blob)
      else
        reject(new Error('Could not encode social card PNG.'))
    }, 'image/png')
  })
}

export async function copySocialCardToClipboard(canvas: HTMLCanvasElement): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write)
    throw new Error('Image clipboard copy is not supported in this browser; use Download PNG.')
  const blob = await canvasToPngBlob(canvas)
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}

export function canUseNativeFileShare(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof File === 'undefined')
    return false
  if (typeof navigator.canShare !== 'function')
    return false
  try {
    return navigator.canShare({ files: [new File([''], 'card.png', { type: 'image/png' })] })
  }
  catch {
    return false
  }
}

export async function shareSocialCardNative(
  canvas: HTMLCanvasElement,
  title: string,
  subtitle?: string,
): Promise<boolean> {
  if (!canUseNativeFileShare())
    return false
  const blob = await canvasToPngBlob(canvas)
  const filename = slugFilename(`${title || 'tinypivot'}-card`, 'png')
  const file = new File([blob], filename, { type: 'image/png' })
  await navigator.share({
    files: [file],
    title: title || 'TinyPivot',
    text: formatSocialPostText(title, subtitle),
  })
  return true
}

export function downloadSocialCardPng(canvas: HTMLCanvasElement, title: string): string {
  const filename = slugFilename(`${title || 'tinypivot'}-card`, 'png')
  triggerDownload(canvas.toDataURL('image/png'), filename)
  return filename
}

function formatSocialPostText(title: string, subtitle?: string): string {
  const headline = [title.trim(), subtitle?.trim()].filter(Boolean).join(' — ')
  return headline
    ? `${headline}\n\nBuilt locally with TinyPivot Studio → https://tiny-pivot.com`
    : `Built locally with TinyPivot Studio → https://tiny-pivot.com`
}

export function buildXShareUrl(title: string, subtitle?: string): string {
  return `https://x.com/intent/tweet?text=${encodeURIComponent(formatSocialPostText(title, subtitle))}`
}

export function buildThreadsShareUrl(title: string, subtitle?: string): string {
  return `https://www.threads.net/intent/post?text=${encodeURIComponent(formatSocialPostText(title, subtitle))}`
}

export function buildLinkedInShareUrl(title: string, subtitle?: string): string {
  return `https://www.linkedin.com/feed/?shareActive=true&text=${encodeURIComponent(formatSocialPostText(title, subtitle))}`
}
