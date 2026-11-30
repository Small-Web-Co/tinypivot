/**
 * Mounts every D3 chart type into a DOM and checks it draws with the active
 * theme: palette fills, 1-bit patterns, CRT glow, and reduced motion.
 */
import type { ChartConfig, ChartThemePreset } from '../../packages/core/src'
import type { D3ChartSpec } from '../../packages/core/src/d3'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getChartLook, getD3ChartTheme, UNIFIED_THEME_IDS } from '../../packages/core/src'
import { loadMapShapes, mountD3Chart } from '../../packages/core/src/d3'
import { seriesLabelSpoke, wrapLabel } from '../../packages/core/src/d3/radial'
import { placeLabels } from '../../packages/core/src/d3/slope'

const dim = (field: string) => ({ field, role: 'dimension' as const })
const sum = (field: string) => ({ field, role: 'measure' as const, aggregation: 'sum' as const })

const ROWS = ['France', 'Germany', 'Brazil', 'Japan'].flatMap((country, i) =>
  ['Jan', 'Feb', 'Mar', 'Apr'].flatMap(month => [2025, 2026].map(year => ({
    country,
    rep: `Rep ${i}`,
    product: `Acme Plan ${i}`,
    category: i % 2 ? 'Hardware' : 'Software',
    month,
    year,
    bookings: 100 + i * 40 + (year === 2026 ? i * 10 : 0),
    quota: 150,
  }))))

const CONFIGS: ChartConfig[] = [
  { type: 'choropleth', xAxis: dim('country'), yAxis: sum('bookings') },
  { type: 'bullet', xAxis: dim('rep'), yAxis: sum('bookings'), targetField: sum('quota') },
  { type: 'radialBar', xAxis: dim('product'), yAxis: sum('bookings'), seriesField: dim('year') },
  { type: 'radialArea', xAxis: dim('month'), yAxis: sum('bookings'), seriesField: dim('year') },
  { type: 'slope', xAxis: dim('product'), yAxis: sum('bookings'), seriesField: dim('year') },
  { type: 'treemap', xAxis: dim('product'), yAxis: sum('bookings'), seriesField: dim('category') },
  { type: 'sunburst', xAxis: dim('product'), yAxis: sum('bookings'), seriesField: dim('category') },
]

function specFor(config: ChartConfig, preset: ChartThemePreset): D3ChartSpec {
  return { config, data: ROWS, theme: getD3ChartTheme(getChartLook(preset as never, preset), preset), animate: false }
}

async function mount(spec: D3ChartSpec) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const statuses: string[][] = []
  let done!: () => void
  const settled = new Promise<void>((resolve) => {
    done = resolve
  })
  const handle = mountD3Chart(host, spec, (s) => {
    statuses.push(s.notes)
    done()
  })
  if (spec.config.type === 'choropleth')
    await loadMapShapes('world')
  if (spec.config.type === 'geoSpike' || spec.config.type === 'geoBubble')
    await loadMapShapes('us-states')
  await Promise.race([settled, new Promise(resolve => setTimeout(resolve, 1000))])
  await new Promise(resolve => setTimeout(resolve, 0))
  return { host, handle, statuses }
}

