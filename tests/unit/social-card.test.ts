import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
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
})
