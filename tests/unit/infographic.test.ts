/**
 * Infographics: facts computed from the rows, ready-made stories, checks that stop a wrong page
 * before anyone sees it, drawing with the sandbox, and the MCP side that keeps them cheap.
 */
import type { ChartConfig, CustomD3Spec } from '../../packages/core/src'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chartEngine, checkInfographic, getChartLook, getD3ChartTheme, patchBlocks, resolveFacts, withoutFacts } from '../../packages/core/src'
import { mountInfographic } from '../../packages/core/src/infographic'
import { biggestLeak, expandInfographic, leakSteps } from '../../packages/core/src/infographic/spec'
import { dotShares } from '../../packages/core/src/infographic/visuals'
import { createTinyPivotMcpServer } from '../../packages/mcp/src/index'

const SALES = [
  { month: '2026-01', region: 'North', revenue: 1000 },
  { month: '2026-01', region: 'South', revenue: 3000 },
  { month: '2026-01', region: 'New York', revenue: 1000 },
  { month: '2026-02', region: 'North', revenue: 1500 },
  { month: '2026-02', region: 'South', revenue: 1000 },
  { month: '2026-02', region: 'New York', revenue: 1000 },
]
const FUNNEL = [{ step: 'Visit', people: 1000 }, { step: 'Sign up', people: 400 }, { step: 'Pay', people: 300 }]

function config(customSpec: CustomD3Spec, fields: { x?: string, y?: string, series?: string } = {}, title?: string): ChartConfig {
  return {
    type: 'custom',
    xAxis: fields.x ? { field: fields.x, role: 'dimension' } : undefined,
    yAxis: fields.y ? { field: fields.y, role: 'measure', aggregation: 'sum' } : undefined,
    seriesField: fields.series ? { field: fields.series, role: 'dimension' } : undefined,
    options: { title, customSpec },
  }
}

describe('facts', () => {
  const say = (text: string) => resolveFacts(text, SALES).text

  it.each([
    ['{sum revenue}', '$8.5K'],
    ['{count}', '6'],
    ['{distinct region}', '3'],
    ['{max revenue by region}', '$4K'],
    ['{first revenue over month}', '$5K'],
    ['{last revenue over month}', '$3.5K'],
    ['{change revenue over month}', '−30%'],
    ['{change revenue over month as abs}', '30%'],
    ['{diff revenue over month where region=South}', '−$2K'],
    ['{share revenue where region="New York"}', '24%'],
    ['{share Revenue where REGION=new york}', '24%'],
    ['{top region by revenue}', 'South'],
    ['{top month by revenue}', 'Jan 2026'],
    ['{fall region by revenue over month}', 'South'],
    ['{rise region by revenue over month}', 'North'],
    ['{diff revenue over month where region={fall region by revenue over month}}', '−$2K'],
  ])('%s is %s', (fact, value) => {
    expect(say(fact)).toBe(value)
  })

  it('leaves other braces alone and escapes values that enter markup', () => {
    expect(say('a { color: red } {maximum} {}')).toBe('a { color: red } {maximum} {}')
    const rows = [{ name: '<img onerror=x>', v: 1 }]
    expect(resolveFacts('<b>{top name by v}</b>', rows, value => value.replace(/</g, '&lt;')).text).toBe('<b>&lt;img onerror=x></b>')
  })

  it('explains what is wrong instead of guessing', () => {
    expect(resolveFacts('{sum profit}', SALES)).toEqual({ text: '?', errors: ['{sum profit}: no column "profit" (columns: month, region, revenue)'] })
    expect(resolveFacts('{sum revenue where region=East}', SALES).errors[0]).toContain('no rows where region=East')
    expect(resolveFacts('{diff revenue over month from 2025-01}', SALES).errors[0]).toContain('"2025-01" is not a value of month')
    expect(resolveFacts('{sum revenue}', []).errors).toHaveLength(1)
  })

  it('finds the words an agent typed itself', () => {
    expect(withoutFacts('Up {change revenue over month where region={top region by revenue}} to 99K').replace(/\s+/g, ' ')).toBe('Up to 99K')
  })
})

