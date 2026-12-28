// @vitest-environment node
import type { CompanionServerHandle } from '../../packages/mcp/src/companion'
import type { ReportInput, ReportNode } from '../../packages/mcp/src/reports'
import type { StudioSnapshot } from '../../packages/mcp/src/studio-protocol'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startCompanionServer } from '../../packages/mcp/src/companion'
import { DuckDbRunner, quoteLiteral } from '../../packages/mcp/src/duckdb'
import { HistoryStore } from '../../packages/mcp/src/history'
import { compareDigests, digestOutput, periodOrder } from '../../packages/mcp/src/report-changes'
import { fixedDates, matchFiles, planReport, ReportStore, rewriteSqlFiles, sqlFiles } from '../../packages/mcp/src/reports'
import { groupRuns } from '../../packages/mcp/src/runs'
import { createTinyPivotMcpServer } from '../../packages/mcp/src/server'
import { DatasetStore } from '../../packages/mcp/src/store'
import { Studio } from '../../packages/mcp/src/studio'
import { STUDIO_HEADER } from '../../packages/mcp/src/studio-protocol'

const NOVEMBER = 'date,region,revenue\n2026-10-04,West,100\n2026-10-09,East,80\n2026-11-02,West,120\n2026-11-20,East,90\n'
// October's West figure was restated from 100 to 110.
const DECEMBER = 'date,region,revenue\n2026-10-04,West,110\n2026-10-09,East,80\n2026-11-02,West,120\n2026-11-20,East,90\n2026-12-05,West,180\n2026-12-06,East,70\n'

let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-reports-'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

function write(name: string, text: string): string {
  const file = path.join(dir, name)
  fs.writeFileSync(file, text)
  return file
}

const monthly = (file: string) => `SELECT strftime(date, '%Y-%m') AS month, region, sum(revenue) AS revenue FROM ${quoteLiteral(file)} GROUP BY ALL ORDER BY ALL`
const lineChart = {
  type: 'line' as const,
  xAxis: { field: 'month', label: 'month', role: 'temporal' as const },
  yAxis: { field: 'revenue', label: 'revenue', role: 'measure' as const, aggregation: 'sum' as const },
  seriesField: { field: 'region', label: 'region', role: 'dimension' as const },
}

describe('what changed', () => {
  const chart = (rows: Record<string, unknown>[], aggregation: 'sum' | 'avg' = 'sum', x = 'month') => digestOutput({
    rows,
    hash: JSON.stringify(rows),
    viewMode: 'chart',
    chartConfig: { type: 'bar', xAxis: { field: x, label: x, role: 'dimension' }, yAxis: { field: 'revenue', label: 'revenue', role: 'measure', aggregation } },
  })

  it('compares the newest period with the one the last run ended on, and notes restated ones', () => {
    const before = chart([{ month: '2026-10', revenue: 180 }, { month: '2026-11', revenue: 200 }])
    const after = chart([{ month: '2026-10', revenue: 190 }, { month: '2026-11', revenue: 200 }, { month: '2026-12', revenue: 250 }])
    const change = compareDigests(before, after)
    expect(change).toMatchObject({ status: 'changed', direction: 'up', headline: 'revenue rose from 200 to 250 (+25.0%), 2026-11 to 2026-12' })
    expect(change.details.join()).toContain('1 earlier period was restated: 2026-10 went from 180 to 190')
  })

  it('compares categories by total, with what moved it', () => {
    const change = compareDigests(
      chart([{ region: 'West', revenue: 100 }, { region: 'East', revenue: 50 }], 'sum', 'region'),
      chart([{ region: 'West', revenue: 80 }, { region: 'East', revenue: 55 }, { region: 'North', revenue: 5 }], 'sum', 'region'),
    )
    expect(change).toMatchObject({ status: 'changed', direction: 'down' })
    expect(change.headline).toContain('from 150 to 140')
    expect(change.details.join()).toContain('West −20')
    expect(change.details.join()).toContain('North')
  })

  it('does not add up averages', () => {
    const change = compareDigests(
      chart([{ region: 'West', revenue: 100 }, { region: 'East', revenue: 50 }], 'avg', 'region'),
      chart([{ region: 'West', revenue: 80 }, { region: 'East', revenue: 50 }], 'avg', 'region'),
    )
    expect(change.headline).toContain('West')
    expect(change.headline).not.toContain('150')
  })

  it('says so when nothing changed', () => {
    const digest = chart([{ month: '2026-10', revenue: 180 }])
    expect(compareDigests(digest, digest)).toMatchObject({ status: 'same', headline: 'No change' })
  })

  it('reads the usual ways of writing a period', () => {
    expect(periodOrder('2026-12')).toBe(periodOrder('Dec 2026'))
    expect(periodOrder('Q4 2026')).toBe(periodOrder('2026-Q4'))
    expect(periodOrder('West')).toBeUndefined()
  })
})

