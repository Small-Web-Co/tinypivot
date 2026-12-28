// @vitest-environment node
import type { CompanionServerHandle } from '../../packages/mcp/src/companion'
import type { StudioSnapshot } from '../../packages/mcp/src/studio-protocol'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isAllowedRequest, startCompanionServer } from '../../packages/mcp/src/companion'
import { DuckDbRunner, quoteLiteral } from '../../packages/mcp/src/duckdb'
import { HistoryStore } from '../../packages/mcp/src/history'
import { DatasetStore } from '../../packages/mcp/src/store'
import { Studio } from '../../packages/mcp/src/studio'
import { STUDIO_HEADER } from '../../packages/mcp/src/studio-protocol'
import { installTestLicenseKeypair } from '../helpers/license'

describe('isAllowedRequest', () => {
  const port = 47317

  it('serves pages and reads to this machine on the server\'s own address only', () => {
    expect(isAllowedRequest({ method: 'GET', host: `127.0.0.1:${port}` }, port)).toBe(true)
    expect(isAllowedRequest({ method: 'GET', host: `localhost:${port}` }, port)).toBe(true)
    // A rebinding attack arrives with the attacker's host name.
    expect(isAllowedRequest({ method: 'GET', host: `evil.example:${port}` }, port)).toBe(false)
    expect(isAllowedRequest({ method: 'GET' }, port)).toBe(false)
  })

  it('takes browser writes only from the Studio\'s own page, and local tools\' writes only with the Studio header', () => {
    const host = `127.0.0.1:${port}`
    expect(isAllowedRequest({ method: 'POST', host, origin: `http://${host}` }, port)).toBe(true)
    expect(isAllowedRequest({ method: 'POST', host, origin: 'https://evil.example' }, port)).toBe(false)
    expect(isAllowedRequest({ method: 'POST', host, origin: 'https://evil.example', studioHeader: '1' }, port)).toBe(false)
    expect(isAllowedRequest({ method: 'POST', host, studioHeader: '1' }, port)).toBe(true)
    expect(isAllowedRequest({ method: 'POST', host }, port)).toBe(false)
  })
})