describe('stories', () => {
  it('why: names the biggest mover and what happened without it', () => {
    const page = expandInfographic(config({ story: 'why' }, { x: 'month', y: 'revenue', series: 'region' }), SALES)
    expect(page.headline).toBe('Revenue fell 30%, led by South')
    const text = page.blocks.map(block => block.text).filter(Boolean).join(' ')
    expect(text).toContain('**South** fell by $2K, more than any other region.')
    expect(text).toContain('Without it, the total would have risen by $500.')
    expect(text).toContain('North went the other way.')
    expect(page.footnote).toContain('not what caused it')
  })

  it('leak: finds the step that loses the most people', () => {
    const steps = leakSteps(FUNNEL, 'step', 'people')
    expect(biggestLeak(steps)).toBe(1)
    expect(steps[1]).toMatchObject({ lost: 600, lostShare: 0.6 })
    const page = expandInfographic(config({ story: 'leak' }, { x: 'step', y: 'people' }), FUNNEL)
    expect(page.headline).toBe('The biggest leak is between “Visit” and “Sign up”')
    expect(page.dek).toContain('60%')
    // One in ten of the 600 stays, and three in four of those go on to pay.
    expect(page.blocks[1].stats?.[2]).toContain('45 |')
  })

  it('keeps the caller\'s own title and adds their blocks after the story', () => {
    const page = expandInfographic(config({ story: 'leak', blocks: [{ text: 'More' }] }, { x: 'step', y: 'people' }, 'Our title'), FUNNEL)
    expect(page.headline).toBe('Our title')
    expect(page.blocks.at(-1)).toEqual({ text: 'More' })
  })

  it('splits 100 dots so they always add up', () => {
    const shares = dotShares(new Map([['a', 1], ['b', 1], ['c', 1]]))
    expect(shares.map(share => share.dots)).toEqual([34, 33, 33])
  })
})

describe('checking a page', () => {
  it('lists every problem at once', () => {
    const { errors } = checkInfographic(config({ blocks: [
      { text: '{sum profit}' },
      { chart: { type: 'bar', x: 'region', y: 'profit' } },
      { why: { by: 'region', y: 'revenue', over: 'month', from: '2020-01' } },
      { title: 'Nothing here' },
    ] }), SALES)
    expect(errors.join('\n')).toContain('blocks[1]: no column "profit"')
    expect(errors.join('\n')).toContain('blocks[2]: "2020-01" is not a value of month')
    expect(errors.join('\n')).toContain('blocks[3] has none of: text')
    expect(checkInfographic(config({ blocks: [{ text: '{sum profit}' }] }), SALES).errors).toHaveLength(1)
    expect(checkInfographic(config({ story: 'why' }, { x: 'month', y: 'revenue' }), SALES).errors[0]).toContain('needs x (period)')
  })

  it('changes one block and leaves the rest', () => {
    const blocks = [{ text: 'a' }, { text: 'b' }, { text: 'c' }]
    expect(patchBlocks(blocks, { 1: { text: 'B' }, 2: null })).toEqual([{ text: 'a' }, { text: 'B' }])
    expect(patchBlocks(blocks, { 3: { text: 'd' } })).toHaveLength(4)
    expect(() => patchBlocks(blocks, { 9: { text: 'x' } })).toThrow('there is no block 9')
  })
})