describe('finding and swapping the files a report reads', () => {
  it('rewrites only quoted paths, not comments or other text', () => {
    const file = write('nov.csv', NOVEMBER)
    const sql = `SELECT 'nov.csv' AS label, * FROM read_csv('${file}') -- '${file}'`
    expect(sqlFiles(sql)).toEqual([file])
    expect(rewriteSqlFiles(sql, from => from === file ? '/tmp/it\'s dec.csv' : undefined))
      .toBe(`SELECT 'nov.csv' AS label, * FROM read_csv('/tmp/it''s dec.csv') -- '${file}'`)
  })

  it('matches several files by their columns and rejects one that fits none', () => {
    const input = (name: string, columns: string[]): ReportInput => ({ path: `/old/${name}`, name, columns: columns.map(column => ({ name: column, type: 'string' })) })
    const inputs = [input('sales_nov.csv', ['date', 'region', 'revenue']), input('targets_nov.csv', ['region', 'target'])]
    const file = (name: string, columns: string[]) => ({ ...input(name, columns), path: `/new/${name}` })
    const matched = matchFiles(inputs, [file('targets_dec.csv', ['region', 'target']), file('sales_dec.csv', ['date', 'region', 'revenue'])])
    expect(matched.get('/old/sales_nov.csv')?.name).toBe('sales_dec.csv')
    expect(matched.get('/old/targets_nov.csv')?.name).toBe('targets_dec.csv')
    expect(() => matchFiles(inputs, [file('staff.csv', ['employee', 'salary'])])).toThrow('does not look like any file')
  })

  it('warns about dates that pin the data, not about where it starts', () => {
    const node = (sql: string) => ({ kind: 'sql', sql }) as ReportNode
    expect(fixedDates(node('SELECT * FROM t WHERE month = \'2026-11\''))).toEqual(['2026-11'])
    expect(fixedDates(node('SELECT * FROM t WHERE d >= DATE \'2026-01-01\''))).toEqual([])
  })

  it('leaves out tables made from rows in the chat, and anything built on them', () => {
    const step = (datasetId: string, rest: object) => ({ id: datasetId, at: '', actor: 'agent' as const, tool: 'query', datasetId, ...rest })
    const { nodes, unsupported } = planReport([
      step('typed', { tool: 'load_data' }),
      step('totals', { sql: 'SELECT sum(x) FROM typed' }),
      step('kept', { sql: 'SELECT 1' }),
    ])
    expect(nodes.map(node => node.datasetId)).toEqual(['kept'])
    expect([...unsupported.keys()]).toEqual(['typed', 'totals'])
  })
})

