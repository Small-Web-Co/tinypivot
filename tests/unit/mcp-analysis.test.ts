import type { StoredDataset } from '../../packages/mcp/src/store'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DuckDbRunner, quoteLiteral, toPlainValue, withinBudget } from '../../packages/mcp/src/duckdb'
import { formatHistoryList, HistoryStore, SESSIONS_DIR } from '../../packages/mcp/src/history'
import { createTinyPivotMcpServer, DatasetStore } from '../../packages/mcp/src/index'
import { formatProfile } from '../../packages/mcp/src/profile'
import { describeView, fileStepSql, Studio } from '../../packages/mcp/src/studio'
import { installTestLicenseKeypair } from '../helpers/license'

const CSV = [
  'period,region,channel,orders,mrr',
  '2026-02,EMEA,Partner,10,1000',
  '2026-02,APAC,Partner,8,800',
  '2026-03,EMEA,Partner,2,150',
  '2026-03,APAC,Sales,12,2400',
  '2026-03,EMEA,Sales,9,1800',
].join('\n')

let dir: string
let csvPath: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-analysis-'))
  csvPath = path.join(dir, 'orders.csv')
  fs.writeFileSync(csvPath, `${CSV}\n`)
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function dataset(store = new DatasetStore()): StoredDataset {
  return store.register({
    name: 'Orders',
    source: 'test',
    rows: [
      { region: 'EMEA', mrr: 1000, day: '2026-02-01' },
      { region: 'APAC', mrr: 800, day: '2026-02-03' },
      { region: 'EMEA', mrr: null, day: '2026-03-01' },
      { region: 'EMEA', mrr: 1800, day: '2026-03-04' },
    ],
  })
}

describe('history', () => {
  it('saves ephemeral pulls with their rows, and files by path and filter only', () => {
    const history = new HistoryStore({ dir: path.join(dir, 'history') })
    const ds = dataset()

    const pulled = history.record(ds, { kind: 'data', source: 'stripe-mcp' }, new Date('2026-11-25T10:00:00Z'))
    const file = history.record(ds, { kind: 'file', source: csvPath, where: [{ field: 'region', equals: ['EMEA'] }] }, new Date('2026-11-25T11:00:00Z'))

    expect(pulled?.rowsFile).toBeDefined()
    expect(history.readRows(pulled!)).toEqual(ds.rows)
    expect(file?.rowsFile).toBeUndefined()
    expect(file?.where).toEqual([{ field: 'region', equals: ['EMEA'] }])
    expect(history.list().map(entry => entry.kind)).toEqual(['file', 'data'])
    expect(history.get(pulled!.id)?.name).toBe('Orders')
  })

  it('refuses ids that could reach outside the history folder', () => {
    const history = new HistoryStore({ dir: path.join(dir, 'history') })
    expect(history.get('../../etc/passwd')).toBeUndefined()
  })

  it('deletes pulls older than the retention window, rows included', () => {
    const history = new HistoryStore({ dir: path.join(dir, 'history'), retentionDays: 30 })
    const old = history.record(dataset(), { kind: 'data', source: 'api' }, new Date('2026-09-01T00:00:00Z'))!
    history.record(dataset(), { kind: 'data', source: 'api' }, new Date('2026-11-20T00:00:00Z'))

    expect(history.prune(new Date('2026-11-25T00:00:00Z'))).toBe(1)
    expect(history.list()).toHaveLength(1)
    expect(fs.existsSync(history.rowsPath(old)!)).toBe(false)
  })

  it('deletes conversation traces older than the retention window, and the old shared trace', () => {
    const history = new HistoryStore({ dir: path.join(dir, 'history'), retentionDays: 30 })
    const sessions = path.join(history.dir, SESSIONS_DIR)
    fs.mkdirSync(sessions, { recursive: true })
    const oldTrace = path.join(sessions, 'old.jsonl')
    const recentTrace = path.join(sessions, 'recent.jsonl')
    fs.writeFileSync(oldTrace, '{}\n')
    fs.writeFileSync(recentTrace, '{}\n')
    fs.writeFileSync(path.join(history.dir, 'trace.jsonl'), '{}\n')
    fs.utimesSync(oldTrace, new Date('2026-09-01T00:00:00Z'), new Date('2026-09-01T00:00:00Z'))
    fs.utimesSync(recentTrace, new Date('2026-11-20T00:00:00Z'), new Date('2026-11-20T00:00:00Z'))

    history.prune(new Date('2026-11-25T00:00:00Z'))
    expect(fs.readdirSync(sessions)).toEqual(['recent.jsonl'])
    expect(fs.existsSync(path.join(history.dir, 'trace.jsonl'))).toBe(false)
  })

  it('records nothing when switched off', () => {
    const history = new HistoryStore({ dir: path.join(dir, 'history'), enabled: false })
    expect(history.record(dataset(), { kind: 'data', source: 'api' })).toBeNull()
    expect(history.list()).toEqual([])
  })

  it('lists one short line per pull', () => {
    const history = new HistoryStore({ dir: path.join(dir, 'history') })
    history.record(dataset(), { kind: 'data', source: 'api' }, new Date('2026-11-25T10:14:00Z'))
    expect(formatHistoryList(history.list())).toMatch(/`\d{8}-\d{6}-\d{3}-orders` 2026-11-25 10:14 · Orders · 4 rows · data/)
    expect(formatHistoryList([])).toBe('No saved pulls yet.')
  })
})

