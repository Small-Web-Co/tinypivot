import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Workbook as LiteWorkbook } from '../../packages/mcp/app/exceljs-stub'
import { sanitizeSvgCloneForExport, unfocusChart } from '../../packages/mcp/app/exportChartImage'
import {
  buildLinkedInShareUrl,
  buildThreadsShareUrl,
  buildXShareUrl,
  extractTableFromElement,
  getBackdropPreset,
  isNumericCellText,
  parseNumericValue,
  SOCIAL_BACKDROPS,
} from '../../packages/mcp/app/socialCard'

const coreRequire = createRequire(path.resolve(process.cwd(), 'packages/core/package.json'))
const ExcelJS = coreRequire('exceljs') as typeof import('exceljs')

describe('socialCard helpers', () => {
  it('detects and parses formatted numeric values including currency, percentages, deltas, and suffixes', () => {
    expect(isNumericCellText('$1,240,500')).toBe(true)
    expect(isNumericCellText('+22.2%')).toBe(true)
    expect(isNumericCellText('48.5k')).toBe(true)
    expect(isNumericCellText('—')).toBe(false)
    expect(isNumericCellText('North America')).toBe(false)

    expect(parseNumericValue('$1,250.50')).toBe(1250.5)
    expect(parseNumericValue('48.5k')).toBe(48500)
    expect(parseNumericValue('1.2M')).toBe(1200000)
    expect(parseNumericValue('+22.2%')).toBe(22.2)
    expect(parseNumericValue('North')).toBeNull()
  })

  it('extracts grouped pivot tables with rowspans, numeric columns, and pinned grand totals', () => {
    const host = document.createElement('div')
    host.innerHTML = `
      <table class="vpg-pivot-table">
        <thead>
          <tr><th>Region</th><th>Segment</th><th>Revenue</th><th>Margin</th></tr>
        </thead>
        <tbody>
          <tr><td rowspan="2">West ▾</td><td>Enterprise</td><td>$482,400</td><td>64.2%</td></tr>
          <tr><td>Growth</td><td>$215,900</td><td>58.1%</td></tr>
          <tr><td>East</td><td>Enterprise</td><td>$390,100</td><td>61.8%</td></tr>
          <tr class="vpg-total-row"><td>Grand Total</td><td></td><td>$1,088,400</td><td>62.1%</td></tr>
        </tbody>
      </table>
    `

    const table = extractTableFromElement(host)
    expect(table).not.toBeNull()
    expect(table!.headers).toEqual(['Region', 'Segment', 'Revenue', 'Margin'])
    expect(table!.rows).toHaveLength(4)
    expect(table!.rows[0].cells).toEqual(['West', 'Enterprise', '$482,400', '64.2%'])
    expect(table!.rows[1].cells).toEqual(['', 'Growth', '$215,900', '58.1%'])
    expect(table!.rows[3].isTotal).toBe(true)
    expect(table!.numericCols).toEqual([false, false, true, true])
  })

  it('provides curated backdrops and builds clean X, Threads, and LinkedIn share intent URLs', () => {
    expect(SOCIAL_BACKDROPS.length).toBeGreaterThanOrEqual(6)
    expect(getBackdropPreset('terracotta').label).toBe('Terracotta Dusk')
    expect(getBackdropPreset('nonexistent' as 'linen').id).toBe('linen')

    const xUrl = buildXShareUrl('Haiku + TinyPivot hits 100%', 'At 4% of Opus cost')
    expect(xUrl).toContain('https://x.com/intent/tweet?text=')
    expect(decodeURIComponent(xUrl)).toContain('Haiku + TinyPivot hits 100% — At 4% of Opus cost')
    expect(decodeURIComponent(xUrl)).toContain('https://tiny-pivot.com')

    const threadsUrl = buildThreadsShareUrl('Haiku + TinyPivot hits 100%')
    expect(threadsUrl).toContain('https://www.threads.net/intent/post?text=')

    const liUrl = buildLinkedInShareUrl('Haiku + TinyPivot hits 100%')
    expect(liUrl).toContain('https://www.linkedin.com/feed/?shareActive=true&text=')
  })

  it('keeps Official MCP Registry server.json description under the 100-char limit with warehouse keywords', () => {
    const manifestPath = path.resolve(process.cwd(), 'packages/mcp/server.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { description: string }
    expect(manifest.description.length).toBeLessThanOrEqual(100)
    expect(manifest.description).toMatch(/DuckDB/i)
    expect(manifest.description).toMatch(/BigQuery/i)
    expect(manifest.description).toMatch(/Snowflake/i)
    expect(manifest.description).toMatch(/Postgres/i)
  })

  it('unfocuses live chart hover/focus state and strips ApexCharts crosshairs & hover filters on export', () => {
    const host = document.createElement('div')
    host.innerHTML = `
      <div class="apexcharts-canvas apexcharts-tooltip-active">
        <svg class="apexcharts-svg" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <filter id="SvgjsFilter1002">
              <feColorMatrix type="matrix" values="2 0 0 0 0 0 2 0 0 0 0 0 2 0 0 0 0 0 1 0" in="SourceGraphic" result="brightness"/>
            </filter>
          </defs>
          <g class="apexcharts-inner">
            <rect class="apexcharts-xcrosshairs apexcharts-active" x="120" y="0" width="60" height="200" fill="#b1b9c4"/>
            <line class="apexcharts-ycrosshairs apexcharts-active" x1="0" y1="80" x2="400" y2="80"/>
            <path class="apexcharts-bar-area" selected="true" filter="url(#SvgjsFilter1002)" d="M10,10H40V200H10Z"/>
            <path class="apexcharts-marker" default-marker-size="0" d="M10,10A5,5 0 1,0 20,10Z"/>
            <path class="apexcharts-marker" default-marker-size="6" d="M50,50A6,6 0 1,0 62,50Z"/>
          </g>
        </svg>
        <div class="apexcharts-tooltip apexcharts-active">Tooltip</div>
      </div>
    `
    document.body.appendChild(host)
    let mouseLeaveFired = false
    host.querySelector('.apexcharts-bar-area')?.addEventListener('mouseleave', () => {
      mouseLeaveFired = true
    })

    unfocusChart(host)
    expect(mouseLeaveFired).toBe(true)
    expect(host.querySelector('.apexcharts-xcrosshairs')?.classList.contains('apexcharts-active')).toBe(false)
    expect(host.querySelector('.apexcharts-tooltip')?.classList.contains('apexcharts-active')).toBe(false)
    expect(host.querySelector('.apexcharts-canvas')?.classList.contains('apexcharts-tooltip-active')).toBe(false)

    const svg = host.querySelector('svg') as SVGSVGElement
    const clone = svg.cloneNode(true) as SVGSVGElement
    sanitizeSvgCloneForExport(clone)

    expect(clone.querySelector('.apexcharts-xcrosshairs')).toBeNull()
    expect(clone.querySelector('.apexcharts-ycrosshairs')).toBeNull()
    expect(clone.querySelector('.apexcharts-bar-area')?.getAttribute('selected')).toBeNull()
    expect(clone.querySelector('feColorMatrix[result="brightness"]')?.getAttribute('values')).toContain('1 0 0 0 0')
    // Hover-only marker (default-marker-size=0) removed; real scatter marker (size=6) kept.
    expect(clone.querySelectorAll('.apexcharts-marker')).toHaveLength(1)
    expect(clone.querySelector('.apexcharts-marker')?.getAttribute('default-marker-size')).toBe('6')

    host.remove()
  })

  it('strips D3 focus-dimming and hover crosshair state before export', () => {
    const host = document.createElement('div')
    host.innerHTML = `
      <div class="vpg-d3-host">
        <svg class="vpg-d3-focus" xmlns="http://www.w3.org/2000/svg">
          <rect class="vpg-d3-mark vpg-d3-on" x="0" y="0" width="20" height="40"/>
          <line class="vpg-d3-crosshair" x1="10" x2="10" y1="0" y2="100" opacity="0.7"/>
        </svg>
        <div class="vpg-d3-tooltip">Tooltip</div>
      </div>
    `
    unfocusChart(host)
    expect(host.querySelector('svg')?.classList.contains('vpg-d3-focus')).toBe(false)
    expect(host.querySelector('.vpg-d3-mark')?.classList.contains('vpg-d3-on')).toBe(false)
    expect(host.querySelector<HTMLElement>('.vpg-d3-tooltip')?.hidden).toBe(true)

    const clone = (host.querySelector('svg') as SVGSVGElement).cloneNode(true) as SVGSVGElement
    clone.classList.add('vpg-d3-focus')
    sanitizeSvgCloneForExport(clone)
    expect(clone.classList.contains('vpg-d3-focus')).toBe(false)
    expect(clone.querySelector('.vpg-d3-crosshair')).toBeNull()
  })

  it('generates valid multi-sheet styled .xlsx workbooks via the lightweight Studio exceljs implementation', async () => {
    const wb = new LiteWorkbook()
    const grid = wb.addWorksheet('Sales & Data')
    grid.columns = [
      { header: 'Region', key: 'Region', width: 14 },
      { header: 'Revenue', key: 'Revenue', width: 12 },
      { header: 'Active', key: 'Active', width: 10 },
    ]
    grid.getRow(1).eachCell((cell) => {
      cell.font = { bold: true }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEEEEE' } }
    })
    grid.views = [{ state: 'frozen', xSplit: 0, ySplit: 1 }]
    const r2 = grid.addRow(['North <East>', 42500.5, true])
    r2.eachCell((cell, colNumber) => {
      if (colNumber === 2)
        cell.numFmt = '$#,##0.00'
    })
    grid.addRow(['South', 18900, false])

    const source = wb.addWorksheet('Source Data')
    source.addTable({
      name: 'SourceData',
      ref: 'A1',
      headerRow: true,
      columns: [{ name: 'Region', filterButton: true }, { name: 'Revenue', filterButton: true }],
      rows: [['North <East>', 42500.5], ['South', 18900]],
    })
    source.mergeCells(1, 1, 1, 1)

    const buf = await wb.xlsx.writeBuffer()
    expect(buf.byteLength).toBeGreaterThan(500)

    // Round-trip parse with full ExcelJS to confirm OOXML & ZIP compliance.
    const parsed = new ExcelJS.Workbook()
    await parsed.xlsx.load(buf)
    expect(parsed.worksheets.map(s => s.name)).toEqual(['Sales & Data', 'Source Data'])

    const s1 = parsed.getWorksheet('Sales & Data')!
    expect(s1.rowCount).toBe(3)
    expect(s1.getRow(1).values).toEqual([undefined, 'Region', 'Revenue', 'Active'])
    expect(s1.getRow(1).getCell(1).font?.bold).toBe(true)
    expect(s1.getRow(2).values).toEqual([undefined, 'North <East>', 42500.5, true])
    expect(s1.getRow(2).getCell(2).numFmt).toBe('$#,##0.00')
    expect(s1.getRow(3).values).toEqual([undefined, 'South', 18900, false])
    expect(s1.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 })

    const s2 = parsed.getWorksheet('Source Data')!
    expect(s2.rowCount).toBe(3)
    expect(s2.getRow(1).values).toEqual([undefined, 'Region', 'Revenue'])
    expect(s2.getRow(2).values).toEqual([undefined, 'North <East>', 42500.5])
  })
})
