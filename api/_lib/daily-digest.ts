/**
 * Daily TinyPivot usage & growth digest (Neon Postgres -> Resend email).
 *
 * Designed for comfortable reading on a phone screen: single-column layout,
 * concise lock-screen subject line, and strict separation of external humans
 * vs. local dev/benchmark traffic and automated MCP crawlers.
 */

import { getSqlClient } from './telemetry-store.js'

export interface McpSummary {
  uniqueAnons: number
  activeAnons: number
  initOnlyAnons: number
  proAnons: number
  events: number
  inits: number
  starts: number
  toolCalls: number
  toolErrors: number
  gateHits: number
}

export interface NpmPackageDigest {
  pkg: string
  shortName: string
  latestDay: string | null
  latestDownloads: number
  latestIsPublishWindow: boolean
  curWkdayAvg: number | null
  prevWkdayAvg: number | null
  raw30d: number
}

export interface GithubRepoDigest {
  repo: string
  stars: number
  starDelta: number
  forks: number
  day: string | null
}

export interface ExternalUserActivity {
  anonPrefix: string
  client: string
  os: string
  country: string
  tier: string
  events: number
  toolCalls: number
}

export interface DailyNpmInstallPoint {
  day: string
  react: number
  vue: number
  isPublishWindow: boolean
}

export interface DailyMcpInstallPoint {
  day: string
  active: number
  startedOnly: number
  initOnly: number
}

export interface DailyDigestData {
  generatedAt: string
  mcp24h: McpSummary
  mcp7d: McpSummary
  crawlerHits24h: number
  subscribers?: { activeTotal: number, new24h: number }
  ownActivity24h?: ExternalUserActivity[]
  recentExternalUsers24h: ExternalUserActivity[]
  npmDaily14d?: DailyNpmInstallPoint[]
  mcpDaily14d?: DailyMcpInstallPoint[]
  topTools7d: Array<{ tool: string, calls: number, errors: number }>
  topGates7d: Array<{ feature: string, anons: number, hits: number }>
  topErrors7d: Array<{ errorCode: string, tool: string, hits: number }>
  npm: NpmPackageDigest[]
  github: GithubRepoDigest[]
}

const SHORT_NAMES: Record<string, string> = {
  '@smallwebco/tinypivot-react': 'react',
  '@smallwebco/tinypivot-core': 'core',
  '@smallwebco/tinypivot-vue': 'vue',
  '@smallwebco/tinypivot-server': 'server',
  '@smallwebco/tinypivot-mcp': 'mcp',
}

function parseExcludedAnons(raw = process.env.REPORT_EXCLUDE_ANONS): string[] {
  if (!raw)
    return []
  return raw.split(',').map(s => s.trim()).filter(Boolean)
}