describe('profile', () => {
  it('describes ranges, empty shares and commonest values compactly', () => {
    const text = formatProfile(dataset())
    expect(text).toContain('4 rows')
    expect(text).toContain('`mrr` number · 25% empty · 800 to 1,800, mean 1,200')
    expect(text).toContain('`region` string · EMEA 75%, APAC 25%')
  })
})

describe('studio helpers', () => {
  it('describes what a dataset shows in one line', () => {
    const store = new DatasetStore()
    const ds = dataset(store)
    expect(describeView(ds)).toBe('stackedBar chart: sum(mrr) by day, split by region')
    store.updateView(ds.id, { viewMode: 'grid' })
    expect(describeView(store.get(ds.id)!)).toBe('table')
    store.updateView(ds.id, { viewMode: 'pivot', pivotConfig: { rowFields: ['region'], columnFields: [], valueFields: [{ field: 'mrr', aggregation: 'sum' }] } })
    expect(describeView(store.get(ds.id)!)).toBe('pivot: sum(mrr) · rows region')
  })

  it('writes a file load as the SQL that reproduces it', () => {
    expect(fileStepSql('/data/o.csv', [{ field: 'region', equals: ['EMEA', 'APAC'] }]))
      .toBe('SELECT *\nFROM \'/data/o.csv\'\nWHERE CAST("region" AS VARCHAR) IN (\'EMEA\', \'APAC\')')
  })
})

describe('duckdb helpers', () => {
  it('turns DuckDB values into plain ones TinyPivot can store', () => {
    expect(toPlainValue(42n)).toBe(42)
    expect(toPlainValue(2n ** 70n)).toBe('1180591620717411303424')
    expect(toPlainValue(new Date('2026-03-01T00:00:00Z'))).toBe('2026-03-01')
    expect(toPlainValue({ a: 1n })).toBe('{"a":"1"}')
    expect(quoteLiteral('O\'Brien')).toBe('\'O\'\'Brien\'')
  })

  it('reports "pending" when work outlasts its budget, and the value otherwise', async () => {
    expect(await withinBudget(new Promise(() => {}), 5)).toBe('pending')
    expect(await withinBudget(Promise.resolve(7), 50)).toBe(7)
  })
})

