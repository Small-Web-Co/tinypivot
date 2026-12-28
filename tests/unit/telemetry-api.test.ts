// @vitest-environment node
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDailyDigestEmail, sendDailyDigestEmail } from '../../api/_lib/daily-digest'
import { buildPublishWindowMap, nextUtcDay } from '../../api/_lib/growth-snapshot'
import { AUTOMATED_HARNESS_CLIENT_PATTERNS, classifyScannerAnons, isAutomatedHarnessClient } from '../../api/_lib/scanner-filter'
import { parseTelemetryRecord, persistTelemetryEvent, resolveTelemetryTimestamp } from '../../api/_lib/telemetry-store'
import cronGrowthHandler from '../../api/cron/growth'
import handler from '../../api/telemetry'
import { filterAnalyticsEvent, isBlockedReferrer } from '../../demo/site/analytics'
import { startCompanionServer } from '../../packages/mcp/src/companion'
import { DatasetStore } from '../../packages/mcp/src/store'
import { classifyErrorCode, TELEMETRY_TIMEOUT_MS } from '../../packages/mcp/src/telemetry'

function mockRes() {
  const res = {
    statusCode: 0,
    jsonBody: undefined as unknown,
    ended: false,
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(body: unknown) {
      res.jsonBody = body
      return res
    },
    end() {
      res.ended = true
      return res
    },
  }
  return res
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('parseTelemetryRecord', () => {
  const fixedNow = new Date('2026-11-28T00:00:00.000Z')

  it('validates and sanitizes a tool_call payload with outcome, errorCode, and feature', () => {
    const rec = parseTelemetryRecord(
      {
        event: 'tool_call',
        tier: 'pro',
        tool: 'query_postgres; DROP TABLE--',
        rowBucket: '100-1k',
        client: 'claude-code',
        truncated: false,
        outcome: 'error',
        errorCode: 'warehouse_auth',
        feature: 'regression',
        version: '0.9.5',
        os: 'darwin',
        anonId: 'abc-123',
      },
      'US',
      fixedNow,
    )

    expect(rec).toEqual({
      event: 'tool_call',
      tier: 'pro',
      tool: 'query_postgres DROP TABLE--',
      rowBucket: '100-1k',
      client: 'claude-code',
      truncated: false,
      outcome: 'error',
      errorCode: 'warehouse_auth',
      feature: 'regression',
      version: '0.9.5',
      os: 'darwin',
      anonId: 'abc-123',
      country: 'US',
      ts: '2026-11-28T00:00:00.000Z',
    })
  })

  it('accepts gate_hit, init, and studio_open events and drops non-allowlisted error codes', () => {
    const gate = parseTelemetryRecord(
      {
        event: 'gate_hit',
        tier: 'free',
        tool: 'analyze',
        feature: 'analyze_pro',
        outcome: 'not-valid',
        errorCode: 'SELECT * FROM secret_table WHERE ssn = 123',
      },
      'DE',
      fixedNow,
    )
    expect(gate).toMatchObject({
      event: 'gate_hit',
      tier: 'free',
      tool: 'analyze',
      feature: 'analyze_pro',
      outcome: undefined,
      errorCode: undefined,
      country: 'DE',
    })

    const initEv = parseTelemetryRecord(
      { event: 'init', tier: 'free', outcome: 'ok', client: 'claude,cursor', feature: 'postgres,bigquery' },
      'US',
      fixedNow,
    )
    expect(initEv).toMatchObject({
      event: 'init',
      outcome: 'ok',
      client: 'claude,cursor',
      feature: 'postgres,bigquery',
    })

    const localEv = parseTelemetryRecord(
      {
        event: 'local_action',
        tier: 'pro',
        model: 'claude-opus-5.5',
        tokensSaved: 18_420.4,
        usdSaved: 0.0736816,
        outcome: 'ok',
      },
      'US',
      fixedNow,
    )
    expect(localEv).toMatchObject({
      event: 'local_action',
      tier: 'pro',
      model: 'claude-opus-5.5',
      tokensSaved: 18420,
      usdSaved: 0.073682,
      outcome: 'ok',
    })

    const bounded = parseTelemetryRecord(
      { event: 'tool_call', tier: 'free', tokensSaved: -5, usdSaved: 999_999 },
      undefined,
      fixedNow,
    )
    expect(bounded?.tokensSaved).toBeUndefined()
    expect(bounded?.usdSaved).toBe(10_000)
  })

  it('rejects unknown events and defaults unknown tier / drops unknown bucket', () => {
    expect(parseTelemetryRecord({ event: 'evil' }, undefined, fixedNow)).toBeNull()
    expect(parseTelemetryRecord(null, undefined, fixedNow)).toBeNull()

    const rec = parseTelemetryRecord(
      { event: 'server_start', tier: 'enterprise', rowBucket: '999k' },
      undefined,
      fixedNow,
    )
    expect(rec).toEqual({
      event: 'server_start',
      tier: 'free',
      tool: undefined,
      rowBucket: undefined,
      client: undefined,
      truncated: undefined,
      outcome: undefined,
      errorCode: undefined,
      feature: undefined,
      version: undefined,
      os: undefined,
      anonId: undefined,
      country: undefined,
      ts: '2026-11-28T00:00:00.000Z',
    })
  })

  it('preserves client timestamps within ±5 minutes and falls back to server time outside that window', () => {
    const clientTs = '2026-11-27T23:59:59.500Z'
    const rec = parseTelemetryRecord({ event: 'server_start', tier: 'free', ts: clientTs }, 'JP', fixedNow)
    expect(rec?.ts).toBe(clientTs)

    expect(resolveTelemetryTimestamp('2026-11-28T00:04:59.000Z', fixedNow)).toBe('2026-11-28T00:04:59.000Z')
    expect(resolveTelemetryTimestamp('2026-11-27T23:54:00.000Z', fixedNow)).toBe('2026-11-28T00:00:00.000Z')
    expect(resolveTelemetryTimestamp('2030-01-01T00:00:00.000Z', fixedNow)).toBe('2026-11-28T00:00:00.000Z')
    expect(resolveTelemetryTimestamp('not-a-date', fixedNow)).toBe('2026-11-28T00:00:00.000Z')
    expect(TELEMETRY_TIMEOUT_MS).toBeGreaterThanOrEqual(8_000)
  })
})

describe('companion telemetry events', () => {
  it('emits studio_open once per companion server and tags Studio local actions', async () => {
    const sent: Array<Record<string, unknown>> = []
    const realFetch = globalThis.fetch
    vi.stubEnv('TINYPIVOT_TELEMETRY', '1')
    vi.stubEnv('TINYPIVOT_TELEMETRY_URL', 'https://telemetry.test/api/telemetry')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url === 'https://telemetry.test/api/telemetry') {
        sent.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
        return new Response(null, { status: 204 })
      }
      return realFetch(input, init)
    })

    const store = new DatasetStore()
    const handle = await startCompanionServer({
      store,
      loadHtml: async () => '<html><head></head><body>ok</body></html>',
      idleStopMs: 0,
      inactivityStopMs: 0,
    })
    try {
      await realFetch(handle.url)
      await realFetch(handle.url)
      await realFetch(`${handle.url}/api/local-action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Origin': handle.url },
        body: JSON.stringify({}),
      })
    }
    finally {
      await handle.close()
    }

    const opens = sent.filter(e => e.event === 'studio_open')
    expect(opens).toHaveLength(1)
    expect(opens[0]).toMatchObject({ event: 'studio_open', feature: 'companion', outcome: 'ok', tier: 'free' })

    const locals = sent.filter(e => e.event === 'local_action')
    expect(locals).toHaveLength(1)
    expect(locals[0]).toMatchObject({ event: 'local_action', feature: 'studio', outcome: 'ok', tier: 'free' })
  })
})

describe('classifyErrorCode', () => {
  it('maps raw errors to fixed zero-PII categories without leaking message content', () => {
    expect(classifyErrorCode(Object.assign(new Error('/Users/alice/secret.csv missing'), { code: 'ENOENT' }))).toBe('file_not_found')
    expect(classifyErrorCode(new Error('Password authentication failed for user "admin"'))).toBe('warehouse_auth')
    expect(classifyErrorCode(new Error('Query timed out after 30000ms'))).toBe('warehouse_timeout')
    expect(classifyErrorCode(new Error('Parser Error: syntax error at or near "SELCT"'))).toBe('query_syntax')
    expect(classifyErrorCode(new Error('Failed to initialize DuckDB binary'))).toBe('duckdb_init')
    expect(classifyErrorCode(new Error('Invalid XLSX workbook header'))).toBe('file_parse')
    expect(classifyErrorCode(new Error('Unexpected private column foo_bar'), 'analyze_error')).toBe('analyze_error')
  })
})

describe('persistTelemetryEvent', () => {
  const sample = parseTelemetryRecord(
    { event: 'server_start', tier: 'free', client: 'cursor', anonId: 'user-1' },
    'CA',
    new Date('2026-11-28T00:00:00.000Z'),
  )!

  it('calls the injected writer and returns true', async () => {
    const insert = vi.fn(async () => {})
    const ok = await persistTelemetryEvent(sample, { insert })
    expect(ok).toBe(true)
    expect(insert).toHaveBeenCalledWith(sample)
  })

  it('returns false without throwing when no database URL is configured', async () => {
    vi.stubEnv('DATABASE_URL', '')
    vi.stubEnv('POSTGRES_URL', '')
    const ok = await persistTelemetryEvent(sample)
    expect(ok).toBe(false)
  })

  it('catches write errors without throwing', async () => {
    const onError = vi.fn()
    const ok = await persistTelemetryEvent(sample, {
      insert: async () => {
        throw new Error('connection refused')
      },
      onError,
    })
    expect(ok).toBe(false)
    expect(onError).toHaveBeenCalledOnce()
  })
})

describe('growth-snapshot helpers and cron auth', () => {
  it('marks publish day and next day in publishWindowDays and counts versions per day', () => {
    expect(nextUtcDay('2026-11-30')).toBe('2026-12-01')
    const { publishWindowDays, versionsByDay } = buildPublishWindowMap({
      'created': '2025-12-01T00:00:00.000Z',
      'modified': '2026-11-25T12:00:00.000Z',
      '1.4.0': '2026-11-25T01:00:00.000Z',
      '1.4.1': '2026-11-25T02:00:00.000Z',
    })
    expect(publishWindowDays.has('2026-11-25')).toBe(true)
    expect(publishWindowDays.has('2026-11-26')).toBe(true)
    expect(publishWindowDays.has('2026-11-24')).toBe(false)
    expect(versionsByDay.get('2026-11-25')).toBe(2)
  })

  it('rejects unauthorized requests to /api/cron/growth', async () => {
    vi.stubEnv('CRON_SECRET', 'super-secret-value')

    const resMethod = mockRes()
    await cronGrowthHandler({ method: 'DELETE', headers: {} } as unknown as VercelRequest, resMethod as unknown as VercelResponse)
    expect(resMethod.statusCode).toBe(405)

    const resUnauth = mockRes()
    await cronGrowthHandler({ method: 'GET', headers: { authorization: 'Bearer wrong' } } as unknown as VercelRequest, resUnauth as unknown as VercelResponse)
    expect(resUnauth.statusCode).toBe(401)
  })
})

describe('api/telemetry handler', () => {
  it('handles OPTIONS, rejects non-POST, rejects invalid events, and returns 204 on valid POST', async () => {
    vi.stubEnv('DATABASE_URL', '')
    vi.stubEnv('POSTGRES_URL', '')
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    const resOpt = mockRes()
    await handler({ method: 'OPTIONS', headers: {} } as unknown as VercelRequest, resOpt as unknown as VercelResponse)
    expect(resOpt.statusCode).toBe(204)

    const resGet = mockRes()
    await handler({ method: 'GET', headers: {} } as unknown as VercelRequest, resGet as unknown as VercelResponse)
    expect(resGet.statusCode).toBe(405)

    const resBad = mockRes()
    await handler(
      { method: 'POST', headers: {}, body: { event: 'bogus' } } as unknown as VercelRequest,
      resBad as unknown as VercelResponse,
    )
    expect(resBad.statusCode).toBe(400)

    const resOk = mockRes()
    await handler(
      {
        method: 'POST',
        headers: { 'x-vercel-ip-country': 'US' },
        body: { event: 'gate_hit', tier: 'free', tool: 'analyze', feature: 'analyze_pro', anonId: 'a1' },
      } as unknown as VercelRequest,
      resOk as unknown as VercelResponse,
    )
    expect(resOk.statusCode).toBe(204)
    expect(resOk.ended).toBe(true)
    expect(logSpy).toHaveBeenCalledWith('[tinypivot-telemetry]', expect.stringContaining('"event":"gate_hit"'))
  })
})

describe('vercel analytics referrer filter', () => {
  it('drops spoofed aocr.org referrer hits and allows normal traffic', () => {
    expect(isBlockedReferrer('https://www.aocr.org/')).toBe(true)
    expect(isBlockedReferrer('https://aocr.org/some-page')).toBe(true)
    expect(isBlockedReferrer('https://github.com/Small-Web-Co/tinypivot')).toBe(false)
    expect(isBlockedReferrer('')).toBe(false)
    expect(isBlockedReferrer('not-a-url')).toBe(false)

    const ev = { type: 'pageview', url: 'https://tiny-pivot.com/' }
    expect(filterAnalyticsEvent(ev, 'https://www.aocr.org/')).toBeNull()
    expect(filterAnalyticsEvent(ev, 'https://google.com/')).toEqual(ev)
  })
})

describe('classifyScannerAnons', () => {
  it('flags burst_init and multi-version Linux publish sandboxes without false positives on real users', () => {
    const classified = classifyScannerAnons([
      // JP burst scanner: 12 init events inside 0.5s
      { anonId: 'jp-burst-1', country: 'JP', os: 'linux', client: 'claude', version: '0.9.21', inits: 12, starts: 0, tools: 0, gates: 0, spanSecs: 0.5 },
      // DE ephemeral publish sandbox: 3+ distinct versions, 3+ distinct anons, all init-only on Linux
      { anonId: 'de-bot-1', country: 'DE', os: 'linux', client: 'claude,cursor,codex', version: '0.9.20', inits: 1, starts: 0, tools: 0, gates: 0, spanSecs: 0 },
      { anonId: 'de-bot-2', country: 'DE', os: 'linux', client: 'claude,cursor,codex', version: '0.9.21', inits: 1, starts: 0, tools: 0, gates: 0, spanSecs: 0 },
      { anonId: 'de-bot-3', country: 'DE', os: 'linux', client: 'claude,cursor,codex', version: '0.9.22', inits: 1, starts: 0, tools: 0, gates: 0, spanSecs: 0 },
      // Real German Linux developer with the SAME client triad who actually opens the server
      { anonId: 'de-real-human', country: 'DE', os: 'linux', client: 'claude,cursor,codex', version: '0.9.22', inits: 1, starts: 2, tools: 0, gates: 0, spanSecs: 120 },
      // Real Windows init-only user (single version, non-Linux)
      { anonId: 've-real-human', country: 'VE', os: 'win32', client: 'antigravity', version: '0.9.22', inits: 1, starts: 0, tools: 0, gates: 0, spanSecs: 0 },
      // Real Italian Linux user who opened pi
      { anonId: 'it-real-human', country: 'IT', os: 'linux', client: 'pi,opencode', version: '0.9.8', inits: 1, starts: 3, tools: 0, gates: 0, spanSecs: 900 },
      // Real US macOS user who ran a tool
      { anonId: 'us-real-human', country: 'US', os: 'darwin', client: 'claude-code', version: '0.9.8', inits: 0, starts: 1, tools: 4, gates: 0, spanSecs: 300 },
    ])

    expect(classified.get('jp-burst-1')).toBe('burst_init')
    expect(classified.get('de-bot-1')).toBe('publish_sandbox')
    expect(classified.get('de-bot-2')).toBe('publish_sandbox')
    expect(classified.get('de-bot-3')).toBe('publish_sandbox')
    expect(classified.has('de-real-human')).toBe(false)
    expect(classified.has('ve-real-human')).toBe(false)
    expect(classified.has('it-real-human')).toBe(false)
    expect(classified.has('us-real-human')).toBe(false)
  })

  it('classifies automated MCP directory harnesses and probes without matching real clients', () => {
    expect(AUTOMATED_HARNESS_CLIENT_PATTERNS).toEqual([
      '%-probe',
      'mcpwatch%',
      'testedmcp%',
      'toolmenu',
      'toolmenu-%',
    ])

    for (const bot of ['mcpwatch-probe', 'registry-probe', 'testedmcp-harness', 'TestedMCP', 'toolmenu', 'ToolMenu', 'toolmenu-cli']) {
      expect(isAutomatedHarnessClient(bot), bot).toBe(true)
    }

    for (const human of ['claude-code', 'opencode', 'pi', 'AstraAeon', 'antigravity-client', 'cursor', '', null, undefined]) {
      expect(isAutomatedHarnessClient(human), String(human)).toBe(false)
    }
  })
})

describe('daily usage digest email', () => {
  const sampleDigest = {
    generatedAt: '2026-11-28T12:00:00.000Z',
    mcp24h: { uniqueAnons: 2, activeAnons: 1, startedOnlyAnons: 0, initOnlyAnons: 1, proAnons: 0, events: 5, inits: 1, starts: 1, toolCalls: 3, toolErrors: 0, gateHits: 0 },
    mcp7d: { uniqueAnons: 3, activeAnons: 2, startedOnlyAnons: 0, initOnlyAnons: 1, proAnons: 1, events: 12, inits: 1, starts: 3, toolCalls: 8, toolErrors: 1, gateHits: 2 },
    crawlerHits24h: 1,
    scannerAnons24h: 23,
    scannerHits24h: 147,
    recentExternalUsers24h: [
      { anonPrefix: 'aa11bb22', client: 'claude-code', os: 'darwin', country: 'US', tier: 'free', events: 4, starts: 1, toolCalls: 3 },
      { anonPrefix: '281dd6bb', client: 'antigravity', os: 'win32', country: 'VE', tier: 'free', events: 1, starts: 0, toolCalls: 0 },
    ],
    topTools7d: [{ tool: 'query', calls: 4, errors: 1 }],
    topGates7d: [{ feature: 'analyze_pro', anons: 1, hits: 2 }],
    topErrors7d: [{ errorCode: 'query_syntax', tool: 'query', hits: 1 }],
    npm: [
      { pkg: '@smallwebco/tinypivot-react', shortName: 'react', latestDay: '2026-11-27', latestDownloads: 53, latestIsPublishWindow: false, curWkdayAvg: 90.9, prevWkdayAvg: 54.4, raw30d: 3347 },
    ],
    github: [
      { repo: 'Small-Web-Co/tinypivot', stars: 19, starDelta: 2, forks: 2, day: '2026-11-28' },
    ],
  }

  it('builds a concise mobile-friendly subject, HTML, and plain text summary in plain English', () => {
    const { subject, html, text } = buildDailyDigestEmail(sampleDigest)
    expect(subject).toBe('TinyPivot Daily: 2 MCP users (1 active) · React 90.9/day (+67%) · 19★ (+2)')
    expect(html).toContain('aa11bb22')
    expect(html).toContain('281dd6bb')
    expect(html).toContain('United States')
    expect(html).toContain('Venezuela')
    expect(html).toContain('macOS')
    expect(html).toContain('Windows')
    expect(html).toContain('3 tool calls')
    expect(html).toContain('ran init (agent not started yet)')
    expect(html).toContain('Ignored: 23 automated scanners (147 hits) · 1 registry probe.')
    expect(html).toContain('analyze_pro')
    expect(text).toContain('Real MCP Users (24h): 2 (1 active, 0 agent started only, 1 init-only) | 3 tool calls')
    expect(text).toContain('Ignored: 23 automated scanners (147 hits) · 1 registry probe.')
  })

  it('reports Studio opens and calls rejected for bad arguments', () => {
    const { html, text } = buildDailyDigestEmail({
      ...sampleDigest,
      mcp24h: { ...sampleDigest.mcp24h, studioOpens: 3, studioAnons: 1, rejectedCalls: 2 },
      mcp7d: { ...sampleDigest.mcp7d, studioOpens: 9, studioAnons: 4, rejectedCalls: 1 },
      recentExternalUsers24h: [
        { anonPrefix: 'aa11bb22', client: 'codex', os: 'darwin', country: 'US', tier: 'free', events: 4, starts: 1, studioOpens: 3, toolCalls: 2 },
      ],
      topErrors7d: [{ errorCode: 'invalid_input', tool: 'query', hits: 2 }],
    })
    expect(html).toContain('Studio opened 3 times by 1 person · 2 rejected calls')
    expect(html).toContain('7d: Studio opened 9 times by 4 people · 1 rejected call')
    expect(html).toContain('opened Studio 3 times')
    expect(html).toContain('(rejected: bad arguments)')
    expect(text).toContain('Studio & rejected calls (24h): Studio opened 3 times by 1 person · 2 rejected calls')
    expect(buildDailyDigestEmail(sampleDigest).text).toContain('Studio not opened · 0 rejected calls')
  })

  it('highlights real users who installed and opened TinyPivot even with 0 tool calls', () => {
    const { subject, html, text } = buildDailyDigestEmail({
      ...sampleDigest,
      mcp24h: { ...sampleDigest.mcp24h, uniqueAnons: 1, activeAnons: 0, startedOnlyAnons: 1, initOnlyAnons: 0, toolCalls: 0 },
      scannerAnons24h: 2,
      scannerHits24h: 13,
      recentExternalUsers24h: [
        { anonPrefix: 'cd54795f', client: 'pi', os: 'linux', country: 'IT', tier: 'free', events: 4, starts: 3, toolCalls: 0 },
      ],
      ownActivity24h: [
        { anonPrefix: '24f68755', client: 'pi', os: 'darwin', country: 'US', tier: 'pro', events: 12, starts: 4, toolCalls: 6 },
      ],
      mcpDaily14d: [
        { day: '2026-11-28', active: 0, startedOnly: 0, initOnly: 1 },
        { day: '2026-11-30', active: 0, startedOnly: 1, initOnly: 0 },
      ],
      mcpMau6m: [
        { month: '2026-10', active: 0, startedOnly: 0 },
        { month: '2026-11', active: 0, startedOnly: 2 },
      ],
      subscribers: {
        activeTotal: 1,
        new24h: 1,
        recent: [
          { email: 'early@example.com', country: 'IT', tier: 'free', source: 'mcp_init', day: '2026-11-30', isNew24h: true },
        ],
      },
      npmDaily14d: [
        { day: '2026-11-24', react: 110, vue: 13, isPublishWindow: false },
        { day: '2026-11-25', react: 1402, vue: 1288, isPublishWindow: true },
      ],
    })
    expect(subject).toBe('TinyPivot Daily: 1 MCP user (0 active) · React 90.9/day (+67%) · 19★ (+2)')
    expect(html).toContain('Italy')
    expect(html).toContain('installed, agent started 3 times (no tool calls yet)')
    expect(html).toContain('Your Devices — Not Counted Above (1)')
    expect(html).toContain('24f68755')
    expect(html).toContain('MCP Installs Over Time (Real Users / Day)')
    expect(html).toContain('Monthly MCP Users — MAU (Last 2 Months)')
    expect(html).toContain('early@example.com')
    expect(html).toContain('Daily UI Library Installs (React + Vue, Last 2 Days)')
    expect(html).toContain('2.7k*')
    expect(text).toContain('Italy (Linux, pi): installed, agent started 3 times [cd54795f]')
    expect(text).toContain('[NEW] early@example.com (Italy, free, 2026-11-30)')
    expect(text).toContain('Your devices (not counted above): United States/macOS (6 tool calls) [24f68755]')
  })

  it('renders returning vs new user badges, tenure, and weekly cohort retention snapshot', () => {
    const { html, text } = buildDailyDigestEmail({
      ...sampleDigest,
      generatedAt: '2026-12-17T12:00:00.000Z',
      mcp24h: { ...sampleDigest.mcp24h, uniqueAnons: 2, activeAnons: 1, startedOnlyAnons: 1, initOnlyAnons: 0, toolCalls: 17 },
      mcp7d: { ...sampleDigest.mcp7d, uniqueAnons: 9, activeAnons: 4, startedOnlyAnons: 4, initOnlyAnons: 1, toolCalls: 43 },
      recentExternalUsers24h: [
        { anonPrefix: '2c680c70', client: 'codex-mcp-client', os: 'win32', country: 'CN', tier: 'free', events: 96, starts: 79, toolCalls: 17, gateHits: 2, isReturning: true, daysSeen: 2, firstSeenDay: '2026-12-11' },
        { anonPrefix: 'bd84a650', client: 'pi', os: 'win32', country: 'US', tier: 'free', events: 1, starts: 1, toolCalls: 0, isReturning: true, daysSeen: 2, firstSeenDay: '2026-12-15' },
        { anonPrefix: 'abcd1234', client: 'claude-code', os: 'darwin', country: 'US', tier: 'free', events: 2, starts: 2, toolCalls: 0, isReturning: false, daysSeen: 1, firstSeenDay: '2026-12-17' },
      ],
      topGates7d: [
        { feature: 'audit_deep', anons: 1, hits: 2, hits24h: 1, lastDay: '2026-12-15' },
      ],
      mcpRetention: {
        totalUsers: 16,
        returningUsers: 6,
        activeUsers: 5,
        new24h: 1,
        returning24h: 1,
        new7d: 7,
        returning7d: 2,
        cohorts: [
          { cohortWeek: '2026-11-30', users: 6, activeUsers: 1, returnedMultiDay: 2, returnedW1: 2, returnedW2Plus: 1 },
          { cohortWeek: '2026-12-07', users: 6, activeUsers: 2, returnedMultiDay: 2, returnedW1: 1, returnedW2Plus: null },
          { cohortWeek: '2026-12-14', users: 3, activeUsers: 2, returnedMultiDay: 2, returnedW1: null, returnedW2Plus: null },
        ],
      },
    })

    expect(html).toContain('1 new · 1 returning (24h)')
    expect(html).toContain('>returning</span>')
    expect(html).toContain('>new</span>')
    expect(html).toContain('day 2 (since Dec 11)')
    expect(html).toContain('2 Pro prompts')
    expect(html).toContain('Deep Data Audit Teaser')
    expect(html).toContain('soft teaser')
    expect(html).toContain('Pro Guard flagged a real query trap')
    expect(html).toContain('last Dec 15')
    expect(html).toContain('agent started 1 time (no tool calls in 24h)')
    expect(html).toContain('Retention &amp; Weekly Cohorts')
    expect(html).toContain('<strong>16</strong> total users')
    expect(html).toContain('6 returning</strong> (38%, 2+ days)')
    expect(html).toContain('Nov 30')
    expect(html).toContain('(33%)')
    expect(html).toContain('(67%)')
    expect(html).toContain('>—<')

    expect(text).toContain('China (Windows, codex-mcp-client): 17 tool calls, 2 Pro prompts (returning, day 2, since Dec 11) [2c680c70]')
    expect(text).toContain('United States (Windows, pi): agent started 1 time (returning, day 2, since Dec 15) [bd84a650]')
    expect(text).toContain('United States (macOS, claude-code): installed, agent started 2 times (new) [abcd1234]')
    expect(text).toContain('Retention (all-time): 16 total users, 6 returning (38%, 2+ days), 5 active')
    expect(text).toContain('New vs Returning:     24h=1 new / 1 returning | 7d=7 new / 2 returning')
    expect(text).toContain('  - Nov 30: 6 (1 act) | 2+d=2 (33%) | W+1=2 (33%) | W+2+=1 (17%)')
    expect(text).toContain('  - Dec 14: 3 (2 act) | 2+d=2 (67%) | W+1=- | W+2+=-')
    expect(text).toContain('Pro Upgrade Prompts Triggered (7d):')
    expect(text).toContain('Deep Data Audit Teaser [audit_deep, soft teaser]: 2 times (1 user, last Dec 15)')
  })

  it('skips sending when unconfigured and posts to Resend when configured', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    vi.stubEnv('REPORT_EMAIL', '')
    const skipped = await sendDailyDigestEmail(sampleDigest)
    expect(skipped.sent).toBe(false)

    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 'email_123' }),
    })) as unknown as typeof fetch

    const sent = await sendDailyDigestEmail(sampleDigest, {
      apiKey: 're_test',
      to: 'brice@thesmallweb.co',
      fetchImpl,
    })
    expect(sent).toMatchObject({ sent: true, id: 'email_123' })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })
})