function esc(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function fmtPctDelta(cur: number | null, prev: number | null): string {
  if (cur === null || prev === null || prev <= 0)
    return ''
  const pct = Math.round(((cur - prev) / prev) * 100)
  return pct >= 0 ? `+${pct}%` : `${pct}%`
}

export async function queryDailyDigest(options: {
  databaseUrl?: string
  excludedAnons?: string[]
  now?: Date
} = {}): Promise<DailyDigestData> {
  const sql = getSqlClient(options.databaseUrl)
  if (!sql)
    throw new Error('DATABASE_URL is not configured')

  const excluded = options.excludedAnons ?? parseExcludedAnons()
  const now = options.now ?? new Date()

  const queryMcpWindow = async (hours: number): Promise<McpSummary> => {
    const [row] = await sql`
      WITH filtered AS (
        SELECT anon_id, event, tier, outcome
        FROM telemetry_events
        WHERE ts >= now() - (${hours}::int * INTERVAL '1 hour')
          AND NOT (COALESCE(anon_id, '') = ANY(${excluded}::text[]))
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND COALESCE(client, '') NOT LIKE '%-probe'
          AND COALESCE(client, '') NOT LIKE 'mcpwatch%'
      ),
      per_anon AS (
        SELECT
          anon_id,
          BOOL_OR(event = 'tool_call') AS has_tool,
          BOOL_OR(event = 'server_start') AS has_start,
          BOOL_OR(event = 'init') AS has_init,
          BOOL_OR(tier = 'pro') AS is_pro
        FROM filtered
        WHERE anon_id IS NOT NULL
        GROUP BY anon_id
      )
      SELECT
        (SELECT COUNT(*)::int FROM per_anon) AS unique_anons,
        (SELECT COUNT(*) FILTER (WHERE has_tool)::int FROM per_anon) AS active_anons,
        (SELECT COUNT(*) FILTER (WHERE has_init AND NOT has_tool AND NOT has_start)::int FROM per_anon) AS init_only_anons,
        (SELECT COUNT(*) FILTER (WHERE is_pro)::int FROM per_anon) AS pro_anons,
        COUNT(*)::int AS events,
        COUNT(*) FILTER (WHERE event = 'init')::int AS inits,
        COUNT(*) FILTER (WHERE event = 'server_start')::int AS starts,
        COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tool_calls,
        COUNT(*) FILTER (WHERE event = 'tool_call' AND outcome = 'error')::int AS tool_errors,
        COUNT(*) FILTER (WHERE event = 'gate_hit')::int AS gate_hits
      FROM filtered
    ` as Array<Record<string, number>>
    return {
      uniqueAnons: row?.unique_anons ?? 0,
      activeAnons: row?.active_anons ?? 0,
      initOnlyAnons: row?.init_only_anons ?? 0,
      proAnons: row?.pro_anons ?? 0,
      events: row?.events ?? 0,
      inits: row?.inits ?? 0,
      starts: row?.starts ?? 0,
      toolCalls: row?.tool_calls ?? 0,
      toolErrors: row?.tool_errors ?? 0,
      gateHits: row?.gate_hits ?? 0,
    }
  }

  const [mcp24h, mcp7d, crawlerRow, recentUsers, topTools, topGates, topErrors, npmTrend, npmLatest, ghRows, subRow, ownUsers, npmDailyRows, mcpDailyRows] = await Promise.all([
    queryMcpWindow(24),
    queryMcpWindow(168),
    sql`
      SELECT COUNT(*)::int AS hits
      FROM telemetry_events
      WHERE ts >= now() - INTERVAL '24 hours'
        AND (COALESCE(client, '') LIKE '%-probe' OR COALESCE(client, '') LIKE 'mcpwatch%')
    `,
    sql`
      SELECT
        left(COALESCE(anon_id, 'unknown'), 8) AS anon_prefix,
        COALESCE(MAX(client), '(unknown)') AS client,
        COALESCE(MAX(os), '?') AS os,
        COALESCE(MAX(country), '?') AS country,
        COALESCE(MAX(tier), 'free') AS tier,
        COUNT(*)::int AS events,
        COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tool_calls
      FROM telemetry_events
      WHERE ts >= now() - INTERVAL '24 hours'
        AND NOT (COALESCE(anon_id, '') = ANY(${excluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND COALESCE(client, '') NOT LIKE '%-probe'
        AND COALESCE(client, '') NOT LIKE 'mcpwatch%'
      GROUP BY 1
      ORDER BY tool_calls DESC, events DESC
      LIMIT 10
    `,
    sql`
      SELECT
        tool,
        COUNT(*)::int AS calls,
        COUNT(*) FILTER (WHERE outcome = 'error')::int AS errors
      FROM telemetry_events
      WHERE ts >= now() - INTERVAL '7 days'
        AND event = 'tool_call'
        AND tool IS NOT NULL
        AND NOT (COALESCE(anon_id, '') = ANY(${excluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND COALESCE(client, '') NOT LIKE '%-probe'
        AND COALESCE(client, '') NOT LIKE 'mcpwatch%'
      GROUP BY 1
      ORDER BY calls DESC
      LIMIT 8
    `,
    sql`
      SELECT
        COALESCE(feature, '(unknown)') AS feature,
        COUNT(DISTINCT anon_id)::int AS anons,
        COUNT(*)::int AS hits
      FROM telemetry_events
      WHERE ts >= now() - INTERVAL '7 days'
        AND event = 'gate_hit'
        AND NOT (COALESCE(anon_id, '') = ANY(${excluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND COALESCE(client, '') NOT LIKE '%-probe'
        AND COALESCE(client, '') NOT LIKE 'mcpwatch%'
      GROUP BY 1
      ORDER BY hits DESC
      LIMIT 8
    `,
    sql`
      SELECT
        error_code,
        COALESCE(tool, '(none)') AS tool,
        COUNT(*)::int AS hits
      FROM telemetry_events
      WHERE ts >= now() - INTERVAL '7 days'
        AND error_code IS NOT NULL
        AND NOT (COALESCE(anon_id, '') = ANY(${excluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND COALESCE(client, '') NOT LIKE '%-probe'
        AND COALESCE(client, '') NOT LIKE 'mcpwatch%'
      GROUP BY 1, 2
      ORDER BY hits DESC
      LIMIT 8
    `,
    sql`
      SELECT
        metric,
        ROUND(AVG(value) FILTER (
          WHERE day >= CURRENT_DATE - 30
            AND EXTRACT(ISODOW FROM day) < 6
            AND COALESCE((meta->>'isPublishWindow')::boolean, false) = false
            AND value > 0
        ), 1)::float AS cur_wkday_avg,
        ROUND(AVG(value) FILTER (
          WHERE day >= CURRENT_DATE - 60 AND day < CURRENT_DATE - 30
            AND EXTRACT(ISODOW FROM day) < 6
            AND COALESCE((meta->>'isPublishWindow')::boolean, false) = false
            AND value > 0
        ), 1)::float AS prev_wkday_avg,
        COALESCE(SUM(value) FILTER (WHERE day >= CURRENT_DATE - 30), 0)::int AS raw_30d
      FROM growth_daily
      WHERE source = 'npm'
      GROUP BY metric
    `,
    sql`
      SELECT DISTINCT ON (metric)
        metric,
        to_char(day, 'YYYY-MM-DD') AS day,
        value,
        COALESCE((meta->>'isPublishWindow')::boolean, false) AS is_publish_window
      FROM growth_daily
      WHERE source = 'npm' AND value > 0
      ORDER BY metric, day DESC
    `,
    sql`
      WITH ranked AS (
        SELECT
          metric,
          to_char(day, 'YYYY-MM-DD') AS day,
          value,
          COALESCE((meta->>'forks')::int, 0) AS forks,
          ROW_NUMBER() OVER (PARTITION BY metric ORDER BY day DESC) AS rn
        FROM growth_daily
        WHERE source = 'github'
      )
      SELECT
        cur.metric,
        cur.day,
        cur.value AS stars,
        cur.forks,
        COALESCE(cur.value - prev.value, 0)::int AS star_delta
      FROM ranked cur
      LEFT JOIN ranked prev ON prev.metric = cur.metric AND prev.rn = 2
      WHERE cur.rn = 1
      ORDER BY cur.metric
    `,
    sql`
      SELECT
        COUNT(*) FILTER (WHERE unsubscribed_at IS NULL)::int AS active_total,
        COUNT(*) FILTER (WHERE unsubscribed_at IS NULL AND subscribed_at >= now() - INTERVAL '24 hours')::int AS new_24h
      FROM update_subscribers
    `.catch(() => [{ active_total: 0, new_24h: 0 }]),
    excluded.length > 0
      ? sql`
          SELECT
            LEFT(COALESCE(anon_id, 'unknown'), 8) AS anon_prefix,
            COALESCE(MAX(client), 'unknown') AS client,
            COALESCE(MAX(os), '?') AS os,
            COALESCE(MAX(country), '?') AS country,
            COALESCE(MAX(tier), 'free') AS tier,
            COUNT(*)::int AS events,
            COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tool_calls
          FROM telemetry_events
          WHERE ts >= now() - INTERVAL '24 hours'
            AND COALESCE(anon_id, '') = ANY(${excluded}::text[])
            AND COALESCE(client, '') NOT LIKE '%-local'
            AND COALESCE(client, '') NOT LIKE '%-probe'
            AND COALESCE(client, '') NOT LIKE 'mcpwatch%'
          GROUP BY anon_id
          ORDER BY tool_calls DESC, events DESC
          LIMIT 8
        `
      : Promise.resolve([]),
    sql`
      SELECT
        to_char(day, 'YYYY-MM-DD') AS day,
        COALESCE(SUM(value) FILTER (WHERE metric = '@smallwebco/tinypivot-react'), 0)::int AS react,
        COALESCE(SUM(value) FILTER (WHERE metric = '@smallwebco/tinypivot-vue'), 0)::int AS vue,
        COALESCE(BOOL_OR(COALESCE((meta->>'isPublishWindow')::boolean, false)) FILTER (WHERE metric IN ('@smallwebco/tinypivot-react', '@smallwebco/tinypivot-vue')), false) AS is_publish_window
      FROM growth_daily
      WHERE source = 'npm'
        AND day >= CURRENT_DATE - 14
        AND day < CURRENT_DATE
      GROUP BY day
      ORDER BY day ASC
    `,
    sql`
      WITH per_day_anon AS (
        SELECT
          date_trunc('day', ts AT TIME ZONE 'UTC')::date AS day,
          anon_id,
          BOOL_OR(event = 'tool_call') AS has_tool,
          BOOL_OR(event = 'server_start') AS has_start,
          BOOL_OR(event = 'init') AS has_init
        FROM telemetry_events
        WHERE ts >= now() - INTERVAL '14 days'
          AND anon_id IS NOT NULL
          AND NOT (COALESCE(anon_id, '') = ANY(${excluded}::text[]))
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND COALESCE(client, '') NOT LIKE '%-probe'
          AND COALESCE(client, '') NOT LIKE 'mcpwatch%'
        GROUP BY 1, 2
      )
      SELECT
        to_char(day, 'YYYY-MM-DD') AS day,
        COUNT(*) FILTER (WHERE has_tool)::int AS active,
        COUNT(*) FILTER (WHERE has_start AND NOT has_tool)::int AS started_only,
        COUNT(*) FILTER (WHERE has_init AND NOT has_tool AND NOT has_start)::int AS init_only
      FROM per_day_anon
      GROUP BY 1
      ORDER BY 1 ASC
    `,
  ])

  const latestMap = new Map<string, { day: string, value: number, isPublishWindow: boolean }>()
  for (const r of npmLatest as Array<Record<string, unknown>>) {
    latestMap.set(String(r.metric), {
      day: String(r.day),
      value: Number(r.value ?? 0),
      isPublishWindow: Boolean(r.is_publish_window),
    })
  }

  const order = [
    '@smallwebco/tinypivot-react',
    '@smallwebco/tinypivot-vue',
    '@smallwebco/tinypivot-core',
    '@smallwebco/tinypivot-server',
    '@smallwebco/tinypivot-mcp',
  ]

  const trendMap = new Map<string, Record<string, unknown>>()
  for (const r of npmTrend as Array<Record<string, unknown>>)
    trendMap.set(String(r.metric), r)

  const npm: NpmPackageDigest[] = order
    .filter(pkg => trendMap.has(pkg) || latestMap.has(pkg))
    .map((pkg) => {
      const t = trendMap.get(pkg)
      const l = latestMap.get(pkg)
      return {
        pkg,
        shortName: SHORT_NAMES[pkg] ?? pkg,
        latestDay: l?.day ?? null,
        latestDownloads: l?.value ?? 0,
        latestIsPublishWindow: l?.isPublishWindow ?? false,
        curWkdayAvg: t?.cur_wkday_avg != null ? Number(t.cur_wkday_avg) : null,
        prevWkdayAvg: t?.prev_wkday_avg != null ? Number(t.prev_wkday_avg) : null,
        raw30d: Number(t?.raw_30d ?? 0),
      }
    })

  const subStats = (subRow as Array<Record<string, unknown>>)[0]
  const subscribers = {
    activeTotal: Number(subStats?.active_total ?? 0),
    new24h: Number(subStats?.new_24h ?? 0),
  }

  const mapUserRows = (rows: unknown): ExternalUserActivity[] =>
    (rows as Array<Record<string, unknown>>).map(r => ({
      anonPrefix: String(r.anon_prefix),
      client: String(r.client),
      os: String(r.os),
      country: String(r.country),
      tier: String(r.tier),
      events: Number(r.events ?? 0),
      toolCalls: Number(r.tool_calls ?? 0),
    }))

  return {
    generatedAt: now.toISOString(),
    mcp24h,
    mcp7d,
    crawlerHits24h: Number((crawlerRow as Array<Record<string, unknown>>)[0]?.hits ?? 0),
    subscribers,
    ownActivity24h: mapUserRows(ownUsers),
    recentExternalUsers24h: mapUserRows(recentUsers),
    npmDaily14d: (npmDailyRows as Array<Record<string, unknown>>).map(r => ({
      day: String(r.day),
      react: Number(r.react ?? 0),
      vue: Number(r.vue ?? 0),
      isPublishWindow: Boolean(r.is_publish_window),
    })),
    mcpDaily14d: (mcpDailyRows as Array<Record<string, unknown>>).map(r => ({
      day: String(r.day),
      active: Number(r.active ?? 0),
      startedOnly: Number(r.started_only ?? 0),
      initOnly: Number(r.init_only ?? 0),
    })),
    topTools7d: (topTools as Array<Record<string, unknown>>).map(r => ({
      tool: String(r.tool),
      calls: Number(r.calls ?? 0),
      errors: Number(r.errors ?? 0),
    })),
    topGates7d: (topGates as Array<Record<string, unknown>>).map(r => ({
      feature: String(r.feature),
      anons: Number(r.anons ?? 0),
      hits: Number(r.hits ?? 0),
    })),
    topErrors7d: (topErrors as Array<Record<string, unknown>>).map(r => ({
      errorCode: String(r.error_code),
      tool: String(r.tool),
      hits: Number(r.hits ?? 0),
    })),
    npm,
    github: (ghRows as Array<Record<string, unknown>>).map(r => ({
      repo: String(r.metric),
      stars: Number(r.stars ?? 0),
      starDelta: Number(r.star_delta ?? 0),
      forks: Number(r.forks ?? 0),
      day: r.day ? String(r.day) : null,
    })),
  }
}

function fmtCompactCount(n: number): string {
  if (n >= 1000)
    return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  return String(n)
}

/**
 * Email-safe vertical bar chart (pure HTML table — Gmail strips inline <svg>).
 * Publish-window spikes are capped at the clean-day scale and shaded amber so
 * organic daily installs remain readable.
 */
function renderNpmInstallsChartHtml(points: DailyNpmInstallPoint[]): string {
  if (points.length === 0)
    return ''

  const cleanTotals = points
    .filter(p => !p.isPublishWindow)
    .map(p => p.react + p.vue)
  const scaleMax = Math.max(1, ...(cleanTotals.length > 0 ? cleanTotals : points.map(p => p.react + p.vue)))
  const chartHeight = 76
  const colPct = (100 / points.length).toFixed(2)

  const bars = points.map((p) => {
    const total = p.react + p.vue
    const capped = Math.min(total, scaleMax)
    const barPx = total > 0 ? Math.max(4, Math.round((capped / scaleMax) * chartHeight)) : 1
    const color = p.isPublishWindow ? '#c99a3a' : (total > 0 ? '#1d7a4f' : '#e6e0d4')
    const label = total > 0 ? `${fmtCompactCount(total)}${p.isPublishWindow ? '*' : ''}` : ''
    const dayShort = p.day.slice(5)
    return `
      <td width="${colPct}%" valign="bottom" style="padding:0 2px;text-align:center;vertical-align:bottom;">
        <div style="font-size:9px;line-height:1.1;color:${p.isPublishWindow ? '#8a6318' : '#5e584e'};font-family:ui-monospace,Menlo,monospace;margin-bottom:3px;">${esc(label)}</div>
        <div style="height:${barPx}px;background:${color};border-radius:2px 2px 0 0;margin:0 auto;max-width:22px;"></div>
        <div style="font-size:8.5px;line-height:1.2;color:#777064;font-family:ui-monospace,Menlo,monospace;margin-top:4px;white-space:nowrap;">${esc(dayShort)}</div>
      </td>
    `
  }).join('')

  return `
    <div style="margin-top:14px;padding-top:10px;border-top:1px solid #eee9df;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#524d44;margin-bottom:8px;">Daily UI Installs (React + Vue, Last ${points.length}d)</div>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;">
        <tr>${bars}</tr>
      </table>
      <div style="margin-top:6px;font-size:10.5px;color:#6d665a;">
        <span style="display:inline-block;width:8px;height:8px;background:#1d7a4f;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>Clean day
        &nbsp;&nbsp;
        <span style="display:inline-block;width:8px;height:8px;background:#c99a3a;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>* Publish-window mirror spike (capped at clean scale)
      </div>
    </div>
  `
}

function renderMcpInstallsChartHtml(points: DailyMcpInstallPoint[]): string {
  if (points.length === 0)
    return ''

  const totals = points.map(p => p.active + p.startedOnly + p.initOnly)
  const scaleMax = Math.max(1, ...totals)
  const chartHeight = 64
  const colPct = (100 / points.length).toFixed(2)

  const bars = points.map((p) => {
    const total = p.active + p.startedOnly + p.initOnly
    const segPx = (v: number) => (v > 0 ? Math.max(4, Math.round((v / scaleMax) * chartHeight)) : 0)
    const activePx = segPx(p.active)
    const startedPx = segPx(p.startedOnly)
    const initPx = segPx(p.initOnly)
    const stack = [
      initPx > 0 ? `<div style="height:${initPx}px;background:#cfc7b8;margin:0 auto;max-width:26px;"></div>` : '',
      startedPx > 0 ? `<div style="height:${startedPx}px;background:#2f7fa3;margin:0 auto;max-width:26px;"></div>` : '',
      activePx > 0 ? `<div style="height:${activePx}px;background:#1d7a4f;margin:0 auto;max-width:26px;"></div>` : '',
    ].filter(Boolean).join('') || `<div style="height:1px;background:#e6e0d4;margin:0 auto;max-width:26px;"></div>`
    const dayShort = p.day.slice(5)
    return `
      <td width="${colPct}%" valign="bottom" style="padding:0 3px;text-align:center;vertical-align:bottom;">
        <div style="font-size:10px;line-height:1.1;color:#1f1d1a;font-weight:700;font-family:ui-monospace,Menlo,monospace;margin-bottom:3px;">${total > 0 ? total : ''}</div>
        <div style="border-radius:2px 2px 0 0;overflow:hidden;max-width:26px;margin:0 auto;">${stack}</div>
        <div style="font-size:9px;line-height:1.2;color:#777064;font-family:ui-monospace,Menlo,monospace;margin-top:4px;white-space:nowrap;">${esc(dayShort)}</div>
      </td>
    `
  }).join('')

  return `
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid #eee9df;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#524d44;margin-bottom:8px;">External MCP Installs Over Time (Unique Devices / Day)</div>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;">
        <tr>${bars}</tr>
      </table>
      <div style="margin-top:6px;font-size:10.5px;color:#6d665a;">
        <span style="display:inline-block;width:8px;height:8px;background:#1d7a4f;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>Active (tools)
        &nbsp;&nbsp;
        <span style="display:inline-block;width:8px;height:8px;background:#2f7fa3;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>Started (no tools yet)
        &nbsp;&nbsp;
        <span style="display:inline-block;width:8px;height:8px;background:#cfc7b8;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>Init-only
      </div>
    </div>
  `
}

export function buildDailyDigestEmail(data: DailyDigestData): {
  subject: string
  html: string
  text: string
} {
  const react = data.npm.find(p => p.shortName === 'react')
  const mainRepo = data.github.find(g => g.repo === 'Small-Web-Co/tinypivot')
  const reactPct = react ? fmtPctDelta(react.curWkdayAvg, react.prevWkdayAvg) : ''
  const reactPart = react?.curWkdayAvg != null
    ? `React ${react.curWkdayAvg}/wkday${reactPct ? ` (${reactPct})` : ''}`
    : 'React —'
  const mcpPart = `${data.mcp24h.activeAnons} MCP active (24h)`
  const starPart = mainRepo
    ? `${mainRepo.stars}★${mainRepo.starDelta > 0 ? ` (+${mainRepo.starDelta})` : ''}`
    : ''

  const subject = `TinyPivot Daily: ${[reactPart, mcpPart, starPart].filter(Boolean).join(' · ')}`
  const dateLabel = data.generatedAt.slice(0, 10)

  const npmRowsHtml = data.npm.map((p) => {
    const delta = fmtPctDelta(p.curWkdayAvg, p.prevWkdayAvg)
    const wkdayStr = p.curWkdayAvg != null ? `${p.curWkdayAvg}/day` : '—'
    const deltaBadge = delta
      ? `<span style="color:${delta.startsWith('+') ? '#145a39' : '#8b3a2b'};font-weight:700;margin-left:4px;">${esc(delta)}</span>`
      : ''
    const latestTag = p.latestIsPublishWindow ? ' <span style="color:#8a6318;font-size:11px;">(pub)</span>' : ''
    return `
      <tr>
        <td style="padding:8px 6px;border-bottom:1px solid #eee9df;font-family:ui-monospace,Menlo,monospace;font-size:13px;font-weight:600;">${esc(p.shortName)}</td>
        <td style="padding:8px 6px;border-bottom:1px solid #eee9df;text-align:right;font-size:13px;">${p.latestDownloads.toLocaleString('en-US')}${latestTag}</td>
        <td style="padding:8px 6px;border-bottom:1px solid #eee9df;text-align:right;font-size:13px;">${esc(wkdayStr)}${deltaBadge}</td>
      </tr>
    `
  }).join('')

  const formatUserItem = (u: ExternalUserActivity) => `
    <li style="margin:0 0 6px;font-size:13px;color:#1f1d1a;">
      <code style="background:#f2eee6;padding:1px 5px;border-radius:4px;">${esc(u.anonPrefix)}</code>
      <strong>${esc(u.country)}</strong> · ${esc(u.os)} · ${esc(u.client)} · ${u.events} ev${u.toolCalls > 0 ? ` (<strong>${u.toolCalls} tools</strong>)` : ''}
    </li>
  `

  const activeUsers24h = data.recentExternalUsers24h.filter(u => u.toolCalls > 0)
  const passiveUsers24h = data.recentExternalUsers24h.filter(u => u.toolCalls === 0)

  const activeUsersHtml = activeUsers24h.length > 0
    ? `<ul style="margin:0;padding-left:18px;">${activeUsers24h.map(formatUserItem).join('')}</ul>`
    : `<p style="margin:0;font-size:13px;color:#6d665a;">No active external tool usage in the last 24h.</p>`

  const passiveUsersHtml = passiveUsers24h.length > 0
    ? `<div style="margin-top:10px;padding-top:8px;border-top:1px dashed #e6e0d4;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#777064;margin-bottom:4px;">Init-only / No Tool Calls (${passiveUsers24h.length})</div>
        <ul style="margin:0;padding-left:18px;color:#6d665a;">
          ${passiveUsers24h.map(u => `<li style="margin:0 0 3px;font-size:12px;color:#6d665a;"><code style="background:#f2eee6;padding:1px 4px;border-radius:3px;">${esc(u.anonPrefix)}</code> ${esc(u.country)} · ${esc(u.os)} · ${esc(u.client)} · ${u.events} ev</li>`).join('')}
        </ul>
      </div>`
    : ''

  const ownUsers24h = data.ownActivity24h ?? []
  const ownUsersHtml = ownUsers24h.length > 0
    ? `<div style="margin-top:10px;padding-top:8px;border-top:1px dashed #e6e0d4;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#777064;margin-bottom:4px;">Your Devices — Excluded From Totals (${ownUsers24h.length})</div>
        <ul style="margin:0;padding-left:18px;color:#6d665a;">
          ${ownUsers24h.map(u => `<li style="margin:0 0 3px;font-size:12px;color:#6d665a;"><code style="background:#f2eee6;padding:1px 4px;border-radius:3px;">${esc(u.anonPrefix)}</code> <span style="background:#e8eef6;color:#2b4c7e;padding:0 4px;border-radius:3px;font-size:10px;font-weight:700;text-transform:uppercase;">yours</span> ${esc(u.country)} · ${esc(u.os)} · ${esc(u.client)} · ${u.events} ev${u.toolCalls > 0 ? ` (${u.toolCalls} tools)` : ''}</li>`).join('')}
        </ul>
      </div>`
    : ''

  const toolsHtml = data.topTools7d.length > 0
    ? `<div style="margin-top:14px;">
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#524d44;margin-bottom:6px;">Top External Tools (7d)</div>
        <ul style="margin:0;padding-left:18px;">
          ${data.topTools7d.map(t => `<li style="margin:0 0 4px;font-size:13px;"><code>${esc(t.tool)}</code>: <strong>${t.calls}</strong>${t.errors > 0 ? ` <span style="color:#8b3a2b;">(${t.errors} err)</span>` : ''}</li>`).join('')}
        </ul>
      </div>`
    : ''

  const gatesHtml = data.topGates7d.length > 0
    ? `<div style="margin-top:14px;">
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#524d44;margin-bottom:6px;">Pro Gate Hits (7d)</div>
        <ul style="margin:0;padding-left:18px;">
          ${data.topGates7d.map(g => `<li style="margin:0 0 4px;font-size:13px;"><code>${esc(g.feature)}</code>: <strong>${g.hits}</strong> hits (${g.anons} users)</li>`).join('')}
        </ul>
      </div>`
    : ''

  const errorsHtml = data.topErrors7d.length > 0
    ? `<div style="margin-top:14px;">
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#8b3a2b;margin-bottom:6px;">External Errors (7d, enum-only)</div>
        <ul style="margin:0;padding-left:18px;">
          ${data.topErrors7d.map(e => `<li style="margin:0 0 4px;font-size:13px;"><code>${esc(e.errorCode)}</code> on <code>${esc(e.tool)}</code>: <strong>${e.hits}</strong></li>`).join('')}
        </ul>
      </div>`
    : ''

  const ghRowsHtml = data.github.map(g => `
    <li style="margin:0 0 4px;font-size:13px;">
      <strong>${esc(g.repo)}</strong>: ${g.stars}★${g.starDelta > 0 ? ` <span style="color:#145a39;font-weight:700;">(+${g.starDelta})</span>` : ''} · ${g.forks} forks
    </li>
  `).join('')

  const mcpChartHtml = renderMcpInstallsChartHtml(data.mcpDaily14d ?? [])
  const npmChartHtml = renderNpmInstallsChartHtml(data.npmDaily14d ?? [])

  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:16px;background:#faf8f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif;color:#1f1d1a;">
  <div style="max-width:560px;margin:0 auto;">
    <div style="border-bottom:2px solid #1f1d1a;padding-bottom:10px;margin-bottom:14px;">
      <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#1d7a4f;font-family:ui-monospace,Menlo,monospace;">TinyPivot Daily Digest · ${esc(dateLabel)}</div>
      <h1 style="margin:4px 0 0;font-size:22px;line-height:1.2;color:#141311;">Usage &amp; Growth Summary</h1>
    </div>

    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:14px;">
      <tr>
        <td width="50%" style="padding:0 5px 8px 0;">
          <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:10px 12px;">
            <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:#6d665a;font-weight:700;">MCP Active (24h / 7d)</div>
            <div style="font-size:20px;font-weight:800;color:#141311;margin:2px 0;">${data.mcp24h.activeAnons} <span style="font-size:13px;font-weight:600;color:#6d665a;">/ ${data.mcp7d.activeAnons} active</span></div>
            <div style="font-size:11px;color:#5e584e;">${data.mcp24h.toolCalls} tools · ${data.mcp24h.starts} start · ${data.mcp24h.initOnlyAnons} init-only</div>
          </div>
        </td>
        <td width="50%" style="padding:0 0 8px 5px;">
          <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:10px 12px;">
            <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:#6d665a;font-weight:700;">React Clean Wkday (30d)</div>
            <div style="font-size:20px;font-weight:800;color:#141311;margin:2px 0;">${react?.curWkdayAvg != null ? esc(react.curWkdayAvg) : '—'}<span style="font-size:13px;font-weight:600;color:#6d665a;">/day</span></div>
            <div style="font-size:11px;color:#145a39;font-weight:700;">${reactPct || 'steady'}${react?.prevWkdayAvg != null ? ` (prev ${react.prevWkdayAvg})` : ''}</div>
          </div>
        </td>
      </tr>
    </table>

    <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:12px 14px;margin-bottom:12px;">
      <div style="font-size:13px;font-weight:700;margin-bottom:8px;color:#141311;">External MCP Activity (Last 24h)</div>
      ${activeUsersHtml}
      ${passiveUsersHtml}
      ${ownUsersHtml}
      ${data.crawlerHits24h > 0 ? `<p style="margin:8px 0 0;font-size:11.5px;color:#6d665a;">Excluded ${data.crawlerHits24h} automated registry probe hit${data.crawlerHits24h === 1 ? '' : 's'} (e.g. mcpwatch-probe).</p>` : ''}
      ${mcpChartHtml}
      ${toolsHtml}
      ${gatesHtml}
      ${errorsHtml}
    </div>

    <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:12px 14px;margin-bottom:12px;">
      <div style="font-size:13px;font-weight:700;margin-bottom:8px;color:#141311;">npm Downloads (Clean 30d Wkday Avg)</div>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
        <thead>
          <tr>
            <th style="text-align:left;padding:6px;font-size:10.5px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">Package</th>
            <th style="text-align:right;padding:6px;font-size:10.5px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">Latest Day</th>
            <th style="text-align:right;padding:6px;font-size:10.5px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">30d Wkday</th>
          </tr>
        </thead>
        <tbody>${npmRowsHtml}</tbody>
      </table>
      ${npmChartHtml}
    </div>

    <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:12px 14px;margin-bottom:12px;">
      <div style="font-size:13px;font-weight:700;margin-bottom:6px;color:#141311;">GitHub</div>
      <ul style="margin:0;padding-left:18px;">${ghRowsHtml}</ul>
    </div>
${data.subscribers && (data.subscribers.activeTotal > 0 || data.subscribers.new24h > 0)
  ? `
    <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:12px 14px;margin-bottom:12px;">
      <div style="font-size:13px;font-weight:700;margin-bottom:4px;color:#141311;">Opt-in Update Subscribers</div>
      <div style="font-size:13px;color:#1f1d1a;"><strong>${data.subscribers.activeTotal}</strong> active${data.subscribers.new24h > 0 ? ` <span style="color:#145a39;font-weight:700;">(+${data.subscribers.new24h} in 24h)</span>` : ''}</div>
    </div>`
  : ''}

    <div style="font-size:11px;color:#777064;text-align:center;padding-top:6px;">
      TinyPivot Daily · tiny-pivot.com
    </div>
  </div>
</body>
</html>`

  const textLines = [
    `TinyPivot Daily Usage Summary (${dateLabel})`,
    '',
    `MCP Active (24h): ${data.mcp24h.activeAnons} active (${data.mcp24h.initOnlyAnons} init-only) | ${data.mcp24h.toolCalls} tools, ${data.mcp24h.starts} starts, ${data.mcp24h.inits} inits, ${data.mcp24h.gateHits} gates`,
    `MCP Active (7d):  ${data.mcp7d.activeAnons} active (${data.mcp7d.initOnlyAnons} init-only) | ${data.mcp7d.toolCalls} tools, ${data.mcp7d.gateHits} gates`,
    ...(data.crawlerHits24h > 0 ? [`Excluded crawlers (24h): ${data.crawlerHits24h}`] : []),
    ...(ownUsers24h.length > 0
      ? [`Your devices (24h, excluded from totals): ${ownUsers24h.map(u => `${u.anonPrefix} ${u.country}/${u.os} ${u.events}ev (${u.toolCalls} tools)`).join('; ')}`]
      : []),
    ...(data.subscribers && (data.subscribers.activeTotal > 0 || data.subscribers.new24h > 0)
      ? [`Update Subscribers: ${data.subscribers.activeTotal} active (+${data.subscribers.new24h} in 24h)`]
      : []),
    '',
    'npm (latest day / 30d clean weekday avg):',
    ...data.npm.map(p => `  - ${p.shortName}: ${p.latestDownloads}${p.latestIsPublishWindow ? ' (pub)' : ''} | ${p.curWkdayAvg ?? '-'}/wkday ${fmtPctDelta(p.curWkdayAvg, p.prevWkdayAvg)}`.trimEnd()),
    '',
    'GitHub:',
    ...data.github.map(g => `  - ${g.repo}: ${g.stars} stars (${g.starDelta >= 0 ? `+${g.starDelta}` : g.starDelta}), ${g.forks} forks`),
  ]

  return { subject, html, text: textLines.join('\n') }
}

export async function sendDailyDigestEmail(
  data: DailyDigestData,
  options: {
    to?: string
    apiKey?: string
    fetchImpl?: typeof fetch
  } = {},
): Promise<{ sent: boolean, reason?: string, subject: string, id?: string }> {
  const { subject, html, text } = buildDailyDigestEmail(data)
  const apiKey = options.apiKey ?? process.env.RESEND_API_KEY?.trim()
  const to = options.to ?? process.env.REPORT_EMAIL?.trim()

  if (!apiKey)
    return { sent: false, reason: 'RESEND_API_KEY not configured', subject }
  if (!to)
    return { sent: false, reason: 'REPORT_EMAIL not configured', subject }

  const doFetch = options.fetchImpl ?? fetch
  const res = await doFetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: 'TinyPivot <license@tiny-pivot.com>',
      reply_to: 'support@tiny-pivot.com',
      to,
      subject,
      html,
      text,
    }),
  })

  const body = await res.json().catch(() => ({})) as { id?: string, message?: string }
  if (!res.ok)
    return { sent: false, reason: body.message || `Resend HTTP ${res.status}`, subject }

  return { sent: true, subject, id: body.id }
}