describe('studio routes', () => {
  let dir: string
  let csvPath: string
  let handle: CompanionServerHandle
  let studio: Studio

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-studio-'))
    csvPath = path.join(dir, 'orders.csv')
    fs.writeFileSync(csvPath, 'region,mrr\nEMEA,10\nAPAC,5\nEMEA,7\n')
    const store = new DatasetStore()
    studio = new Studio(store, { history: new HistoryStore({ dir: path.join(dir, 'history') }), duck: new DuckDbRunner() })
    handle = await startCompanionServer({ store, studio, loadHtml: async () => '<html></html>' })
  })

  afterEach(async () => {
    await handle.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const post = async (route: string, body: unknown, headers: Record<string, string> = { [STUDIO_HEADER]: '1' }) => {
    const res = await fetch(`${handle.url}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
    return { status: res.status, body: await res.json() as Record<string, unknown> }
  }
  const snapshot = async () => (await fetch(`${handle.url}/api/studio`)).json() as Promise<StudioSnapshot>

  it('runs the user\'s SQL as their own step and makes it the active dataset', async () => {
    const sql = `SELECT region, sum(mrr) AS mrr FROM ${quoteLiteral(csvPath)} GROUP BY 1`
    const result = await post('/api/studio/query', { sql, name: 'By region' })
    expect(result).toMatchObject({ status: 200, body: { rows: 2 } })

    const state = await (await fetch(`${handle.url}/api/state`)).json() as { name: string }
    expect(state.name).toBe('By region')
    const { steps, history, loadedIds } = await snapshot()
    expect(steps.at(-1)).toMatchObject({ actor: 'user', tool: 'query', sql, editableSql: sql })
    expect(history[0].name).toBe('By region')
    expect(loadedIds).toContain(result.body.datasetId)

    expect((await post('/api/studio/query', { sql: 'DROP TABLE x' })).status).toBe(400)
  }, 30_000)

  it('sends notes only to an agent that can take them live', async () => {
    const refused = await post('/api/studio/note', { text: 'Use net revenue, not gross' })
    expect(refused.status).toBe(409)
    expect(refused.body.error).toContain('cannot receive messages from the Studio')

    const pushed: string[] = []
    studio.agent.connect({ name: 'pi', push: (_note, text) => pushed.push(text) > 0 })
    expect((await post('/api/studio/note', { text: 'Use net revenue, not gross' })).status).toBe(200)
    expect(pushed).toEqual(['Message from the user in TinyPivot Studio: Use net revenue, not gross'])
    expect((await post('/api/studio/note', { text: '   ' })).status).toBe(400)
  })

  it('refuses writes without the Studio header', async () => {
    studio.agent.connect({ name: 'pi', push: () => true })
    expect((await post('/api/studio/note', { text: 'hi' }, {})).status).toBe(403)
    expect((await snapshot()).steps).toEqual([])
  })

  it('re-checks a step on request', async () => {
    await post('/api/studio/query', { sql: `SELECT region, sum(mrr) AS mrr FROM ${quoteLiteral(csvPath)} GROUP BY 1` })
    const step = (await snapshot()).steps.at(-1)!
    const result = await post('/api/studio/verify', { stepId: step.id })
    expect(result).toMatchObject({ status: 200, body: { checks: [{ kind: 'rerun', ok: true }] } })
    expect((await post('/api/studio/verify', { stepId: 'nope' })).status).toBe(400)
  }, 30_000)

  it('refuses requests addressed to another host name', async () => {
    const status = await new Promise<number>((resolve, reject) => {
      http.get(`${handle.url}/api/studio`, { headers: { host: `evil.example:${handle.port}` } }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      }).on('error', reject)
    })
    expect(status).toBe(403)
  })

  it('streams the trace to open Studio tabs as steps happen', async () => {
    const controller = new AbortController()
    const res = await fetch(`${handle.url}/api/events`, { signal: controller.signal })
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    const readUntil = async (marker: string) => {
      while (!text.includes(marker)) {
        const { value, done } = await reader.read()
        if (done)
          break
        text += decoder.decode(value)
      }
    }
    await readUntil('event: studio')
    expect(handle.clientCount()).toBe(1)

    studio.agent.connect({ name: 'pi', push: () => true })
    studio.addNote('Check March')
    await readUntil('Check March')
    expect(text).toContain('"tool":"note"')
    controller.abort()
  })
})

describe('stopping the Studio server', () => {
  const start = (opts: { idleStopMs?: number, inactivityStopMs?: number, studio?: Studio } = {}) =>
    new Promise<{ handle: CompanionServerHandle, stopped: Promise<string> }>((resolve) => {
      let onStopped: (reason: string) => void = () => {}
      const stopped = new Promise<string>((done) => {
        onStopped = done
      })
      const store = opts.studio?.store ?? new DatasetStore()
      void startCompanionServer({
        store,
        studio: opts.studio,
        loadHtml: async () => '',
        idleStopMs: opts.idleStopMs ?? 0,
        inactivityStopMs: opts.inactivityStopMs ?? 0,
        onStopped,
      }).then(handle => resolve({ handle, stopped }))
    })

  it('closes when the user presses Stop, and stops taking requests', async () => {
    const { handle, stopped } = await start()
    const res = await fetch(`${handle.url}/api/studio/stop`, { method: 'POST', headers: { [STUDIO_HEADER]: '1' } })
    expect(res.status).toBe(200)
    expect(await stopped).toBe('stopped')
    await expect(fetch(`${handle.url}/api/state`)).rejects.toThrow()
  })

  it('ignores a Stop without the Studio header', async () => {
    const { handle } = await start()
    expect((await fetch(`${handle.url}/api/studio/stop`, { method: 'POST' })).status).toBe(403)
    expect((await fetch(`${handle.url}/api/state`)).ok).toBe(true)
    await handle.close()
  })

  it('closes a while after the last tab closes, but not before any tab has opened', async () => {
    const { handle, stopped } = await start({ idleStopMs: 60 })
    await new Promise(resolve => setTimeout(resolve, 120))
    expect((await fetch(`${handle.url}/api/state`)).ok).toBe(true)

    const controller = new AbortController()
    const tab = await fetch(`${handle.url}/api/events`, { signal: controller.signal })
    await tab.body!.getReader().read()
    controller.abort()
    expect(await stopped).toBe('idle')
  })

  it('stops on prolonged inactivity even while a browser tab stays open, sending an SSE stopped event first', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-inactivity-'))
    try {
      const store = new DatasetStore()
      const studio = new Studio(store, { history: new HistoryStore({ dir }), sessionId: 'sess-idle-test' })
      const { handle, stopped } = await start({ inactivityStopMs: 90, studio })

      const res = await fetch(`${handle.url}/api/events`)
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      let streamText = ''
      while (true) {
        const { value, done } = await reader.read()
        if (value)
          streamText += decoder.decode(value)
        if (done)
          break
      }

      expect(await stopped).toBe('inactive')
      expect(streamText).toContain('event: stopped')
      expect(streamText).toContain('"reason":"inactive"')
      expect(streamText).toContain('"sessionId":"sess-idle-test"')
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resets the inactivity timer when touchActivity() or HTTP requests occur', async () => {
    const { handle, stopped } = await start({ inactivityStopMs: 120 })
    let resolved = false
    void stopped.then(() => {
      resolved = true
    })

    await new Promise(resolve => setTimeout(resolve, 70))
    handle.touchActivity()
    await new Promise(resolve => setTimeout(resolve, 70))
    expect(resolved).toBe(false)
    expect((await fetch(`${handle.url}/api/state`)).ok).toBe(true)

    expect(await stopped).toBe('inactive')
  })

  it('rotates to a fresh isolated session while preserving the previous session on disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-rotate-'))
    try {
      const history = new HistoryStore({ dir, enabled: true })
      const store = new DatasetStore()
      const studio = new Studio(store, { history, sessionId: 'sess-first' })
      const ds = store.register({ id: 'sales_1', name: 'Q1 Sales', source: 'SELECT 1', rows: [{ a: 1 }] })
      studio.remember(ds, { kind: 'query', source: 'SELECT 1' })
      studio.recordDatasetStep(ds, { actor: 'agent', tool: 'query', ask: 'Show Q1 sales', sql: 'SELECT 1' })

      expect(studio.stepCount()).toBe(1)
      expect(store.listMetadata().map(d => d.id)).toContain('sales_1')

      const nextId = studio.rotateSession()
      expect(nextId).not.toBe('sess-first')
      expect(studio.sessionId).toBe(nextId)
      expect(studio.stepCount()).toBe(0)
      expect(store.listMetadata().map(d => d.id)).not.toContain('sales_1')

      // Previous session remains persisted on disk and discoverable in Sessions list
      expect(history.hasSession('sess-first')).toBe(true)
      expect(history.listSessions().map(s => s.id)).toContain('sess-first')
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('one theme everywhere', () => {
  it('follows the theme saved by any TinyPivot process, unless one is pinned for this process', async () => {
    const { DatasetStore: Store } = await import('../../packages/mcp/src/store')
    const here = new Store()
    const elsewhere = new Store()
    elsewhere.setVisualTheme('paper')
    expect(here.getVisualTheme()).toBe('paper')

    process.env.TINYPIVOT_THEME = 'crt-green'
    const pinned = new Store()
    delete process.env.TINYPIVOT_THEME
    expect(pinned.getVisualTheme()).toBe('crt-green')
    pinned.setVisualTheme('onebit')
    expect([pinned.getVisualTheme(), here.getVisualTheme()]).toEqual(['onebit', 'onebit'])
  })

  it('serves the page in the saved theme and repaints open tabs when it changes elsewhere', async () => {
    const signer = installTestLicenseKeypair()
    const store = new DatasetStore()
    store.setVisualTheme('paper')
    const handle = await startCompanionServer({ store, loadHtml: async () => '<html><head></head><body></body></html>', licenseKey: signer.signLicense('MCPP'), themeWatchMs: 50 })
    try {
      expect(await (await fetch(handle.url)).text()).toContain('<meta name="tinypivot-theme" content="paper">')

      const controller = new AbortController()
      const res = await fetch(`${handle.url}/api/events`, { signal: controller.signal })
      const reader = res.body!.getReader()
      new DatasetStore().setVisualTheme('greenbar')
      let text = ''
      while (!text.includes('"chartTheme":"greenbar"')) {
        const { value, done } = await reader.read()
        if (done)
          break
        text += new TextDecoder().decode(value)
      }
      expect(text).toContain('"chartTheme":"greenbar"')
      controller.abort()
    }
    finally {
      signer.restore()
      await handle.close()
    }
  }, 15_000)

  it('remembers the Studio layout across ephemeral localhost ports via POST /api/layout and HTML meta injection', async () => {
    const first = await startCompanionServer({
      store: new DatasetStore(),
      loadHtml: async () => '<html><head></head><body></body></html>',
    })
    try {
      const savedLayout = {
        rows: [['sql', 'visual'], ['data']],
        collapsed: { sql: false, visual: false, data: false, agent: false },
        agentDock: 'right',
        agentWidth: 440,
        agentOpen: false,
        customizeOpen: true,
        studioView: 'ide',
      }
      const saveRes = await fetch(`${first.url}/api/layout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tinypivot': '1' },
        body: JSON.stringify({ layout: savedLayout }),
      })
      expect(saveRes.status).toBe(200)
    }
    finally {
      await first.close()
    }

    // A brand-new Studio process on a different ephemeral port serves the saved layout in <head>
    const second = await startCompanionServer({
      store: new DatasetStore(),
      loadHtml: async () => '<html><head></head><body></body></html>',
    })
    try {
      const html = await (await fetch(second.url)).text()
      expect(html).toContain('<meta name="tinypivot-layout" content="')
      expect(html).toContain('&quot;agentWidth&quot;:440')
      expect(html).toContain('&quot;customizeOpen&quot;:true')

      // Resetting layout clears the saved preference cleanly
      const clearRes = await fetch(`${second.url}/api/layout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tinypivot': '1' },
        body: JSON.stringify({ layout: null }),
      })
      expect(clearRes.status).toBe(200)
      const clearedHtml = await (await fetch(second.url)).text()
      expect(clearedHtml).not.toContain('tinypivot-layout')
    }
    finally {
      await second.close()
    }
  })
})

describe('files dropped into the Studio', () => {
  it('saves them in the conversation\'s uploads folder and tells the agent where each one is', () => {
    const studio = new Studio(new DatasetStore())
    const csv = studio.saveFile('Q3 export (final).csv', Buffer.from('region,mrr\nEMEA,10\n'))
    const image = studio.saveFile('../../chart.png', Buffer.from([0x89, 0x50]))
    expect([csv.kind, image.kind]).toEqual(['data', 'image'])
    expect(image.name).toBe('chart.png')
    expect(fs.readFileSync(csv.path, 'utf8')).toContain('EMEA,10')
    expect(path.dirname(path.dirname(image.path))).toBe(path.dirname(path.dirname(csv.path)))

    const pushed: string[] = []
    studio.agent.connect({ name: 'pi', push: (_note, text) => pushed.push(text) > 0 })
    studio.addNote('Does this match?', { fileIds: [csv.id, image.id, 'file-unknown'] })
    expect(pushed[0]).toBe([
      'Message from the user in TinyPivot Studio: Does this match?',
      `Attached data file: ${csv.path} (load it with load_file).`,
      `Attached image: ${image.path} (open it to see what the user means).`,
    ].join('\n'))
    expect(studio.recentSteps().at(-1)?.view).toBe('with Q3 export (final).csv, chart.png')
  })

  it('takes an upload over HTTP only with the Studio header, and refers to it by id', async () => {
    const studio = new Studio(new DatasetStore())
    const handle = await startCompanionServer({ store: studio.store, studio, loadHtml: async () => '' })
    try {
      const upload = (headers: Record<string, string>) => fetch(`${handle.url}/api/studio/upload`, { method: 'POST', headers: { 'x-file-name': encodeURIComponent('orders.csv'), ...headers }, body: 'a,b\n1,2\n' })
      expect((await upload({})).status).toBe(403)
      const res = await upload({ [STUDIO_HEADER]: '1' })
      const { file } = await res.json() as { file: { id: string, path: string, kind: string } }
      expect(file.kind).toBe('data')
      expect(fs.readFileSync(file.path, 'utf8')).toBe('a,b\n1,2\n')
    }
    finally {
      await handle.close()
    }
  })
})

describe('links that belong to one conversation', () => {
  it('serves its own conversation, forwards another\'s to the server that has it, and says when one has stopped', async () => {
    const mine = new Studio(new DatasetStore())
    const theirs = new Studio(new DatasetStore())
    const a = await startCompanionServer({ store: mine.store, studio: mine, loadHtml: async () => '<html><head></head><body>studio</body></html>' })
    const b = await startCompanionServer({ store: theirs.store, studio: theirs, loadHtml: async () => '<html><head></head><body>studio</body></html>' })
    try {
      expect(a.link).toBe(`${a.url}/s/${mine.sessionId}`)
      expect((await fetch(a.link)).status).toBe(200)

      const forwarded = await fetch(`${a.url}/s/${theirs.sessionId}`, { redirect: 'manual' })
      expect(forwarded.status).toBe(302)
      expect(forwarded.headers.get('location')).toBe(b.link)

      await b.close()
      const stopped = await fetch(`${a.url}/s/${theirs.sessionId}`, { redirect: 'manual' })
      expect(stopped.status).toBe(410)
      expect(await stopped.text()).toContain('This TinyPivot Studio has stopped')
    }
    finally {
      await a.close()
      await b.close()
    }
  })
})

describe('studio one-time release-updates opt-in', () => {
  it('exposes showUpdatesPrompt until dismissed or subscribed via Studio endpoints', async () => {
    const tmpCfg = fs.mkdtempSync(path.join(os.tmpdir(), 'tinypivot-studio-updates-'))
    const prevXdg = process.env.XDG_CONFIG_HOME
    process.env.XDG_CONFIG_HOME = tmpCfg

    const store = new DatasetStore()
    const studio = new Studio(store)
    const handle = await startCompanionServer({ store, studio, loadHtml: async () => '' })
    try {
      const before = await (await fetch(`${handle.url}/api/state`)).json() as { showUpdatesPrompt?: boolean }
      expect(before.showUpdatesPrompt).toBe(true)

      // Rejects invalid email
      const bad = await fetch(`${handle.url}/api/updates/subscribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [STUDIO_HEADER]: '1' },
        body: JSON.stringify({ email: 'not-an-email' }),
      })
      expect(bad.status).toBe(400)

      // Dismissing sets updatesPrompted=true permanently
      const dismissed = await fetch(`${handle.url}/api/updates/dismiss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [STUDIO_HEADER]: '1' },
        body: '{}',
      })
      expect(dismissed.status).toBe(200)

      const after = await (await fetch(`${handle.url}/api/state`)).json() as { showUpdatesPrompt?: boolean }
      expect(after.showUpdatesPrompt).toBe(false)
    }
    finally {
      await handle.close()
      if (prevXdg === undefined)
        delete process.env.XDG_CONFIG_HOME
      else
        process.env.XDG_CONFIG_HOME = prevXdg
      fs.rmSync(tmpCfg, { recursive: true, force: true })
    }
  })
})

describe('studio SQL connector routing (Save & Run against connected warehouses)', () => {
  it('routes Save & Run on chart/load steps with warehouse FQDNs to the connected Snowflake connector and explains clearly when unconnected', async () => {
    const sfSql = `WITH dupixent_volume_by_state AS (
      SELECT coalesce(hcp_state_abr, 'Unknown') AS state, count(*) AS claims
      FROM DA_US_PHARMA_GTN_PROD.GTN_PROD_MA_SBOX.E2EGTN_DUPIXENT_FACT_RX_CLAIMS
      WHERE claim_date BETWEEN '2025-10-01' AND '2026-10-30'
      GROUP BY 1
    )
    SELECT * FROM dupixent_volume_by_state ORDER BY claims DESC`

    // 1) With Snowflake connector registered: Save & Run on a configure_chart or load_data step runs against Snowflake!
    const store = new DatasetStore()
    const studio = new Studio(store)
    const executedOnSnowflake: string[] = []
    studio.registerRerun('query_snowflake', async (sql) => {
      executedOnSnowflake.push(sql)
      return [
        { state: 'CA', claims: 14200 },
        { state: 'TX', claims: 11800 },
      ]
    }, { label: 'Snowflake', dialect: 'snowflake' })

    expect(studio.snapshot().connectors).toEqual([
      { id: 'duckdb', label: 'DuckDB', dialect: 'duckdb' },
      { id: 'query_snowflake', label: 'Snowflake', dialect: 'snowflake' },
    ])

    const ds = store.register({ id: 'dupixent_state', name: 'Dupixent by state', source: 'load_data', rows: [{ state: 'CA', claims: 14000 }] })
    const step = studio.recordDatasetStep(ds, { actor: 'agent', tool: 'configure_chart', sql: sfSql })

    const handle = await startCompanionServer({ store, studio, loadHtml: async () => '' })
    try {
      const updated = await fetch(`${handle.url}/api/studio/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [STUDIO_HEADER]: '1' },
        body: JSON.stringify({ sessionId: studio.sessionId, sql: sfSql, updateStepId: step.id }),
      })
      expect(updated.status).toBe(200)
      const body = await updated.json() as { rows: number, updated: boolean, connectorId: string, connectorLabel: string }
      expect(body).toMatchObject({ rows: 2, updated: true, connectorId: 'query_snowflake', connectorLabel: 'Snowflake' })
      expect(executedOnSnowflake).toHaveLength(1)

      // Fresh "New step" warehouse CTE also routes to Snowflake automatically!
      const fresh = await fetch(`${handle.url}/api/studio/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [STUDIO_HEADER]: '1' },
        body: JSON.stringify({ sessionId: studio.sessionId, sql: sfSql, name: 'Fresh SF cut' }),
      })
      expect(fresh.status).toBe(200)
      const freshBody = await fresh.json() as { rows: number, connectorId: string, connectorLabel: string }
      expect(freshBody).toMatchObject({ rows: 2, connectorId: 'query_snowflake', connectorLabel: 'Snowflake' })
      expect(executedOnSnowflake).toHaveLength(2)
    }
    finally {
      await handle.close()
    }

    // 2) Without any warehouse connector configured: returns clear actionable message instead of DuckDB Catalog Error
    const disconnectedStore = new DatasetStore()
    const disconnectedStudio = new Studio(disconnectedStore)
    await expect(disconnectedStudio.runQuery({ sql: sfSql, actor: 'user' }))
      .rejects
      .toThrow(/DA_US_PHARMA_GTN_PROD\.GTN_PROD_MA_SBOX\.E2EGTN_DUPIXENT_FACT_RX_CLAIMS.*no warehouse connector is configured/i)
  })

  it('keeps getStepDataset read-only (never mutating active store) and honors extended theme + captured SVG in HTML export', async () => {
    const store = new DatasetStore()
    const historyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-export-'))
    const studio = new Studio(store, { history: new HistoryStore(historyDir) })
    try {
      const ds1 = store.register({ id: 'sales', name: 'Old Pull', source: 'sql', rows: [{ region: 'West', rev: 100 }] })
      studio.remember(ds1, { kind: 'query', source: 'SELECT region, rev FROM old_t' })
      const step1 = studio.recordDatasetStep(ds1, { actor: 'agent', tool: 'query', sql: 'SELECT region, rev FROM old_t' })

      const ds2 = store.register({ id: 'sales', name: 'New Pull', source: 'sql', rows: [{ region: 'East', rev: 999 }] })
      studio.remember(ds2, { kind: 'query', source: 'SELECT region, rev FROM new_t' })
      const step2 = studio.recordDatasetStep(ds2, {
        actor: 'agent',
        tool: 'query',
        sql: 'SELECT region, rev FROM new_t',
        transforms: [{ label: 'Python forecast', language: 'python', summary: 'TimesFM 4Q forecast', code: 'import pandas as pd\n# forecast' }],
      })

      // Reading step1 returns its exact old snapshot without mutating live store (which stays on ds2)
      const got1 = await studio.getStepDataset(step1.id)
      expect(got1.dataset.rows).toEqual([{ region: 'West', rev: 100 }])
      expect(store.get('sales')?.rows).toEqual([{ region: 'East', rev: 999 }])

      // Transform metadata propagates cleanly on Studio snapshot
      const snap = studio.snapshot()
      expect(snap.steps.find(s => s.id === step2.id)?.transforms?.[0]).toMatchObject({ label: 'Python forecast', language: 'python' })

      // POST /api/studio/export-html embeds captured SVG, honors extended theme, and sends Cache-Control: no-store
      const handle = await startCompanionServer({ store, studio, loadHtml: async () => '' })
      try {
        const res = await fetch(`${handle.url}/api/studio/export-html`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [STUDIO_HEADER]: '1' },
          body: JSON.stringify({
            sessionId: studio.sessionId,
            theme: 'alpine-milk',
            capturedSvgs: { [step2.id]: '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>' },
          }),
        })
        expect(res.status).toBe(200)
        expect(res.headers.get('cache-control')).toContain('no-store')
        const html = await res.text()
        expect(html).toContain('<svg viewBox="0 0 10 10">')
        expect(html).toContain('999')
      }
      finally {
        await handle.close()
      }
    }
    finally {
      fs.rmSync(historyDir, { recursive: true, force: true })
    }
  })
})