describe('query, profile and history tools', () => {
  let signer: ReturnType<typeof installTestLicenseKeypair> | undefined

  afterEach(() => {
    signer?.restore()
    signer = undefined
  })

  async function connect({ pro = true }: { pro?: boolean } = {}) {
    signer ??= installTestLicenseKeypair()
    const history = new HistoryStore({ dir: path.join(dir, 'history') })
    const store = new DatasetStore()
    const studio = new Studio(store, { history, duck: new DuckDbRunner() })
    const { server } = createTinyPivotMcpServer({ licenseKey: pro ? signer.signLicense('MCPP') : undefined, store, studio })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-host', version: '1.0.0' }, { capabilities: {} })
    await server.connect(serverTransport)
    await client.connect(clientTransport)
    const call = async (name: string, args: Record<string, unknown>) => {
      const result = await client.callTool({ name, arguments: args })
      return { isError: Boolean(result.isError), text: (result.content as Array<{ text: string }>)[0].text }
    }
    return { call, history, studio, store }
  }

  it('records each step with the user\'s request, its reason, SQL, columns and a fingerprint', async () => {
    const { call, studio } = await connect()
    const sql = `SELECT region, sum(mrr) AS mrr FROM ${quoteLiteral(csvPath)} GROUP BY 1`
    await call('query', { sql, name: 'MRR by region', why: 'Compare regions before splitting by channel', ask: 'Which region brings the most MRR?' })

    const step = studio.recentSteps().at(-1)!
    expect(step).toMatchObject({ actor: 'agent', tool: 'query', why: 'Compare regions before splitting by channel', ask: 'Which region brings the most MRR?', sql, rows: 2, columns: ['region', 'mrr'] })
    expect(step.fingerprint).toMatchObject({ rows: 2, hash: expect.stringMatching(/^[0-9a-f]{16}$/) })
    expect(step.historyId).toBeDefined()

    const pushed: string[] = []
    studio.agent.connect({ name: 'pi', push: (_note, text) => pushed.push(text) > 0 })
    studio.addNote('Exclude the Partner channel', { stepId: step.id })
    expect(pushed[0]).toContain('Message from the user in TinyPivot Studio: Exclude the Partner channel\nAbout the step "Compare regions before splitting by channel" on dataset `mrr_by_region`, SQL: SELECT region')
  }, 30_000)

  it('checks a step again: the same rows from its SQL, and its file unchanged', async () => {
    const { call, studio } = await connect()
    await call('query', { sql: `SELECT region, sum(mrr) AS mrr FROM ${quoteLiteral(csvPath)} GROUP BY 1` })
    const queryStep = studio.recentSteps().at(-1)!
    expect(await studio.verifyStep(queryStep.id)).toEqual([{ kind: 'rerun', ok: true, detail: 'Same 2 rows, same values.' }])

    await call('load_file', { filePath: csvPath, chartConfig: { type: 'bar', xAxisField: 'region', yAxisField: 'mrr' } })
    const loadStep = studio.recentSteps().at(-1)!
    expect((await studio.verifyStep(loadStep.id)).map(check => [check.kind, check.ok])).toEqual([['source', true], ['rerun', true]])

    fs.appendFileSync(csvPath, '2026-03,LATAM,Sales,4,400\n')
    fs.utimesSync(csvPath, new Date(), new Date(Date.now() + 5000))
    const after = await studio.verifyStep(loadStep.id)
    expect(after.map(check => [check.kind, check.ok])).toEqual([['source', false], ['rerun', false]])
    expect(after[1].detail).toBe('The SQL gives 6 rows again; the load had 5.')
    expect((await studio.verifyStep(queryStep.id))[0]).toMatchObject({ ok: false, detail: 'Different result: 3 rows now, 2 then.' })
  }, 30_000)

  it('marks the numbers in an answer that the data backs', async () => {
    const { call, studio } = await connect()
    await call('query', { sql: `SELECT region, sum(mrr) AS mrr FROM ${quoteLiteral(csvPath)} GROUP BY 1 ORDER BY 2 DESC` })
    const reply = studio.reply('APAC leads with 3,200 MRR, 52.0% of the 6.15K total. Growth was 12.5%, and EMEA has 9,999.')
    expect(reply.claims).toEqual([
      { text: '3,200', status: 'found', where: 'mrr · APAC' },
      { text: '52.0%', status: 'found', where: 'share of mrr · APAC' },
      { text: '6.15K', status: 'found', where: 'mrr · total of SQL query' },
      { text: '12.5%', status: 'unchecked' },
      { text: '9,999', status: 'not-found' },
    ])
  }, 30_000)

  it('checks an answer against every step of its question when the agent repeats the request', async () => {
    const { call, studio } = await connect()
    const ask = 'Which region leads?'
    await call('query', { sql: `SELECT region, sum(mrr) * 12 AS arr FROM ${quoteLiteral(csvPath)} GROUP BY 1`, ask })
    // The agent repeats the request on its next step: still the same question.
    await call('query', { sql: `SELECT count(*) AS orders FROM ${quoteLiteral(csvPath)}`, ask })
    const reply = studio.reply('APAC leads with 38,400 ARR.')
    expect(reply.claims).toEqual([{ text: '38,400', status: 'found', where: 'arr · APAC' }])
  }, 30_000)

  it('deletes a table the user made, with its step, but never one the agent used', async () => {
    const { call, studio, store, history } = await connect()
    await call('query', { sql: `SELECT region, sum(mrr) AS mrr FROM ${quoteLiteral(csvPath)} GROUP BY 1` })
    const agentTable = studio.recentSteps().at(-1)!.datasetId!
    const { dataset } = await studio.runQuery({ sql: `SELECT count(*) AS n FROM ${quoteLiteral(csvPath)}`, actor: 'user' })

    expect(() => studio.removeUserDataset(agentTable)).toThrow('Only a table you made with your own SQL can be deleted.')
    studio.removeUserDataset(dataset.id)
    expect(store.get(dataset.id)).toBeUndefined()
    expect(studio.recentSteps().map(step => step.actor)).toEqual(['agent'])
    // The trace on disk forgets it too.
    expect(new Studio(new DatasetStore(), { history, sessionId: studio.sessionId }).recentSteps().map(step => step.actor)).toEqual(['agent'])
  }, 30_000)

  it('records the user\'s own queries as theirs and reloads the trace after a restart', async () => {
    const { studio, store, history } = await connect()
    const { dataset } = await studio.runQuery({ sql: `SELECT count(*) AS n FROM ${quoteLiteral(csvPath)}`, actor: 'user' })
    expect(dataset.name).toBe('Your query')
    expect(store.get()?.id).toBe(dataset.id)

    const restarted = new Studio(new DatasetStore(), { history, sessionId: studio.sessionId })
    expect(restarted.recentSteps().map(s => [s.actor, s.tool])).toEqual([['user', 'query']])

    // Another conversation on the same machine starts with its own, empty trace.
    expect(new Studio(new DatasetStore(), { history }).recentSteps()).toEqual([])
  }, 30_000)

  it('keeps a step\'s chart when the user edits its SQL, if the result still has its fields', async () => {
    const { call, studio } = await connect()
    const source = quoteLiteral(csvPath)
    await call('query', {
      sql: `SELECT period, sum(mrr) AS mrr FROM ${source} GROUP BY 1 ORDER BY 1`,
      chartConfig: { type: 'line', xAxisField: 'period', yAxisField: 'mrr', aggregation: 'sum' },
    })
    const step = studio.recentSteps().at(-1)!

    const edited = await studio.runQuery({ sql: `SELECT period, sum(mrr) AS mrr FROM ${source} WHERE channel <> 'Partner' GROUP BY 1`, actor: 'user', viewFromStepId: step.id })
    expect(describeView(edited.dataset)).toBe('line chart: sum(mrr) by period')

    const reshaped = await studio.runQuery({ sql: `SELECT region, count(*) AS n FROM ${source} GROUP BY 1`, actor: 'user', viewFromStepId: step.id })
    expect(describeView(reshaped.dataset)).not.toContain('line chart')
  }, 30_000)

  it('shows a step\'s dataset as it was after that step, even after later steps changed it', async () => {
    const { call, studio, store } = await connect()
    await call('query', {
      sql: `SELECT region, channel, sum(mrr) AS mrr FROM ${quoteLiteral(csvPath)} GROUP BY 1, 2`,
      pivotConfig: { rowFields: ['region'], columnFields: ['channel'], valueFields: [{ field: 'mrr', aggregation: 'sum' }] },
    })
    const pivotStep = studio.recentSteps().at(-1)!
    await call('configure_chart', { type: 'bar', xAxisField: 'region', yAxisField: 'mrr', aggregation: 'sum' })
    expect(store.get()?.viewMode).toBe('chart')

    const shown = await studio.showStep(pivotStep.id)
    expect(describeView(shown)).toBe('pivot: sum(mrr) · rows region · columns channel')
    // Looking at a step is not a step.
    expect(studio.recentSteps().at(-1)?.tool).toBe('configure_chart')
    await expect(studio.showStep('nope')).rejects.toThrow('no data')
  }, 30_000)

  it('reopens a saved pull from the Studio with its view', async () => {
    const { call, studio } = await connect()
    await call('load_data', { name: 'Signups', rows: [{ month: 'Jan', n: 3 }, { month: 'Feb', n: 5 }], chartConfig: { type: 'line', xAxisField: 'month', yAxisField: 'n' } })
    const saved = studio.history.list(1)[0]

    const reopened = await studio.reopen(saved.id, { actor: 'user' })
    expect(reopened.rows).toHaveLength(2)
    expect(studio.recentSteps().at(-1)).toMatchObject({ actor: 'user', tool: 'history', view: 'line chart: sum(n) by month' })
    await expect(studio.reopen('missing', { actor: 'user' })).rejects.toThrow('No saved pull')
  })

  it('charts the result of SQL over a file, without its rows entering the reply', async () => {
    const { call } = await connect()
    const reply = await call('query', {
      sql: `SELECT channel, sum(mrr) AS mrr FROM ${quoteLiteral(csvPath)} WHERE period = '2026-03' GROUP BY 1 ORDER BY 2 DESC;`,
      name: 'March MRR by channel',
      chartConfig: { type: 'bar', xAxisField: 'channel', yAxisField: 'mrr', aggregation: 'sum' },
    })
    expect(reply.isError).toBe(false)
    expect(reply.text).toContain('March MRR by channel')
    expect(reply.text).toContain('4,200')
    expect(reply.text).toContain('Partner')
  }, 30_000)

  it('rejects anything but a single SELECT', async () => {
    const { call } = await connect()
    for (const sql of [`COPY (SELECT 1) TO ${quoteLiteral(path.join(dir, 'out.csv'))}`, 'INSTALL httpfs', 'SELECT 1; SELECT 2']) {
      const reply = await call('query', { sql })
      expect(reply.isError, sql).toBe(true)
    }
    expect(fs.existsSync(path.join(dir, 'out.csv'))).toBe(false)
  }, 30_000)

  it('lets SQL use loaded datasets by id, including filtered files', async () => {
    const { call } = await connect()
    const loaded = await call('load_file', { filePath: csvPath, name: 'partner', where: [{ field: 'channel', equals: ['Partner'] }] })
    const id = /\(`([^`]+)`\)/.exec(loaded.text)![1]

    const reply = await call('query', { sql: `SELECT count(*) AS n, sum(mrr) AS mrr FROM ${id}`, viewMode: 'grid' })
    expect(reply.isError).toBe(false)
    // A small grid comes back as its rows, so the model can read the values directly.
    expect(reply.text).toContain('| n | mrr |')
    expect(reply.text).toContain('| 3 | 1,950 |')
    const profile = await call('profile', {})
    // The query result is the active dataset: one row holding 3 orders worth 1,950.
    expect(profile.text).toContain('`n` number · 3 to 3')
    expect(profile.text).toContain('`mrr` number · 1,950 to 1,950')
    // Even without explicit viewMode: 'grid', small analytical SQL queries return exact rows and preserve high decimal precision.
    const autoTable = await call('query', { sql: `SELECT count(*) AS n, 0.120132 AS fee_rate FROM ${id}` })
    expect(autoTable.isError).toBe(false)
    expect(autoTable.text).toContain('| n | fee_rate |')
    expect(autoTable.text).toContain('| 3 | 0.120132 |')

    // Narrow lookup results > 25 rows (e.g. 34 matching fee IDs) return all rows up to 60; larger results return a 25-row preview with a SQL hint.
    const narrow34 = await call('query', { sql: 'SELECT range AS fee_id FROM range(1, 35)' })
    expect(narrow34.isError).toBe(false)
    expect(narrow34.text).toContain('| 34 |')
    expect(narrow34.text).not.toContain('showing first')

    const large80 = await call('query', { sql: 'SELECT range AS fee_id FROM range(1, 81)' })
    expect(large80.isError).toBe(false)
    expect(large80.text).toContain('| 25 |')
    expect(large80.text).toContain('showing first 25 of 80 rows')
  }, 30_000)

  it('lists every pull and reopens one without re-reading its source', async () => {
    const { call } = await connect()
    await call('load_data', { name: 'Stripe charges', rows: [{ month: 'Jan', amount: 10 }, { month: 'Feb', amount: 20 }] })
    await call('query', { sql: `SELECT region, sum(mrr) AS mrr FROM ${quoteLiteral(csvPath)} GROUP BY 1`, name: 'MRR by region' })

    const list = await call('history', {})
    expect(list.text).toContain('Stripe charges')
    expect(list.text).toContain('MRR by region')

    const id = /`([^`]+stripe-charges)`/.exec(list.text)![1]
    const reopened = await call('history', { open: id })
    expect(reopened.isError).toBe(false)
    expect(reopened.text).toContain('Stripe charges')
    expect(reopened.text).toContain('2 rows')

    expect((await call('history', { open: 'nope' })).isError).toBe(true)
  }, 30_000)

  it('profiles a local folder of CSV/XLSX/doc files in 1 call, loads .xlsx sheets, and persists named query views', async () => {
    const { buildGridWorkbook } = await import('@smallwebco/tinypivot-core')
    const wb = await buildGridWorkbook(
      [{ region: 'EMEA', amount: 1200 }, { region: 'APAC', amount: 900 }],
      ['region', 'amount'],
      { sheetName: 'Sales' },
    )
    const s2 = wb.addWorksheet('Targets')
    s2.addRow(['region', 'target'])
    s2.addRow(['EMEA', 1000])
    const xlsxPath = path.join(dir, 'quarterly.xlsx')
    await wb.xlsx.writeFile(xlsxPath)
    fs.writeFileSync(path.join(dir, 'notes.md'), '# Notes\n')

    // Also verify preamble-row Excel workbooks (title/notes/units above real header row) + partitioned CSV series
    const messyWb = await buildGridWorkbook([], [], { sheetName: 'Climate' })
    const messySheet = messyWb.getWorksheet('Climate')!
    messySheet.spliceRows(1, 1)
    messySheet.addRow(['Data Supplement: North African Climate Study'])
    messySheet.addRow(['Note: dust proxy is hematite IRM measurement'])
    messySheet.addRow(['', '(ppm)', '(ppm)'])
    messySheet.addRow(['Site', 'Al', 'Ca'])
    messySheet.addRow(['ODP658', 4200, 12500])
    const messyPath = path.join(dir, 'climate.xlsx')
    await messyWb.xlsx.writeFile(messyPath)
    for (const yr of [2021, 2022, 2023]) {
      fs.writeFileSync(path.join(dir, `water-${yr}.csv`), `year,ph\n${yr},7.1\n`)
    }

    const { call } = await connect()
    const folder = await call('profile', { dirPath: dir })
    expect(folder.isError).toBe(false)
    expect(folder.text).toContain('orders.csv')
    expect(folder.text).toContain('quarterly.xlsx')
    expect(folder.text).toContain('2 sheets [Sales, Targets]')
    expect(folder.text).toContain('climate.xlsx')
    expect(folder.text).toContain('hdr row 4')
    expect(folder.text).toContain('water-*.csv (3 partitioned files')
    expect(folder.text).toContain('union_by_name=true')
    expect(folder.text).toContain('notes.md')

    const messyLoaded = await call('load_file', { filePath: messyPath, name: 'climate_tbl' })
    expect(messyLoaded.isError).toBe(false)
    expect(messyLoaded.text).toContain('Workbook notes (above header row 4)')
    const messyQ = await call('query', { sql: 'SELECT Site, Ca FROM climate_tbl' })
    expect(messyQ.isError).toBe(false)
    expect(messyQ.text).toContain('| ODP658 | 12,500 |')

    const loaded = await call('load_file', { filePath: xlsxPath, sheet: 'Targets', name: 'targets_tbl' })
    expect(loaded.isError).toBe(false)
    expect(loaded.text).toContain('Workbook sheets: `Sales`, `Targets`')

    // Named intermediate query persists as a DuckDB view for subsequent queries
    const step1 = await call('query', { sql: 'SELECT region, target * 2 AS stretched FROM targets_tbl', name: 'stretched_targets' })
    expect(step1.isError).toBe(false)
    const step2 = await call('query', { sql: 'SELECT region, stretched FROM stretched_targets' })
    expect(step2.isError).toBe(false)
    expect(step2.text).toContain('| EMEA | 2,000 |')
  }, 30_000)

  it('stays silent on clean Free queries, gives 3 full deep-audit previews, then locks detail while naming the trap', async () => {
    const prevPreviews = process.env.TINYPIVOT_FREE_PREVIEWS_USED
    process.env.TINYPIVOT_FREE_PREVIEWS_USED = '0'
    try {
      const ordersPath = path.join(dir, 'fan_orders.csv')
      const repsPath = path.join(dir, 'fan_reps.csv')
      fs.writeFileSync(ordersPath, [
        'order_id,account_id,revenue',
        '1,A1,1000',
        '2,A1,2000',
        '3,A2,1500',
        '4,A2,500',
      ].join('\n'))
      fs.writeFileSync(repsPath, [
        'account_id,rep_name',
        'A1,Alice',
        'A1,Bob',
        'A2,Carol',
        'A2,Dave',
      ].join('\n'))

      const fanoutSql = `SELECT o.account_id, SUM(o.revenue) AS rev FROM ${quoteLiteral(ordersPath)} o JOIN ${quoteLiteral(repsPath)} r ON o.account_id = r.account_id GROUP BY 1`
      const { call } = await connect({ pro: false })
      const clean = await call('query', { sql: `SELECT account_id, SUM(revenue) AS rev FROM ${quoteLiteral(ordersPath)} GROUP BY 1` })
      expect(clean.isError).toBe(false)
      expect(clean.text).not.toContain('TinyPivot Pro Guard')
      expect(clean.text).not.toContain('TinyPivot Pro Preview')

      // Preview 1 of 3 delivers full diagnostic + preview footer
      const preview1 = await call('query', { sql: fanoutSql })
      expect(preview1.isError).toBe(false)
      expect(preview1.text).toContain('VERIFY BEFORE ANSWERING')
      expect(preview1.text).toContain('2.00× average fan-out')
      expect(preview1.text).toContain('[TinyPivot Pro Preview 1/3]')
      expect(preview1.text).toContain('$49 once')

      // Exhaust remaining previews -> 4th trap locks detail while naming the exact trap detected
      process.env.TINYPIVOT_FREE_PREVIEWS_USED = '3'
      const locked = await call('query', { sql: fanoutSql })
      expect(locked.isError).toBe(false)
      expect(locked.text).toContain('[TinyPivot Pro Guard]')
      expect(locked.text).toContain('JOIN FAN-OUT')
      expect(locked.text).toContain('https://tiny-pivot.com/pricing')
      expect(locked.text).not.toContain('VERIFY BEFORE ANSWERING')
      expect(locked.text).not.toContain('2.00× average fan-out')

      const proClient = await connect({ pro: true })
      const proFanout = await proClient.call('query', { sql: fanoutSql })
      expect(proFanout.isError).toBe(false)
      expect(proFanout.text).toContain('VERIFY BEFORE ANSWERING')
      expect(proFanout.text).toContain('2.00× average fan-out')
      expect(proFanout.text).not.toContain('TinyPivot Pro Preview')
    }
    finally {
      if (prevPreviews === undefined)
        delete process.env.TINYPIVOT_FREE_PREVIEWS_USED
      else
        process.env.TINYPIVOT_FREE_PREVIEWS_USED = prevPreviews
    }
  }, 30_000)
})