describe('drawing', () => {
  const theme = getD3ChartTheme(getChartLook('light', 'code'), 'code')

  function mount(chart: ChartConfig, data: Record<string, unknown>[]) {
    const host = document.createElement('div')
    Object.defineProperty(host, 'clientWidth', { value: 800 })
    document.body.append(host)
    return { host, handle: mountInfographic(host, { config: chart, data, theme, animate: false }) }
  }

  it('is picked by the content of a custom chart', () => {
    expect(chartEngine(config({ story: 'why' }))).toBe('infographic')
    expect(chartEngine(config({ code: 'svg.append("g")' }))).toBe('infographic')
    expect(chartEngine(config({ layers: [{ mark: 'bar' }] }))).toBe('d3')
  })

  it('draws words, numbers and visuals, and cleans up', () => {
    const { host, handle } = mount(config({ blocks: [
      { text: '**South** made {sum revenue where region=South} <b>x</b>' },
      { stats: ['{sum revenue} | Total | both months'] },
      { why: { by: 'region', y: 'revenue', over: 'month' }, title: 'Who moved' },
      { dots: { by: 'region', y: 'revenue', highlight: ['South'] } },
      { swarm: { label: 'region', y: 'revenue' } },
    ] }, {}, 'Title with {count} rows'), SALES)
    expect(host.querySelector('.vpg-ig-headline')?.textContent).toBe('Title with 6 rows')
    expect(host.querySelector('.vpg-ig-text')?.textContent).toBe('South made $4K <b>x</b>')
    expect(host.querySelector('.vpg-ig-text .vpg-ig-lit')?.textContent).toBe('South')
    expect(host.querySelector('.vpg-ig-value')?.textContent).toBe('$8.5K')
    expect(host.querySelectorAll('.vpg-ig-visual svg')).toHaveLength(3)
    expect(host.querySelectorAll('.vpg-ig-block:nth-child(4) circle').length).toBe(103)
    handle.destroy()
    expect(host.innerHTML).toBe('')
  })

  it('fits one view as a spread in a wide pane, and scrolls when even that is too tall', () => {
    const chart = config({ story: 'why' }, { x: 'month', y: 'revenue', series: 'region' })
    const layout = (view: number, article: number, spread: number): string => {
      const heights = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        return this.closest('.vpg-ig-spread') ? spread : article
      })
      const pane = document.createElement('div')
      pane.style.overflowY = 'auto'
      Object.defineProperty(pane, 'clientHeight', { value: view })
      const host = document.createElement('div')
      Object.defineProperty(host, 'clientWidth', { value: 1100 })
      const sheet = document.createElement('style')
      sheet.textContent = '.vpg-ig { overflow-y: visible !important; }'
      document.head.append(sheet)
      pane.append(host)
      document.body.append(pane)
      const handle = mountInfographic(host, { config: chart, data: SALES, theme, animate: false })
      const words = host.querySelectorAll('.vpg-ig-side .vpg-ig-text').length
      const result = `${host.querySelector('.vpg-ig-spread') ? 'spread' : 'article'} ${words} ${host.querySelectorAll('.vpg-ig-visual svg').length}`
      handle.destroy()
      pane.remove()
      sheet.remove()
      heights.mockRestore()
      return result
    }
    expect(layout(1200, 1000, 400)).toBe('article 0 1')
    expect(layout(420, 1000, 400)).toBe('spread 1 1')
    expect(layout(300, 1000, 400)).toBe('article 0 1')
  })

  it('runs agent code and markup only inside a locked-down frame', async () => {
    const { host, handle } = mount(config({ code: 'svg.append("circle")', html: '<p>{top region by revenue}</p><script>1</script>' }), SALES)
    await vi.waitFor(() => expect(host.querySelector('iframe')).not.toBeNull())
    const frame = host.querySelector('iframe')!
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame.getAttribute('srcdoc')).toContain('default-src \'none\'')
    expect(frame.getAttribute('srcdoc')).toContain('<p>South</p>')
    expect(host.querySelector('.vpg-ig script')).toBeNull()
    handle.destroy()
  })
})

describe('over MCP', () => {
  beforeEach(() => {
    vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  async function connect() {
    const { server } = createTinyPivotMcpServer()
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'terminal-host', version: '1.0.0' }, { capabilities: {} })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    await client.callTool({ name: 'load_data', arguments: { name: 'sales', rows: SALES } })
    return async (customSpec: unknown, extra: Record<string, unknown> = {}) => {
      const result = await client.callTool({ name: 'configure_chart', arguments: { xAxisField: 'month', yAxisField: 'revenue', customSpec, ...extra } })
      return { text: (result.content as Array<{ text: string }>).map(part => part.text).join('\n'), isError: Boolean(result.isError) }
    }
  }

  it('draws a whole page from a dozen words and answers briefly', async () => {
    const chart = await connect()
    const { text, isError } = await chart({ story: 'why' }, { seriesField: 'region' })
    expect(isError).toBe(false)
    expect(text).toContain('Revenue fell 30%, led by South')
    expect(text).not.toContain('╭─')
    expect(text.length / 4).toBeLessThan(200)
  })

  it('explains the format only when asked or when something is wrong', async () => {
    const chart = await connect()
    expect((await chart({ help: true })).text).toContain('{story:"why"}')
    const wrong = await chart({ blocks: [{ text: '{sum profit}' }] })
    expect(wrong.isError).toBe(true)
    expect(wrong.text).toContain('no column "profit"')
    const typo = await chart({ blocks: [{ code: 'svg.append("g"' }] })
    expect(typo.isError).toBe(true)
    expect(typo.text).toContain('code: ')
  })

  it('edits one block, and flags a number the data does not hold', async () => {
    const chart = await connect()
    const first = await chart({ blocks: [{ text: 'Total {sum revenue}' }, { text: 'Second' }] }, { title: 'Sales' })
    expect(first.text).toContain('Sales / Total $8.5K / Second')
    expect(first.text).not.toContain('Number warning')
    const edited = await chart({ patch: { 1: { text: 'We made $77,123 in all' } } })
    expect(edited.text).toContain('Sales / Total $8.5K / We made $77,123 in all')
    expect(edited.text).toContain('Number warning**: $77,123')
    expect((await chart({ patch: { 7: null } })).isError).toBe(true)
  })
})