describe('d3 renderer', () => {
  beforeAll(() => {
    // happy-dom has no layout; give every element a size so charts draw.
    Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get: () => 640 })
    Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 420 })
  })
  afterAll(() => {
    delete (Element.prototype as { clientWidth?: number }).clientWidth
    delete (Element.prototype as { clientHeight?: number }).clientHeight
  })

  for (const preset of UNIFIED_THEME_IDS) {
    describe(`${preset} theme`, () => {
      for (const config of CONFIGS) {
        it(`draws ${config.type} with the theme's fills`, async () => {
          const spec = specFor(config, preset)
          const { host, handle } = await mount(spec)
          const marks = host.querySelectorAll('.vpg-d3-mark')
          expect(marks.length).toBeGreaterThan(0)
          const fills = Array.from(marks, m => m.getAttribute('fill') ?? m.getAttribute('stroke') ?? '')
          if (spec.theme.fillMode === 'pattern')
            expect(fills.some(f => f.startsWith('url(#') || f === spec.theme.ink)).toBe(true)
          else
            expect(fills.some(f => spec.theme.palette.includes(f) || spec.theme.sequential.includes(f) || f.startsWith('#'))).toBe(true)
          if (spec.theme.glow)
            expect(host.querySelector('[filter^="url(#"]')).not.toBeNull()
          expect(host.querySelector('.vpg-d3-headline')?.textContent).toBeTruthy()
          handle.destroy()
          expect(host.querySelector('svg')).toBeNull()
        })
      }
    })
  }

  it('writes 1-bit patterns into the SVG defs', async () => {
    const { host, handle } = await mount(specFor(CONFIGS[5], 'onebit'))
    expect(host.querySelectorAll('defs pattern').length).toBeGreaterThan(5)
    handle.destroy()
  })

  it('reports unmatched map labels as a note', async () => {
    const { host, statuses, handle } = await mount({ ...specFor(CONFIGS[0], 'paper'), data: [...ROWS, { country: 'Atlantis', bookings: 5 }] })
    expect(statuses.at(-1)?.join(' ')).toContain('"Atlantis"')
    expect(host.querySelector('.vpg-d3-footer')?.textContent).toContain('not found on the world map')
    handle.destroy()
  })

  it('hides the headline when annotations are off', async () => {
    const config = { ...CONFIGS[1], options: { annotations: false } }
    const { host, handle } = await mount(specFor(config, 'paper'))
    expect((host.querySelector('.vpg-d3-header') as HTMLElement).hidden).toBe(true)
    handle.destroy()
  })

  it('draws final positions at once when the user prefers reduced motion', async () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: true })
    vi.stubGlobal('matchMedia', matchMedia)
    const { host, handle } = await mount({ ...specFor(CONFIGS[1], 'paper'), animate: true })
    const bars = Array.from(host.querySelectorAll('rect.vpg-d3-mark'), r => Number(r.getAttribute('width')))
    expect(bars.every(w => w > 0)).toBe(true)
    expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)')
    handle.destroy()
    vi.unstubAllGlobals()
  })

  it('lights the story marks in the accent and mutes the rest (house style)', async () => {
    const spec = specFor(CONFIGS[2], 'paper')
    const { host, handle } = await mount(spec)
    const fills = new Set(Array.from(host.querySelectorAll('path.vpg-d3-mark'), m => m.getAttribute('fill')))
    expect(fills.has(spec.theme.accent)).toBe(true)
    expect(fills.has(spec.theme.quiet[0])).toBe(true)
    expect(host.querySelector('.vpg-d3-kicker')?.textContent).toBe('Bookings by product')
    expect(host.querySelectorAll('.vpg-d3-key-item').length).toBe(2)
    handle.destroy()
  })

  it('gives each series its palette colour with emphasis: palette', async () => {
    const spec = specFor({ ...CONFIGS[2], options: { emphasis: 'palette' } }, 'paper')
    const { host, handle } = await mount(spec)
    const fills = new Set(Array.from(host.querySelectorAll('path.vpg-d3-mark'), m => m.getAttribute('fill')))
    expect(fills.has(spec.theme.palette[1])).toBe(true)
    expect(fills.has(spec.theme.quiet[0])).toBe(false)
    handle.destroy()
  })

  it('writes the source and footnote under the chart', async () => {
    const { host, handle } = await mount(specFor({ ...CONFIGS[1], options: { source: 'acme-bookings.csv' } }, 'paper'))
    expect(host.querySelector('.vpg-d3-footer')?.textContent).toContain('Source: acme-bookings.csv · Bookings: sum of bookings')
    handle.destroy()
  })

  it('redraws when the spec changes', async () => {
    const { host, handle } = await mount(specFor(CONFIGS[1], 'paper'))
    handle.update(specFor(CONFIGS[5], 'crt-green'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(host.querySelector('.vpg-d3-headline')?.textContent).toContain('of bookings')
    handle.destroy()
  })
})

describe('slope label placement', () => {
  it('places important labels first and drops the rest when crowded', () => {
    const ys = placeLabels([
      { y: 100, priority: 1, reach: 5 },
      { y: 102, priority: 9, reach: 5 },
      { y: 104, priority: 5, reach: 40 },
      { y: 300, priority: 0, reach: 5 },
    ], 12, 0, 400)
    expect(ys[1]).toBe(102)
    expect(ys[0]).toBeNull()
    expect(Math.abs(ys[2]! - 102)).toBeGreaterThanOrEqual(12)
    expect(ys[3]).toBe(300)
  })

  it('keeps labels inside the plot', () => {
    const ys = placeLabels([{ y: 398, priority: 1, reach: 20 }, { y: 399, priority: 0, reach: 20 }], 12, 0, 400)
    expect(ys.every(y => y === null || y <= 400)).toBe(true)
  })
})