describe('saved reports in the Studio', () => {
  let studio: Studio
  let handle: CompanionServerHandle
  let november: string

  beforeEach(async () => {
    november = write('sales_2026-11.csv', NOVEMBER)
    const store = new DatasetStore()
    studio = new Studio(store, { history: new HistoryStore({ dir: path.join(dir, 'history') }), duck: new DuckDbRunner() })
    handle = await startCompanionServer({ store, studio, loadHtml: async () => '<html></html>' })
    await studio.runQuery({ sql: monthly(november), name: 'Revenue by month', actor: 'agent', viewMode: 'chart', chartConfig: lineChart })
  })

  afterEach(async () => {
    await handle.close()
  })

  const post = async (route: string, body: unknown) => {
    const res = await fetch(`${handle.url}/api/studio/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', [STUDIO_HEADER]: '1' }, body: JSON.stringify(body) })
    return { status: res.status, body: await res.json() as Record<string, string> }
  }
  const upload = async (name: string, text: string) => {
    const res = await fetch(`${handle.url}/api/studio/upload`, { method: 'POST', headers: { [STUDIO_HEADER]: '1', 'x-file-name': name }, body: text })
    return (await res.json() as { file: { id: string } }).file.id
  }
  const snapshot = async (sessionId = studio.sessionId) => (await fetch(`${handle.url}/api/studio?sessionId=${sessionId}`)).json() as Promise<StudioSnapshot>

  it('saves an analysis, runs it on a dropped file and shows what changed', async () => {
    expect((await snapshot()).reportable).toMatchObject([{ name: 'Revenue by month' }])
    const saved = await post('report/save', { name: 'Monthly sales' })
    expect(saved.status).toBe(200)

    const run = await post('report/run', { reportId: saved.body.reportId, fileIds: [await upload('sales_2026-12.csv', DECEMBER)] })
    expect(run).toMatchObject({ status: 200 })
    const { reportRun, reports, steps } = await snapshot(run.body.sessionId)
    expect(reportRun).toMatchObject({
      name: 'Monthly sales',
      files: [{ name: 'sales_2026-12.csv' }],
      comparedFiles: [{ name: 'sales_2026-11.csv' }],
      changes: [{ status: 'changed', direction: 'up', headline: 'revenue rose from 210 to 250 (+19.0%), 2026-11 to 2026-12' }],
    })
    expect(reportRun!.changes[0].details).toEqual([
      'What moved it: West +60, East −20',
      expect.stringContaining('2026-10 went from 180 to 190'),
    ])
    expect(groupRuns(steps)).toMatchObject([{ prompt: 'Monthly sales' }])
    expect(steps.at(-1)).toMatchObject({ rows: 6, chartConfig: { type: 'line' } })
    expect(reports).toMatchObject([{ name: 'Monthly sales', runs: 2, lastSessionId: run.body.sessionId }])

    // The live session keeps its own numbers, and the run's export opens with the changes.
    expect((await snapshot()).steps.at(-1)).toMatchObject({ rows: 4 })
    const exported = await fetch(`${handle.url}/api/studio/export-html`, { method: 'POST', headers: { 'content-type': 'application/json', [STUDIO_HEADER]: '1' }, body: JSON.stringify({ sessionId: run.body.sessionId }) })
    expect(await exported.text()).toContain('revenue rose from 210 to 250')
  }, 30_000)

  it('stops on a file that lacks a needed column, and leaves nothing behind', async () => {
    const { body } = await post('report/save', { name: 'Monthly sales' })
    const run = await post('report/run', { reportId: body.reportId, fileIds: [await upload('bad.csv', 'date,area,revenue\n2026-12-01,West,5\n')] })
    expect(run.status).toBe(400)
    expect(run.body.error).toContain('bad.csv is missing a column this report uses: region')
    expect((await snapshot()).reports[0].runs).toBe(1)
    expect(fs.readdirSync(path.join(dir, 'history', 'uploads'))).toEqual([studio.sessionId])
  }, 30_000)

  it('keeps one report on Free, deletes it, and then takes another', async () => {
    const first = await post('report/save', { name: 'One' })
    const second = await post('report/save', { name: 'Two' })
    expect(second.status).toBe(402)
    expect(second.body.error).toContain('Free keeps 1 saved report')
    expect((await post('report/delete', { reportId: first.body.reportId })).status).toBe(200)
    expect((await post('report/save', { name: 'Two' })).status).toBe(200)
  }, 30_000)

  it('keeps a report\'s sessions past the 30 days other pulls are kept', async () => {
    await studio.saveReport({ name: 'Monthly sales' })
    const later = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)
    expect(studio.history.prune(later)).toBe(0)
    new ReportStore(studio.history.dir).list().forEach(report => studio.deleteReport(report.id))
    expect(studio.history.prune(later)).toBeGreaterThan(0)
  }, 30_000)

  it('rebuilds a loaded file and the query that reads it by name', async () => {
    const loaded = await studio.store.loadFromFile(november, 'sales')
    studio.remember(loaded, { kind: 'file', source: loaded.source })
    studio.recordDatasetStep(loaded, { actor: 'agent', tool: 'load_file', file: loaded.source })
    const { dataset } = await studio.runQuery({ sql: `SELECT region, sum(revenue) AS revenue FROM "${loaded.id}" GROUP BY ALL ORDER BY ALL`, name: 'By region', actor: 'agent' })
    await studio.saveReport({ name: 'Regions', datasets: [dataset.id] })
    const { outputs, view } = await studio.runReport('regions', { files: [{ path: write('sales_2026-12.csv', DECEMBER) }] })
    expect(outputs.map(output => output.rows)).toEqual([[{ region: 'East', revenue: 240 }, { region: 'West', revenue: 410 }]])
    expect(view.changes[0].headline).toContain('from 390 to 650')
  }, 30_000)
})

it('lets the agent save, run and list reports, and holds Free to one', async () => {
  vi.stubEnv('XDG_DATA_HOME', dir)
  vi.stubEnv('TINYPIVOT_TELEMETRY', '0')
  const { server } = createTinyPivotMcpServer()
  const client = new Client({ name: 'test', version: '1' })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args })
    return { error: result.isError === true, text: (result.content as Array<{ text: string }>).map(part => part.text).join('\n') }
  }

  expect((await call('report', { action: 'list' })).text).toContain('No reports are saved yet')
  expect((await call('query', { sql: monthly(write('sales_2026-11.csv', NOVEMBER)), name: 'Revenue', viewMode: 'chart', chartConfig: { type: 'line', xAxisField: 'month', yAxisField: 'revenue', seriesField: 'region' } })).error).toBe(false)
  const saved = await call('report', { action: 'save', name: 'Monthly sales' })
  expect(saved).toMatchObject({ error: false, text: expect.stringContaining('Saved the report "Monthly sales"') })
  const run = await call('report', { action: 'run', name: 'monthly sales', files: [write('sales_2026-12.csv', DECEMBER)] })
  expect(run.text).toContain('from 210 to 250 (+19.0%)')
  expect(run.text).toContain('### Revenue')
  expect(await call('report', { action: 'save', name: 'Another' })).toMatchObject({ error: true, text: expect.stringContaining('tiny-pivot.com/pricing') })
  expect((await call('report', { action: 'list' })).text).toContain('sales_2026-12.csv')
  await client.close()
}, 30_000)