describe('radial series names', () => {
  it('names series where the lines sit furthest apart, away from the peak', () => {
    const series = [{ data: [10, 50, 30, 90, 20, 10] }, { data: [12, 20, 28, 40, 22, 11] }]
    expect(seriesLabelSpoke(series, 0)).toBe(3)
    expect(seriesLabelSpoke(series, 3)).toBe(1)
  })
})

describe('radial label wrapping', () => {
  it('wraps long names onto two lines at a space', () => {
    expect(wrapLabel('Analytics Pro')).toEqual(['Analytics', 'Pro'])
    expect(wrapLabel('Vault')).toEqual(['Vault'])
    expect(wrapLabel('Supercalifragilistic')[0].endsWith('…')).toBe(true)
  })
})

describe('expressive D3 charts & custom layered specs', () => {
  beforeAll(() => {
    Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get: () => 640 })
    Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => 420 })
  })
  afterAll(() => {
    delete (Element.prototype as { clientWidth?: number }).clientWidth
    delete (Element.prototype as { clientHeight?: number }).clientHeight
  })

  it('renders geoSpike, geoBubble, waterfall, lollipop, marimekko, and custom multi-layer D3 charts cleanly', async () => {
    const { canDrawWithD3, registerD3Chart } = await import('../../packages/core/src/d3')
    for (const t of ['geoSpike', 'geoBubble', 'waterfall', 'lollipop', 'marimekko', 'custom'] as const)
      expect(canDrawWithD3(t)).toBe(true)

    const cases: Array<{ config: ChartConfig, rows: Record<string, unknown>[], expectSelector: string }> = [
      {
        config: { type: 'geoSpike', xAxis: { field: 'state', role: 'dimension' }, yAxis: { field: 'trx', role: 'measure', aggregation: 'sum' }, options: { geography: 'us-states' } },
        rows: [{ state: 'California', trx: 420 }, { state: 'Texas', trx: 310 }, { state: 'New York', trx: 280 }],
        expectSelector: '.vpg-d3-spikes .vpg-d3-mark',
      },
      {
        config: { type: 'geoBubble', xAxis: { field: 'state', role: 'dimension' }, yAxis: { field: 'trx', role: 'measure', aggregation: 'sum' }, options: { geography: 'us-states' } },
        rows: [{ state: 'California', trx: 420 }, { state: 'Texas', trx: 310 }, { state: 'New York', trx: 280 }],
        expectSelector: '.vpg-d3-bubbles .vpg-d3-mark',
      },
      {
        config: { type: 'waterfall', xAxis: { field: 'step', role: 'dimension' }, yAxis: { field: 'val', role: 'measure', aggregation: 'sum' }, options: { sortOrder: 'data' } },
        rows: [{ step: 'Gross', val: 500 }, { step: 'Rebates', val: -140 }, { step: 'Fees', val: -40 }],
        expectSelector: 'rect.vpg-d3-mark',
      },
      {
        config: { type: 'lollipop', xAxis: { field: 'brand', role: 'dimension' }, yAxis: { field: 'val', role: 'measure', aggregation: 'sum' }, targetField: { field: 'target', role: 'measure', aggregation: 'sum' } },
        rows: [{ brand: 'Lantus', val: 48, target: 55 }, { brand: 'Semglee', val: 32, target: 25 }],
        expectSelector: 'circle.vpg-d3-mark',
      },
      {
        config: { type: 'marimekko', xAxis: { field: 'market', role: 'dimension' }, yAxis: { field: 'val', role: 'measure', aggregation: 'sum' }, seriesField: { field: 'seg', role: 'dimension' } },
        rows: [{ market: 'US', seg: 'Orig', val: 60 }, { market: 'US', seg: 'Bio', val: 40 }, { market: 'EU', seg: 'Bio', val: 80 }],
        expectSelector: 'rect.vpg-d3-mark',
      },
      {
        config: {
          type: 'custom',
          xAxis: { field: 'm', role: 'dimension' },
          yAxis: { field: 'rev', role: 'measure', aggregation: 'sum' },
          options: {
            customSpec: {
              layers: [
                { mark: 'bar', x: 'm', y: 'rev' },
                { mark: 'line', x: 'm', y: 'target' },
                { mark: 'rule', yValue: 150, label: 'Goal' },
              ],
            },
          },
        },
        rows: [{ m: 'Jan', rev: 120, target: 110 }, { m: 'Feb', rev: 160, target: 145 }],
        expectSelector: 'rect.vpg-d3-mark',
      },
    ]

    for (const c of cases) {
      const { host, handle, statuses } = await mount({
        config: c.config,
        data: c.rows,
        theme: getD3ChartTheme(getChartLook('dark', 'graphite'), 'graphite'),
        animate: false,
      })
      expect(host.querySelectorAll(c.expectSelector).length, `${c.config.type} (notes: ${JSON.stringify(statuses)})`).toBeGreaterThan(0)
      handle.destroy()
    }

    // Programmatic extensibility via registerD3Chart
    let called = false
    registerD3Chart('sparkCustom', () => { called = true })
    expect(canDrawWithD3('sparkCustom' as ChartConfig['type'])).toBe(true)
    const { handle } = await mount({
      config: { type: 'sparkCustom' as ChartConfig['type'] },
      data: [{ a: 1 }],
      theme: getD3ChartTheme(getChartLook('dark', 'graphite'), 'graphite'),
      animate: false,
    })
    expect(called).toBe(true)
    handle.destroy()
  })

  it('renders sankey, streamgraph, boxplot, bump, calendar, network, small multiples, dual-axis + transforms, and sandboxed custom code', async () => {
    const theme = getD3ChartTheme(getChartLook('light', 'paper'), 'paper')
    const cases: Array<{ name: string, config: ChartConfig, rows: Record<string, unknown>[], expectSelector: string }> = [
      {
        name: 'sankey',
        config: { type: 'sankey', xAxis: { field: 'src', role: 'dimension' }, seriesField: { field: 'dst', role: 'dimension' }, yAxis: { field: 'v', role: 'measure', aggregation: 'sum' } },
        rows: [
          { src: 'Lantus', dst: 'Semglee', v: 420 },
          { src: 'Lantus', dst: 'Basaglar', v: 310 },
          { src: 'Semglee', dst: 'Retained', v: 360 },
        ],
        expectSelector: '.vpg-d3-sankey-links path.vpg-d3-mark',
      },
      {
        name: 'streamgraph',
        config: { type: 'streamgraph', xAxis: { field: 'm', role: 'dimension' }, yAxis: { field: 'v', role: 'measure', aggregation: 'sum' }, seriesField: { field: 'seg', role: 'dimension' } },
        rows: [
          { m: '2026-01', seg: 'Orig', v: 70 },
          { m: '2026-01', seg: 'Bio', v: 30 },
          { m: '2026-02', seg: 'Orig', v: 60 },
          { m: '2026-02', seg: 'Bio', v: 40 },
        ],
        expectSelector: '.vpg-d3-stream path.vpg-d3-mark',
      },
      {
        name: 'boxplot',
        config: { type: 'boxplot', xAxis: { field: 'payer', role: 'dimension' }, yAxis: { field: 'days', role: 'measure', aggregation: 'avg' } },
        rows: [
          { payer: 'CVS', days: 11 },
          { payer: 'CVS', days: 14 },
          { payer: 'CVS', days: 18 },
          { payer: 'CVS', days: 42 },
          { payer: 'Optum', days: 8 },
          { payer: 'Optum', days: 12 },
          { payer: 'Optum', days: 16 },
        ],
        expectSelector: '.vpg-d3-boxplot rect.vpg-d3-mark',
      },
      {
        name: 'bump',
        config: { type: 'bump', xAxis: { field: 'q', role: 'dimension' }, yAxis: { field: 'v', role: 'measure', aggregation: 'sum' }, seriesField: { field: 'b', role: 'dimension' } },
        rows: [
          { q: 'Q1', b: 'CVS', v: 50 },
          { q: 'Q1', b: 'Optum', v: 40 },
          { q: 'Q2', b: 'CVS', v: 42 },
          { q: 'Q2', b: 'Optum', v: 55 },
        ],
        expectSelector: '.vpg-d3-bump path.vpg-d3-mark',
      },
      {
        name: 'calendar',
        config: { type: 'calendar', xAxis: { field: 'dt', role: 'temporal' }, yAxis: { field: 'v', role: 'measure', aggregation: 'sum' } },
        rows: [
          { dt: '2026-01-05', v: 12 },
          { dt: '2026-01-06', v: 24 },
          { dt: '2026-01-09', v: 48 },
        ],
        expectSelector: '.vpg-d3-calendar rect.vpg-d3-mark',
      },
      {
        name: 'network',
        config: { type: 'network', xAxis: { field: 'a', role: 'dimension' }, seriesField: { field: 'b', role: 'dimension' }, yAxis: { field: 'w', role: 'measure', aggregation: 'sum' } },
        rows: [
          { a: 'CVS', b: 'Dupixent', w: 50 },
          { a: 'CVS', b: 'Nemluvio', w: 30 },
          { a: 'Optum', b: 'Nemluvio', w: 25 },
        ],
        expectSelector: '.vpg-d3-net-nodes circle.vpg-d3-mark',
      },
      {
        name: 'smallMultiples',
        config: {
          type: 'line',
          xAxis: { field: 'm', role: 'dimension' },
          yAxis: { field: 'v', role: 'measure', aggregation: 'sum' },
          facetField: { field: 'indication', role: 'dimension' },
        },
        rows: [
          { m: 'Jan', indication: 'AD', v: 64 },
          { m: 'Feb', indication: 'AD', v: 66 },
          { m: 'Jan', indication: 'COPD', v: 48 },
          { m: 'Feb', indication: 'COPD', v: 52 },
        ],
        expectSelector: '.vpg-d3-small-multiples path.vpg-d3-mark',
      },
      {
        name: 'customDualAxisAndTransforms',
        config: {
          type: 'custom',
          xAxis: { field: 'm', role: 'dimension' },
          yAxis: { field: 'trx', role: 'measure', aggregation: 'sum' },
          options: {
            customSpec: {
              rightYTitle: 'Share %',
              layers: [
                { mark: 'bar', x: 'm', y: 'trx', yAxis: 'left', label: 'TRx' },
                { mark: 'line', x: 'm', y: 'share', yAxis: 'right', label: 'Share %' },
                { mark: 'line', x: 'm', y: 'trx', transform: 'movingAvg', window: 2, dashed: true },
              ],
            },
          },
        },
        rows: [
          { m: 'Jan', trx: 520, share: 21.4 },
          { m: 'Feb', trx: 560, share: 23.2 },
          { m: 'Mar', trx: 610, share: 25.1 },
        ],
        expectSelector: 'rect.vpg-d3-mark',
      },
      {
        name: 'customHistogramAndDensity',
        config: {
          type: 'custom',
          options: {
            customSpec: {
              layers: [
                { mark: 'bar', x: 'val', transform: 'bin', bins: 5, label: 'Count' },
              ],
            },
          },
        },
        rows: [10, 12, 14, 15, 19, 22, 24, 25, 31, 35].map(val => ({ val })),
        expectSelector: 'rect.vpg-d3-mark',
      },
    ]

    for (const c of cases) {
      const { host, handle, statuses } = await mount({ config: c.config, data: c.rows, theme, animate: false })
      expect(host.querySelectorAll(c.expectSelector).length, `${c.name} (notes: ${JSON.stringify(statuses)})`).toBeGreaterThan(0)
      handle.destroy()
    }

    // Sandboxed custom D3 code escape hatch mounts CSP-isolated iframe
    const { host, handle } = await mount({
      config: {
        type: 'custom',
        options: {
          customSpec: {
            code: 'svg.append("circle").attr("cx", width / 2).attr("cy", height / 2).attr("r", 40).attr("fill", theme.accent);',
          },
        },
      },
      data: [{ a: 1 }],
      theme,
      animate: false,
    })
    const iframe = host.querySelector('iframe.vpg-d3-sandbox-frame')
    expect(iframe).not.toBeNull()
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframe?.getAttribute('srcdoc')).toContain('default-src \'none\'')
    handle.destroy()
  })

  it('shows legends by default on D3 charts and hides them cleanly when showLegend is false', async () => {
    const theme = getD3ChartTheme(getChartLook('paper', 'paper'), 'paper')
    const rows = [
      { region: 'North', category: 'Pro', revenue: 420 },
      { region: 'South', category: 'Pro', revenue: 310 },
      { region: 'North', category: 'Team', revenue: 280 },
      { region: 'South', category: 'Team', revenue: 190 },
    ]
    const baseConfig: ChartConfig = {
      type: 'treemap',
      xAxis: { field: 'region', label: 'Region', role: 'dimension' },
      yAxis: { field: 'revenue', label: 'Revenue', role: 'measure', aggregation: 'sum' },
      seriesField: { field: 'category', label: 'Category', role: 'dimension' },
    }
    const { host, handle } = await mount({ config: baseConfig, data: rows, theme, animate: false })
    const keyEl = host.querySelector('.vpg-d3-key') as HTMLElement | null
    expect(keyEl).not.toBeNull()
    expect(keyEl?.hidden).toBe(false)
    expect(host.querySelectorAll('.vpg-d3-key-item').length).toBeGreaterThanOrEqual(2)

    handle.update({
      config: { ...baseConfig, options: { showLegend: false } },
      data: rows,
      theme,
      animate: false,
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(keyEl?.hidden).toBe(true)
    expect(host.querySelectorAll('.vpg-d3-key-item').length).toBe(0)
    handle.destroy()
  })
})
