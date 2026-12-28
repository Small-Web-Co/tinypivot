/**
 * Daily TinyPivot usage & growth digest (Neon Postgres -> Resend email).
 *
 * Designed for comfortable reading on a phone screen: single-column layout,
 * concise lock-screen subject line, and strict separation of external humans
 * vs. local dev/benchmark traffic and automated MCP crawlers.
 */

import { AUTOMATED_HARNESS_CLIENT_PATTERNS, queryScannerAnons } from './scanner-filter.js'
import { getSqlClient } from './telemetry-store.js'

export interface McpSummary {
  uniqueAnons: number
  activeAnons: number
  startedOnlyAnons?: number
  initOnlyAnons: number
  proAnons: number
  events: number
  inits: number
  starts: number
  toolCalls: number
  toolErrors: number
  gateHits: number
  /** Times someone opened the Studio page, and how many people that was. */
  studioOpens?: number
  studioAnons?: number
  /** Tool calls refused because the agent sent bad arguments. Counted in toolCalls and toolErrors too. */
  rejectedCalls?: number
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
  starts?: number
  studioOpens?: number
  toolCalls: number
  gateHits?: number
  isReturning?: boolean
  daysSeen?: number
  firstSeenDay?: string
}

export interface ProGateDigestEntry {
  feature: string
  anons: number
  hits: number
  hits24h?: number
  lastDay?: string
}

export interface WeeklyMcpCohortRow {
  cohortWeek: string
  users: number
  activeUsers: number
  returnedMultiDay: number
  returnedW1: number | null
  returnedW2Plus: number | null
}

export interface McpRetentionSnapshot {
  totalUsers: number
  returningUsers: number
  activeUsers: number
  new24h: number
  returning24h: number
  new7d: number
  returning7d: number
  cohorts: WeeklyMcpCohortRow[]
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

export interface MonthlyMcpMauPoint {
  month: string
  active: number
  startedOnly: number
}

export interface SubscriberDigestEntry {
  email: string
  country: string
  tier: string
  source: string
  day: string
  isNew24h: boolean
}

export interface DailyDigestData {
  generatedAt: string
  mcp24h: McpSummary
  mcp7d: McpSummary
  crawlerHits24h: number
  scannerAnons24h?: number
  scannerHits24h?: number
  subscribers?: {
    activeTotal: number
    new24h: number
    recent?: SubscriberDigestEntry[]
  }
  ownActivity24h?: ExternalUserActivity[]
  recentExternalUsers24h: ExternalUserActivity[]
  mcpRetention?: McpRetentionSnapshot
  npmDaily14d?: DailyNpmInstallPoint[]
  mcpDaily14d?: DailyMcpInstallPoint[]
  mcpMau6m?: MonthlyMcpMauPoint[]
  topTools7d: Array<{ tool: string, calls: number, errors: number }>
  topGates7d: ProGateDigestEntry[]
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

const regionNames = typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
  ? new Intl.DisplayNames(['en'], { type: 'region' })
  : null

function fmtCountry(code: string): string {
  const upper = code.trim().toUpperCase()
  if (/^[A-Z]{2}$/.test(upper) && regionNames) {
    try {
      return regionNames.of(upper) ?? upper
    }
    catch {}
  }
  return code
}

function fmtOs(os: string): string {
  const lower = os.trim().toLowerCase()
  if (lower === 'darwin')
    return 'macOS'
  if (lower === 'linux')
    return 'Linux'
  if (lower === 'win32')
    return 'Windows'
  return os
}

function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : pluralForm}`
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
  const { scannerAnonIds } = await queryScannerAnons(sql, excluded, 90)
  const realUserExcluded = [...excluded, ...scannerAnonIds]

  const queryMcpWindow = async (hours: number): Promise<McpSummary> => {
    const [row] = await sql`
      WITH filtered AS (
        SELECT anon_id, event, tier, outcome, error_code
        FROM telemetry_events
        WHERE ts >= now() - (${hours}::int * INTERVAL '1 hour')
          AND NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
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
        (SELECT COUNT(*) FILTER (WHERE has_start AND NOT has_tool)::int FROM per_anon) AS started_only_anons,
        (SELECT COUNT(*) FILTER (WHERE has_init AND NOT has_tool AND NOT has_start)::int FROM per_anon) AS init_only_anons,
        (SELECT COUNT(*) FILTER (WHERE is_pro)::int FROM per_anon) AS pro_anons,
        COUNT(*)::int AS events,
        COUNT(*) FILTER (WHERE event = 'init')::int AS inits,
        COUNT(*) FILTER (WHERE event = 'server_start')::int AS starts,
        COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tool_calls,
        COUNT(*) FILTER (WHERE event = 'tool_call' AND outcome = 'error')::int AS tool_errors,
        COUNT(*) FILTER (WHERE event = 'gate_hit')::int AS gate_hits,
        COUNT(*) FILTER (WHERE event = 'studio_open')::int AS studio_opens,
        COUNT(DISTINCT anon_id) FILTER (WHERE event = 'studio_open')::int AS studio_anons,
        COUNT(*) FILTER (WHERE event = 'tool_call' AND error_code = 'invalid_input')::int AS rejected_calls
      FROM filtered
    ` as Array<Record<string, number>>
    return {
      uniqueAnons: row?.unique_anons ?? 0,
      activeAnons: row?.active_anons ?? 0,
      startedOnlyAnons: row?.started_only_anons ?? 0,
      initOnlyAnons: row?.init_only_anons ?? 0,
      proAnons: row?.pro_anons ?? 0,
      events: row?.events ?? 0,
      inits: row?.inits ?? 0,
      starts: row?.starts ?? 0,
      toolCalls: row?.tool_calls ?? 0,
      toolErrors: row?.tool_errors ?? 0,
      gateHits: row?.gate_hits ?? 0,
      studioOpens: row?.studio_opens ?? 0,
      studioAnons: row?.studio_anons ?? 0,
      rejectedCalls: row?.rejected_calls ?? 0,
    }
  }

  const [mcp24h, mcp7d, crawlerRow, scanner24hRow, recentUsers, topTools, topGates, topErrors, npmTrend, npmLatest, ghRows, subRow, recentSubRows, ownUsers, npmDailyRows, mcpDailyRows, mcpMauRows, retentionSummaryRows, weeklyCohortRows] = await Promise.all([
    queryMcpWindow(24),
    queryMcpWindow(168),
    sql`
      SELECT COUNT(*)::int AS hits
      FROM telemetry_events
      WHERE ts >= now() - INTERVAL '24 hours'
        AND COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[])
    `,
    scannerAnonIds.length > 0
      ? sql`
          SELECT
            COUNT(DISTINCT anon_id)::int AS anons,
            COUNT(*)::int AS hits
          FROM telemetry_events
          WHERE ts >= now() - INTERVAL '24 hours'
            AND anon_id = ANY(${scannerAnonIds}::text[])
        `
      : Promise.resolve([{ anons: 0, hits: 0 }]),
    sql`
      WITH recent AS (
        SELECT
          anon_id,
          COALESCE(MAX(client), '(unknown)') AS client,
          COALESCE(MAX(os), '?') AS os,
          COALESCE(MAX(country), '?') AS country,
          COALESCE(MAX(tier), 'free') AS tier,
          COUNT(*)::int AS events,
          COUNT(*) FILTER (WHERE event = 'server_start')::int AS starts,
          COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tool_calls,
          COUNT(*) FILTER (WHERE event = 'gate_hit')::int AS gate_hits,
          COUNT(*) FILTER (WHERE event = 'studio_open')::int AS studio_opens
        FROM telemetry_events
        WHERE ts >= now() - INTERVAL '24 hours'
          AND NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
        GROUP BY anon_id
      ),
      history AS (
        SELECT
          anon_id,
          MIN(ts) AS first_ts,
          COUNT(DISTINCT date_trunc('day', ts AT TIME ZONE 'UTC'))::int AS days_seen
        FROM telemetry_events
        WHERE anon_id IN (SELECT anon_id FROM recent WHERE anon_id IS NOT NULL)
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
        GROUP BY anon_id
      )
      SELECT
        left(COALESCE(r.anon_id, 'unknown'), 8) AS anon_prefix,
        r.client,
        r.os,
        r.country,
        r.tier,
        r.events,
        r.starts,
        r.tool_calls,
        r.gate_hits,
        r.studio_opens,
        COALESCE(h.first_ts < now() - INTERVAL '24 hours', false) AS is_returning,
        COALESCE(h.days_seen, 1)::int AS days_seen,
        to_char(h.first_ts AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS first_seen_day
      FROM recent r
      LEFT JOIN history h ON h.anon_id = r.anon_id
      ORDER BY r.tool_calls DESC, r.starts DESC, r.events DESC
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
        AND NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      GROUP BY 1
      ORDER BY calls DESC
      LIMIT 8
    `,
    sql`
      SELECT
        COALESCE(feature, '(unknown)') AS feature,
        COUNT(DISTINCT anon_id)::int AS anons,
        COUNT(*)::int AS hits,
        COUNT(*) FILTER (WHERE ts >= now() - INTERVAL '24 hours')::int AS hits_24h,
        to_char(MAX(ts) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS last_day
      FROM telemetry_events
      WHERE ts >= now() - INTERVAL '7 days'
        AND event = 'gate_hit'
        AND NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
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
        AND NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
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
    sql`
      SELECT
        email,
        COALESCE(country, '?') AS country,
        COALESCE(tier, 'free') AS tier,
        COALESCE(source, 'mcp_init') AS source,
        to_char(subscribed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
        (subscribed_at >= now() - INTERVAL '24 hours') AS is_new_24h
      FROM update_subscribers
      WHERE unsubscribed_at IS NULL
      ORDER BY subscribed_at DESC
      LIMIT 15
    `.catch(() => []),
    excluded.length > 0
      ? sql`
          SELECT
            LEFT(COALESCE(anon_id, 'unknown'), 8) AS anon_prefix,
            COALESCE(MAX(client), 'unknown') AS client,
            COALESCE(MAX(os), '?') AS os,
            COALESCE(MAX(country), '?') AS country,
            COALESCE(MAX(tier), 'free') AS tier,
            COUNT(*)::int AS events,
            COUNT(*) FILTER (WHERE event = 'server_start')::int AS starts,
            COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tool_calls
          FROM telemetry_events
          WHERE ts >= now() - INTERVAL '24 hours'
            AND COALESCE(anon_id, '') = ANY(${excluded}::text[])
            AND COALESCE(client, '') NOT LIKE '%-local'
            AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
          GROUP BY anon_id
          ORDER BY tool_calls DESC, starts DESC, events DESC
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
          AND NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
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
    sql`
      WITH months AS (
        SELECT generate_series(
          date_trunc('month', now() AT TIME ZONE 'UTC') - INTERVAL '5 months',
          date_trunc('month', now() AT TIME ZONE 'UTC'),
          INTERVAL '1 month'
        )::date AS month_start
      ),
      per_month_anon AS (
        SELECT
          date_trunc('month', ts AT TIME ZONE 'UTC')::date AS month_start,
          anon_id,
          BOOL_OR(event = 'tool_call') AS has_tool,
          BOOL_OR(event = 'server_start') AS has_start
        FROM telemetry_events
        WHERE ts >= date_trunc('month', now() AT TIME ZONE 'UTC') - INTERVAL '5 months'
          AND anon_id IS NOT NULL
          AND NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
        GROUP BY 1, 2
      )
      SELECT
        to_char(m.month_start, 'YYYY-MM') AS month,
        COUNT(p.anon_id) FILTER (WHERE p.has_tool)::int AS active,
        COUNT(p.anon_id) FILTER (WHERE p.has_start AND NOT p.has_tool)::int AS started_only
      FROM months m
      LEFT JOIN per_month_anon p ON p.month_start = m.month_start
      GROUP BY m.month_start
      ORDER BY m.month_start ASC
    `,
    sql`
      WITH real_events AS (
        SELECT
          anon_id,
          ts,
          event,
          date_trunc('day', ts AT TIME ZONE 'UTC')::date AS day
        FROM telemetry_events
        WHERE anon_id IS NOT NULL
          AND NOT (anon_id = ANY(${realUserExcluded}::text[]))
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ),
      per_user AS (
        SELECT
          anon_id,
          MIN(ts) AS first_ts,
          MAX(ts) AS last_ts,
          COUNT(DISTINCT day)::int AS days_seen,
          BOOL_OR(event = 'tool_call') AS ever_active,
          BOOL_OR(ts >= now() - INTERVAL '24 hours') AS seen_24h,
          BOOL_OR(ts >= now() - INTERVAL '7 days') AS seen_7d
        FROM real_events
        GROUP BY anon_id
      )
      SELECT
        COUNT(*)::int AS total_users,
        COUNT(*) FILTER (WHERE days_seen >= 2 AND (last_ts - first_ts) >= INTERVAL '1 hour')::int AS returning_users,
        COUNT(*) FILTER (WHERE ever_active)::int AS active_users,
        COUNT(*) FILTER (WHERE seen_24h AND first_ts >= now() - INTERVAL '24 hours')::int AS new_24h,
        COUNT(*) FILTER (WHERE seen_24h AND first_ts < now() - INTERVAL '24 hours')::int AS returning_24h,
        COUNT(*) FILTER (WHERE seen_7d AND first_ts >= now() - INTERVAL '7 days')::int AS new_7d,
        COUNT(*) FILTER (WHERE seen_7d AND first_ts < now() - INTERVAL '7 days')::int AS returning_7d
      FROM per_user
    `,
    sql`
      WITH real_events AS (
        SELECT
          anon_id,
          ts,
          event,
          date_trunc('day', ts AT TIME ZONE 'UTC')::date AS day,
          date_trunc('week', ts AT TIME ZONE 'UTC')::date AS wk
        FROM telemetry_events
        WHERE anon_id IS NOT NULL
          AND NOT (anon_id = ANY(${realUserExcluded}::text[]))
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ),
      annotated AS (
        SELECT
          anon_id,
          ts,
          event,
          day,
          wk,
          MIN(wk) OVER (PARTITION BY anon_id) AS cohort_wk
        FROM real_events
      ),
      per_user AS (
        SELECT
          anon_id,
          cohort_wk,
          MIN(ts) AS first_ts,
          MAX(ts) AS last_ts,
          COUNT(DISTINCT day)::int AS days_seen,
          BOOL_OR(event = 'tool_call') AS ever_active,
          BOOL_OR(wk = cohort_wk + 7) AS ret_w1,
          BOOL_OR(wk >= cohort_wk + 14) AS ret_w2plus
        FROM annotated
        GROUP BY anon_id, cohort_wk
      ),
      cohorts AS (
        SELECT
          cohort_wk,
          COUNT(*)::int AS users,
          COUNT(*) FILTER (WHERE ever_active)::int AS active_users,
          COUNT(*) FILTER (WHERE days_seen >= 2 AND (last_ts - first_ts) >= INTERVAL '1 hour')::int AS returned_multi_day,
          CASE
            WHEN cohort_wk + 7 <= date_trunc('week', now() AT TIME ZONE 'UTC')::date
              THEN COUNT(*) FILTER (WHERE ret_w1)::int
            ELSE NULL
          END AS returned_w1,
          CASE
            WHEN cohort_wk + 14 <= date_trunc('week', now() AT TIME ZONE 'UTC')::date
              THEN COUNT(*) FILTER (WHERE ret_w2plus)::int
            ELSE NULL
          END AS returned_w2plus
        FROM per_user
        GROUP BY cohort_wk
        ORDER BY cohort_wk DESC
        LIMIT 6
      )
      SELECT
        to_char(cohort_wk, 'YYYY-MM-DD') AS cohort_week,
        users,
        active_users,
        returned_multi_day,
        returned_w1,
        returned_w2plus
      FROM cohorts
      ORDER BY cohort_wk ASC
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
    recent: (recentSubRows as Array<Record<string, unknown>>).map(r => ({
      email: String(r.email),
      country: String(r.country),
      tier: String(r.tier),
      source: String(r.source),
      day: String(r.day),
      isNew24h: Boolean(r.is_new_24h),
    })),
  }

  const mapUserRows = (rows: unknown): ExternalUserActivity[] =>
    (rows as Array<Record<string, unknown>>).map(r => ({
      anonPrefix: String(r.anon_prefix),
      client: String(r.client),
      os: String(r.os),
      country: String(r.country),
      tier: String(r.tier),
      events: Number(r.events ?? 0),
      starts: Number(r.starts ?? 0),
      toolCalls: Number(r.tool_calls ?? 0),
      ...(r.gate_hits !== undefined ? { gateHits: Number(r.gate_hits) } : {}),
      ...(r.studio_opens !== undefined ? { studioOpens: Number(r.studio_opens) } : {}),
      ...(r.is_returning !== undefined ? { isReturning: Boolean(r.is_returning) } : {}),
      ...(r.days_seen !== undefined ? { daysSeen: Number(r.days_seen) } : {}),
      ...(r.first_seen_day ? { firstSeenDay: String(r.first_seen_day) } : {}),
    }))

  const retentionStats = (retentionSummaryRows as Array<Record<string, unknown>>)[0]
  const mcpRetention: McpRetentionSnapshot = {
    totalUsers: Number(retentionStats?.total_users ?? 0),
    returningUsers: Number(retentionStats?.returning_users ?? 0),
    activeUsers: Number(retentionStats?.active_users ?? 0),
    new24h: Number(retentionStats?.new_24h ?? 0),
    returning24h: Number(retentionStats?.returning_24h ?? 0),
    new7d: Number(retentionStats?.new_7d ?? 0),
    returning7d: Number(retentionStats?.returning_7d ?? 0),
    cohorts: (weeklyCohortRows as Array<Record<string, unknown>>).map(r => ({
      cohortWeek: String(r.cohort_week),
      users: Number(r.users ?? 0),
      activeUsers: Number(r.active_users ?? 0),
      returnedMultiDay: Number(r.returned_multi_day ?? 0),
      returnedW1: r.returned_w1 != null ? Number(r.returned_w1) : null,
      returnedW2Plus: r.returned_w2plus != null ? Number(r.returned_w2plus) : null,
    })),
  }

  const scanner24h = (scanner24hRow as Array<Record<string, unknown>>)[0]

  return {
    generatedAt: now.toISOString(),
    mcp24h,
    mcp7d,
    crawlerHits24h: Number((crawlerRow as Array<Record<string, unknown>>)[0]?.hits ?? 0),
    scannerAnons24h: Number(scanner24h?.anons ?? 0),
    scannerHits24h: Number(scanner24h?.hits ?? 0),
    subscribers,
    ownActivity24h: mapUserRows(ownUsers),
    recentExternalUsers24h: mapUserRows(recentUsers),
    mcpRetention,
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
    mcpMau6m: (mcpMauRows as Array<Record<string, unknown>>).map(r => ({
      month: String(r.month),
      active: Number(r.active ?? 0),
      startedOnly: Number(r.started_only ?? 0),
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
      hits24h: Number(r.hits_24h ?? 0),
      ...(r.last_day ? { lastDay: String(r.last_day) } : {}),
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
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#524d44;margin-bottom:8px;">Daily UI Library Installs (React + Vue, Last ${points.length} Days)</div>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;">
        <tr>${bars}</tr>
      </table>
      <div style="margin-top:6px;font-size:10.5px;color:#6d665a;">
        <span style="display:inline-block;width:8px;height:8px;background:#1d7a4f;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>Normal day
        &nbsp;&nbsp;
        <span style="display:inline-block;width:8px;height:8px;background:#c99a3a;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>* Release-day spike (npm mirrors)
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
      initPx > 0 ? `<div style="height:${initPx}px;background:#d4a853;margin:0 auto;max-width:26px;"></div>` : '',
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
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#524d44;margin-bottom:8px;">MCP Installs Over Time (Real Users / Day)</div>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;">
        <tr>${bars}</tr>
      </table>
      <div style="margin-top:6px;font-size:10.5px;color:#6d665a;">
        <span style="display:inline-block;width:8px;height:8px;background:#1d7a4f;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>Active (ran a tool)
        &nbsp;&nbsp;
        <span style="display:inline-block;width:8px;height:8px;background:#2f7fa3;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>Opened
        &nbsp;&nbsp;
        <span style="display:inline-block;width:8px;height:8px;background:#d4a853;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>Installed (init only)
      </div>
    </div>
  `
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function fmtMonthShort(ym: string): string {
  const m = Number.parseInt(ym.slice(5, 7), 10)
  return m >= 1 && m <= 12 ? MONTH_NAMES[m - 1] : ym
}

function fmtMonthDay(isoDay: string): string {
  const m = Number.parseInt(isoDay.slice(5, 7), 10)
  const d = Number.parseInt(isoDay.slice(8, 10), 10)
  if (m >= 1 && m <= 12 && Number.isFinite(d))
    return `${MONTH_NAMES[m - 1]} ${d}`
  return isoDay
}

function fmtPct(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0
}

function fmtCohortCellHtml(count: number | null, total: number): string {
  if (count === null)
    return '<span style="color:#b0a89b;">—</span>'
  if (count === 0)
    return '<span style="color:#8a8275;">0</span>'
  return `<strong style="color:#145a39;">${count}</strong> <span style="color:#6d665a;font-size:10.5px;">(${fmtPct(count, total)}%)</span>`
}

function fmtCohortCellText(count: number | null, total: number): string {
  if (count === null)
    return '-'
  if (count === 0)
    return '0'
  return `${count} (${fmtPct(count, total)}%)`
}

function renderMcpRetentionHtml(retention?: McpRetentionSnapshot): string {
  if (!retention || retention.totalUsers === 0)
    return ''

  const retPct = fmtPct(retention.returningUsers, retention.totalUsers)
  const cohortRowsHtml = retention.cohorts.map(c => `
    <tr>
      <td style="padding:6px 4px;border-bottom:1px solid #eee9df;font-family:ui-monospace,Menlo,monospace;font-size:11.5px;font-weight:600;color:#1f1d1a;white-space:nowrap;">${esc(fmtMonthDay(c.cohortWeek))}</td>
      <td style="padding:6px 4px;border-bottom:1px solid #eee9df;text-align:right;font-family:ui-monospace,Menlo,monospace;font-size:11.5px;color:#1f1d1a;white-space:nowrap;"><strong>${c.users}</strong> <span style="color:#6d665a;font-size:10.5px;">(${c.activeUsers})</span></td>
      <td style="padding:6px 4px;border-bottom:1px solid #eee9df;text-align:right;font-family:ui-monospace,Menlo,monospace;font-size:11.5px;white-space:nowrap;">${fmtCohortCellHtml(c.returnedMultiDay, c.users)}</td>
      <td style="padding:6px 4px;border-bottom:1px solid #eee9df;text-align:right;font-family:ui-monospace,Menlo,monospace;font-size:11.5px;white-space:nowrap;">${fmtCohortCellHtml(c.returnedW1, c.users)}</td>
      <td style="padding:6px 4px;border-bottom:1px solid #eee9df;text-align:right;font-family:ui-monospace,Menlo,monospace;font-size:11.5px;white-space:nowrap;">${fmtCohortCellHtml(c.returnedW2Plus, c.users)}</td>
    </tr>
  `).join('')

  const cohortTableHtml = cohortRowsHtml
    ? `
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:8px;">
        <thead>
          <tr>
            <th style="text-align:left;padding:5px 4px;font-size:10px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">Week</th>
            <th style="text-align:right;padding:5px 4px;font-size:10px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">New (Act)</th>
            <th style="text-align:right;padding:5px 4px;font-size:10px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">2+ Days</th>
            <th style="text-align:right;padding:5px 4px;font-size:10px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">W+1</th>
            <th style="text-align:right;padding:5px 4px;font-size:10px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">W+2+</th>
          </tr>
        </thead>
        <tbody>${cohortRowsHtml}</tbody>
      </table>
      <div style="margin-top:5px;font-size:10px;color:#777064;">2+ Days = came back on another day (≥1h span). W+1 / W+2+ = active again the next week / 2+ weeks later.</div>
    `
    : ''

  return `
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid #eee9df;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#524d44;margin-bottom:6px;">Retention &amp; Weekly Cohorts</div>
      <div style="font-size:12.5px;color:#1f1d1a;line-height:1.45;">
        <strong>${retention.totalUsers}</strong> total users · <strong style="color:#4f2f8c;">${retention.returningUsers} returning</strong> (${retPct}%, 2+ days) · ${retention.activeUsers} active
      </div>
      <div style="font-size:11.5px;color:#5e584e;margin-top:2px;">
        24h: <strong>${retention.new24h}</strong> new, <strong style="color:${retention.returning24h > 0 ? '#4f2f8c' : '#5e584e'};">${retention.returning24h}</strong> returning &nbsp;·&nbsp; 7d: <strong>${retention.new7d}</strong> new, <strong style="color:${retention.returning7d > 0 ? '#4f2f8c' : '#5e584e'};">${retention.returning7d}</strong> returning
      </div>
      ${cohortTableHtml}
    </div>
  `
}

function renderMcpRetentionText(retention?: McpRetentionSnapshot): string[] {
  if (!retention || retention.totalUsers === 0)
    return []

  const retPct = fmtPct(retention.returningUsers, retention.totalUsers)
  const lines = [
    `Retention (all-time): ${retention.totalUsers} total users, ${retention.returningUsers} returning (${retPct}%, 2+ days), ${retention.activeUsers} active`,
    `New vs Returning:     24h=${retention.new24h} new / ${retention.returning24h} returning | 7d=${retention.new7d} new / ${retention.returning7d} returning`,
  ]
  if (retention.cohorts.length > 0) {
    lines.push('Weekly Cohorts (Week | New (Act) | 2+ Days | W+1 | W+2+):')
    for (const c of retention.cohorts) {
      lines.push(`  - ${fmtMonthDay(c.cohortWeek)}: ${c.users} (${c.activeUsers} act) | 2+d=${fmtCohortCellText(c.returnedMultiDay, c.users)} | W+1=${fmtCohortCellText(c.returnedW1, c.users)} | W+2+=${fmtCohortCellText(c.returnedW2Plus, c.users)}`)
    }
  }
  return lines
}

interface ProGateDescription {
  label: string
  kind: 'soft teaser' | 'hard block'
  meaning: string
}

const PRO_GATE_META: Record<string, ProGateDescription> = {
  audit_deep: {
    label: 'Deep Data Audit Teaser',
    kind: 'soft teaser',
    meaning: 'Pro Guard flagged a real query trap (join fan-out, partial period, NULL drop, outlier, duplicate IDs, or mixed currency) on a Free query and showed the upgrade link.',
  },
  analyze_pro: {
    label: 'Pro Statistical Analysis',
    kind: 'hard block',
    meaning: 'Blocked a Pro-only analyze method (multivariate regression, right-censored cohorts, anomaly/change-point detection) and prompted to upgrade.',
  },
  theme: {
    label: 'Pro Visual Theme',
    kind: 'soft teaser',
    meaning: 'Requested a Pro chart or Studio theme on the Free tier.',
  },
  direct_warehouses: {
    label: 'Direct Warehouse Access',
    kind: 'hard block',
    meaning: 'Attempted a Pro-gated direct warehouse query or profile.',
  },
  white_label_export: {
    label: 'White-Label Export',
    kind: 'hard block',
    meaning: 'Requested a Pro white-label HTML or Excel export.',
  },
  claim_gate: {
    label: 'Claim Verification Gate',
    kind: 'soft teaser',
    meaning: 'Triggered Pro closed-loop claim verification.',
  },
  profile_relational: {
    label: 'Deep Relational Profiling',
    kind: 'soft teaser',
    meaning: 'Triggered Pro deep relational trap profiling.',
  },
  unlimited_reports: {
    label: 'Second Saved Report',
    kind: 'hard block',
    meaning: 'Tried to save another report on Free, which keeps one.',
  },
  recursive_memory: {
    label: 'Recursive Data Memory',
    kind: 'soft teaser',
    meaning: 'Triggered Pro cross-session data lesson recall.',
  },
}

function renderProGatesHtml(gates: ProGateDigestEntry[]): string {
  if (gates.length === 0)
    return ''

  const itemsHtml = gates.map((g) => {
    const meta = PRO_GATE_META[g.feature]
    const newBadge = g.hits24h && g.hits24h > 0
      ? '<span style="background:#f6ecd4;color:#8a6318;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:700;text-transform:uppercase;margin-right:5px;">24h</span>'
      : ''
    const kindTag = meta
      ? ` <span style="color:#6d665a;font-size:11px;">(${esc(meta.kind)})</span>`
      : ''
    const lastPart = g.lastDay ? `, last ${fmtMonthDay(g.lastDay)}` : ''
    const titleHtml = meta
      ? `${newBadge}<strong>${esc(meta.label)}</strong> <code>${esc(g.feature)}</code>${kindTag}`
      : `${newBadge}<code>${esc(g.feature)}</code>`
    const meaningHtml = meta
      ? `<div style="font-size:11.5px;color:#6d665a;margin-top:2px;line-height:1.35;">${esc(meta.meaning)}</div>`
      : ''
    return `
      <li style="margin:0 0 7px;font-size:13px;line-height:1.4;">
        ${titleHtml}: <strong>${plural(g.hits, 'time')}</strong> (${plural(g.anons, 'user')}${esc(lastPart)})
        ${meaningHtml}
      </li>
    `
  }).join('')

  return `
    <div style="margin-top:14px;">
      <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#8a6318;margin-bottom:6px;">Pro Upgrade Prompts Triggered (7d)</div>
      <ul style="margin:0;padding-left:18px;">${itemsHtml}</ul>
    </div>
  `
}

function renderProGatesText(gates: ProGateDigestEntry[]): string[] {
  if (gates.length === 0)
    return []

  const lines = ['Pro Upgrade Prompts Triggered (7d):']
  for (const g of gates) {
    const meta = PRO_GATE_META[g.feature]
    const lastPart = g.lastDay ? `, last ${fmtMonthDay(g.lastDay)}` : ''
    const label = meta ? `${meta.label} [${g.feature}, ${meta.kind}]` : g.feature
    lines.push(`  - ${label}: ${plural(g.hits, 'time')} (${plural(g.anons, 'user')}${lastPart})`)
    if (meta)
      lines.push(`    ${meta.meaning}`)
  }
  return lines
}

function formatUserTenureHtml(u: ExternalUserActivity): string {
  if (u.isReturning) {
    const dayPart = u.daysSeen && u.daysSeen >= 2 ? `day ${u.daysSeen}` : ''
    const sincePart = u.firstSeenDay ? `since ${fmtMonthDay(u.firstSeenDay)}` : ''
    const detail = dayPart && sincePart ? `${dayPart} (${sincePart})` : (dayPart || sincePart)
    return detail ? ` <span style="color:#4f2f8c;font-size:11.5px;">· ${esc(detail)}</span>` : ''
  }
  if (u.isReturning === false && u.daysSeen && u.daysSeen >= 2)
    return ` <span style="color:#6d665a;font-size:11.5px;">· ${u.daysSeen}d</span>`
  return ''
}

function formatUserRetentionTagText(u: ExternalUserActivity): string {
  if (u.isReturning === true) {
    const parts = ['returning']
    if (u.daysSeen && u.daysSeen >= 2)
      parts.push(`day ${u.daysSeen}`)
    if (u.firstSeenDay)
      parts.push(`since ${fmtMonthDay(u.firstSeenDay)}`)
    return ` (${parts.join(', ')})`
  }
  if (u.isReturning === false)
    return ' (new)'
  return ''
}

function renderMcpMauChartHtml(points: MonthlyMcpMauPoint[]): string {
  if (points.length === 0)
    return ''

  const totals = points.map(p => p.active + p.startedOnly)
  const scaleMax = Math.max(1, ...totals)
  const chartHeight = 64
  const colPct = (100 / points.length).toFixed(2)

  const bars = points.map((p) => {
    const total = p.active + p.startedOnly
    const segPx = (v: number) => (v > 0 ? Math.max(6, Math.round((v / scaleMax) * chartHeight)) : 0)
    const activePx = segPx(p.active)
    const startedPx = segPx(p.startedOnly)
    const stack = [
      startedPx > 0 ? `<div style="height:${startedPx}px;background:#2f7fa3;margin:0 auto;max-width:34px;"></div>` : '',
      activePx > 0 ? `<div style="height:${activePx}px;background:#1d7a4f;margin:0 auto;max-width:34px;"></div>` : '',
    ].filter(Boolean).join('') || `<div style="height:2px;background:#e6e0d4;margin:0 auto;max-width:34px;"></div>`
    const monthLabel = fmtMonthShort(p.month)
    return `
      <td width="${colPct}%" valign="bottom" style="padding:0 4px;text-align:center;vertical-align:bottom;">
        <div style="font-size:10.5px;line-height:1.1;color:${total > 0 ? '#1f1d1a' : '#a0988b'};font-weight:${total > 0 ? '700' : '400'};font-family:ui-monospace,Menlo,monospace;margin-bottom:3px;">${total}</div>
        <div style="border-radius:3px 3px 0 0;overflow:hidden;max-width:34px;margin:0 auto;">${stack}</div>
        <div style="font-size:9.5px;line-height:1.2;color:#777064;font-family:ui-monospace,Menlo,monospace;margin-top:4px;white-space:nowrap;">${esc(monthLabel)}</div>
      </td>
    `
  }).join('')

  return `
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid #eee9df;">
      <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#524d44;margin-bottom:8px;">Monthly MCP Users — MAU (Last ${points.length} Months)</div>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;">
        <tr>${bars}</tr>
      </table>
      <div style="margin-top:6px;font-size:10.5px;color:#6d665a;">
        <span style="display:inline-block;width:8px;height:8px;background:#1d7a4f;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>Active (ran a tool)
        &nbsp;&nbsp;
        <span style="display:inline-block;width:8px;height:8px;background:#2f7fa3;border-radius:2px;vertical-align:middle;margin-right:4px;"></span>Agent started, no tool calls
      </div>
    </div>
  `
}

function startedOnlyCount(m: McpSummary): number {
  return m.startedOnlyAnons ?? Math.max(0, m.uniqueAnons - m.activeAnons - m.initOnlyAnons)
}

/** Whether people look at the Studio, and whether agents are failing to call the tools. */
function studioAndRejected(m: McpSummary): string {
  const opens = m.studioOpens ?? 0
  const studio = opens > 0
    ? `Studio opened ${plural(opens, 'time')} by ${m.studioAnons === 1 ? '1 person' : `${m.studioAnons ?? 0} people`}`
    : 'Studio not opened'
  return `${studio} · ${plural(m.rejectedCalls ?? 0, 'rejected call')}`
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
    ? `React ${react.curWkdayAvg}/day${reactPct ? ` (${reactPct})` : ''}`
    : 'React —'

  const startedOnly24h = startedOnlyCount(data.mcp24h)
  const realUsers24h = data.mcp24h.activeAnons + startedOnly24h + data.mcp24h.initOnlyAnons
  const studioLine24h = studioAndRejected(data.mcp24h)
  const realUsers7d = data.mcp7d.activeAnons + startedOnlyCount(data.mcp7d) + data.mcp7d.initOnlyAnons

  const mcpPart = realUsers24h > 0
    ? `${plural(realUsers24h, 'MCP user')} (${data.mcp24h.activeAnons} active)`
    : '0 MCP users (24h)'
  const starPart = mainRepo
    ? `${mainRepo.stars}★${mainRepo.starDelta > 0 ? ` (+${mainRepo.starDelta})` : ''}`
    : ''

  const subject = `TinyPivot Daily: ${[mcpPart, reactPart, starPart].filter(Boolean).join(' · ')}`
  const dateLabel = data.generatedAt.slice(0, 10)

  const npmRowsHtml = data.npm.map((p) => {
    const delta = fmtPctDelta(p.curWkdayAvg, p.prevWkdayAvg)
    const wkdayStr = p.curWkdayAvg != null ? `${p.curWkdayAvg}/day` : '—'
    const deltaBadge = delta
      ? `<span style="color:${delta.startsWith('+') ? '#145a39' : '#8b3a2b'};font-weight:700;margin-left:4px;">${esc(delta)}</span>`
      : ''
    const latestTag = p.latestIsPublishWindow ? ' <span style="color:#8a6318;font-size:11px;">(release day)</span>' : ''
    return `
      <tr>
        <td style="padding:8px 6px;border-bottom:1px solid #eee9df;font-family:ui-monospace,Menlo,monospace;font-size:13px;font-weight:600;">${esc(p.shortName)}</td>
        <td style="padding:8px 6px;border-bottom:1px solid #eee9df;text-align:right;font-size:13px;">${p.latestDownloads.toLocaleString('en-US')}${latestTag}</td>
        <td style="padding:8px 6px;border-bottom:1px solid #eee9df;text-align:right;font-size:13px;">${esc(wkdayStr)}${deltaBadge}</td>
      </tr>
    `
  }).join('')

  const formatRealUser = (u: ExternalUserActivity) => {
    const isActive = u.toolCalls > 0
    const starts = u.starts ?? 0
    const badge = isActive
      ? '<span style="background:#dff3e8;color:#145a39;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;text-transform:uppercase;margin-right:5px;">active</span>'
      : starts > 0
        ? '<span style="background:#e2f0f7;color:#1e5d7a;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;text-transform:uppercase;margin-right:5px;">started</span>'
        : '<span style="background:#f6ecd4;color:#8a6318;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;text-transform:uppercase;margin-right:5px;">installed</span>'
    const retentionBadge = u.isReturning === true
      ? '<span style="background:#ece6f8;color:#4f2f8c;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;text-transform:uppercase;margin-right:6px;">returning</span>'
      : u.isReturning === false
        ? '<span style="background:#f0ece3;color:#5e584e;padding:1px 6px;border-radius:4px;font-size:10px;font-weight:700;text-transform:uppercase;margin-right:6px;">new</span>'
        : ''
    const activity = isActive
      ? `<strong>${plural(u.toolCalls, 'tool call')}</strong>`
      : starts > 0
        ? u.isReturning
          ? `agent started ${plural(starts, 'time')} (no tool calls in 24h)`
          : `installed, agent started ${plural(starts, 'time')} (no tool calls yet)`
        : u.studioOpens
          ? 'no agent connected yet'
          : 'ran init (agent not started yet)'
    const studioHtml = u.studioOpens ? ` · opened Studio ${plural(u.studioOpens, 'time')}` : ''
    const tenureHtml = formatUserTenureHtml(u)
    const gateHtml = u.gateHits && u.gateHits > 0
      ? ` <span style="background:#f6ecd4;color:#8a6318;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:700;">${esc(plural(u.gateHits, 'Pro prompt'))}</span>`
      : ''
    return `
      <li style="margin:0 0 7px;font-size:13px;color:#1f1d1a;line-height:1.4;">
        ${badge}${retentionBadge}<strong>${esc(fmtCountry(u.country))}</strong> · ${esc(fmtOs(u.os))} · ${esc(u.client)} — ${activity}${studioHtml}${tenureHtml}${gateHtml}
        <span style="color:#8a8275;font-size:11px;font-family:ui-monospace,Menlo,monospace;">(${esc(u.anonPrefix)})</span>
      </li>
    `
  }

  const realUsersList24h = data.recentExternalUsers24h

  const likelyUsersHtml = realUsersList24h.length > 0
    ? `<ul style="margin:0;padding-left:18px;">${realUsersList24h.map(formatRealUser).join('')}</ul>`
    : `<p style="margin:0;font-size:13px;color:#6d665a;">No external users installed or ran TinyPivot MCP in the last 24 hours.</p>`

  const filteredParts: string[] = []
  const scannerAnons24h = data.scannerAnons24h ?? 0
  const scannerHits24h = data.scannerHits24h ?? 0
  if (scannerAnons24h > 0)
    filteredParts.push(`${plural(scannerAnons24h, 'automated scanner')} (${plural(scannerHits24h, 'hit')})`)
  if (data.crawlerHits24h > 0)
    filteredParts.push(`${plural(data.crawlerHits24h, 'registry probe')}`)
  const filteredNoteHtml = filteredParts.length > 0
    ? `<p style="margin:8px 0 0;font-size:11px;color:#8a8275;">Ignored: ${filteredParts.join(' · ')}.</p>`
    : ''

  const ownUsers24h = data.ownActivity24h ?? []
  const ownUsersHtml = ownUsers24h.length > 0
    ? `<div style="margin-top:10px;padding-top:8px;border-top:1px dashed #e6e0d4;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#777064;margin-bottom:4px;">Your Devices — Not Counted Above (${ownUsers24h.length})</div>
        <ul style="margin:0;padding-left:18px;color:#6d665a;">
          ${ownUsers24h.map(u => `<li style="margin:0 0 3px;font-size:12px;color:#6d665a;"><span style="background:#e8eef6;color:#2b4c7e;padding:0 5px;border-radius:3px;font-size:10px;font-weight:700;text-transform:uppercase;margin-right:5px;">yours</span>${esc(fmtCountry(u.country))} · ${esc(fmtOs(u.os))} · ${esc(u.client)} — ${u.toolCalls > 0 ? plural(u.toolCalls, 'tool call') : plural(u.events, 'event')} <span style="color:#9a9284;font-family:ui-monospace,Menlo,monospace;">(${esc(u.anonPrefix)})</span></li>`).join('')}
        </ul>
      </div>`
    : ''

  const toolsHtml = data.topTools7d.length > 0
    ? `<div style="margin-top:14px;">
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#524d44;margin-bottom:6px;">Most Used Tools (Last 7 Days)</div>
        <ul style="margin:0;padding-left:18px;">
          ${data.topTools7d.map(t => `<li style="margin:0 0 4px;font-size:13px;"><code>${esc(t.tool)}</code>: <strong>${plural(t.calls, 'call')}</strong>${t.errors > 0 ? ` <span style="color:#8b3a2b;">(${t.errors} err)</span>` : ''}</li>`).join('')}
        </ul>
      </div>`
    : ''

  const gatesHtml = renderProGatesHtml(data.topGates7d)

  const errorsHtml = data.topErrors7d.length > 0
    ? `<div style="margin-top:14px;">
        <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#8b3a2b;margin-bottom:6px;">Tool Errors (7d)</div>
        <ul style="margin:0;padding-left:18px;">
          ${data.topErrors7d.map(e => `<li style="margin:0 0 4px;font-size:13px;"><code>${esc(e.errorCode)}</code>${e.errorCode === 'invalid_input' ? ' (rejected: bad arguments)' : ''} on <code>${esc(e.tool)}</code>: <strong>${e.hits}</strong></li>`).join('')}
        </ul>
      </div>`
    : ''

  const ghRowsHtml = data.github.map(g => `
    <li style="margin:0 0 4px;font-size:13px;">
      <strong>${esc(g.repo)}</strong>: ${g.stars}★${g.starDelta > 0 ? ` <span style="color:#145a39;font-weight:700;">(+${g.starDelta})</span>` : ''} · ${g.forks} forks
    </li>
  `).join('')

  const mcpRetentionHtml = renderMcpRetentionHtml(data.mcpRetention)
  const mcpChartHtml = renderMcpInstallsChartHtml(data.mcpDaily14d ?? [])
  const mcpMauChartHtml = renderMcpMauChartHtml(data.mcpMau6m ?? [])
  const npmChartHtml = renderNpmInstallsChartHtml(data.npmDaily14d ?? [])
  const kpiRetentionLineHtml = data.mcpRetention
    ? `<div style="font-size:11px;color:#4f2f8c;font-weight:600;margin-top:2px;">${data.mcpRetention.new24h} new · ${data.mcpRetention.returning24h} returning (24h)</div>`
    : ''

  const recentSubs = data.subscribers?.recent ?? []
  const subscriberRowsHtml = recentSubs.length > 0
    ? `<ul style="margin:8px 0 0;padding-left:18px;">
        ${recentSubs.map(s => `
          <li style="margin:0 0 5px;font-size:12.5px;color:#1f1d1a;line-height:1.4;">
            ${s.isNew24h ? '<span style="background:#dff3e8;color:#145a39;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:700;text-transform:uppercase;margin-right:5px;">new</span>' : ''}<strong>${esc(s.email)}</strong>
            <span style="color:#6d665a;"> · ${esc(fmtCountry(s.country))} · ${esc(s.tier)} · ${esc(s.day)}</span>
          </li>
        `).join('')}
      </ul>`
    : `<p style="margin:6px 0 0;font-size:12.5px;color:#6d665a;">No email signups collected yet.</p>`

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
        <td width="50%" valign="top" style="padding:0 5px 8px 0;vertical-align:top;">
          <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:10px 12px;">
            <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:#6d665a;font-weight:700;">Real MCP Users (24h / 7d)</div>
            <div style="font-size:20px;font-weight:800;color:#141311;margin:2px 0;">${realUsers24h} <span style="font-size:13px;font-weight:600;color:#6d665a;">/ ${realUsers7d} in 7d</span></div>
            <div style="font-size:11px;color:#5e584e;">${data.mcp24h.activeAnons} active · ${startedOnly24h} agent started only · ${data.mcp24h.initOnlyAnons} init-only · ${plural(data.mcp24h.toolCalls, 'tool call')}</div>
            <div style="font-size:11px;color:#5e584e;">${studioLine24h}</div>
            <div style="font-size:11px;color:#8a8275;">7d: ${studioAndRejected(data.mcp7d)}</div>
            ${kpiRetentionLineHtml}
          </div>
        </td>
        <td width="50%" valign="top" style="padding:0 0 8px 5px;vertical-align:top;">
          <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:10px 12px;">
            <div style="font-size:10px;text-transform:uppercase;letter-spacing:0.05em;color:#6d665a;font-weight:700;">React Daily Installs (30d Avg)</div>
            <div style="font-size:20px;font-weight:800;color:#141311;margin:2px 0;">${react?.curWkdayAvg != null ? esc(react.curWkdayAvg) : '—'}<span style="font-size:13px;font-weight:600;color:#6d665a;">/day</span></div>
            <div style="font-size:11px;color:#145a39;font-weight:700;">${reactPct || 'steady'}${react?.prevWkdayAvg != null ? ` (prev ${react.prevWkdayAvg})` : ''}</div>
          </div>
        </td>
      </tr>
    </table>

    <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:12px 14px;margin-bottom:12px;">
      <div style="font-size:13px;font-weight:700;margin-bottom:8px;color:#141311;">TinyPivot MCP — Last 24 Hours</div>
      ${likelyUsersHtml}
      ${ownUsersHtml}
      ${filteredNoteHtml}
      ${mcpRetentionHtml}
      ${mcpChartHtml}
      ${mcpMauChartHtml}
      ${toolsHtml}
      ${gatesHtml}
      ${errorsHtml}
    </div>

    <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:12px 14px;margin-bottom:12px;">
      <div style="font-size:13px;font-weight:700;margin-bottom:8px;color:#141311;">UI Library Installs (npm)</div>
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
        <thead>
          <tr>
            <th style="text-align:left;padding:6px;font-size:10.5px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">Package</th>
            <th style="text-align:right;padding:6px;font-size:10.5px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">Latest Day</th>
            <th style="text-align:right;padding:6px;font-size:10.5px;text-transform:uppercase;color:#6d665a;border-bottom:1px solid #dfd9cd;">30d Avg</th>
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
${data.subscribers
  ? `
    <div style="background:#ffffff;border:1px solid #dfd9cd;border-radius:8px;padding:12px 14px;margin-bottom:12px;">
      <div style="font-size:13px;font-weight:700;margin-bottom:4px;color:#141311;">Email Update Subscribers</div>
      <div style="font-size:13px;color:#1f1d1a;"><strong>${data.subscribers.activeTotal}</strong> total subscribed${data.subscribers.new24h > 0 ? ` <span style="color:#145a39;font-weight:700;">(+${data.subscribers.new24h} in last 24h)</span>` : ''}</div>
      ${subscriberRowsHtml}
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
    `Real MCP Users (24h): ${realUsers24h} (${data.mcp24h.activeAnons} active, ${startedOnly24h} agent started only, ${data.mcp24h.initOnlyAnons} init-only) | ${plural(data.mcp24h.toolCalls, 'tool call')}`,
    `Real MCP Users (7d):  ${realUsers7d} (${data.mcp7d.activeAnons} active) | ${plural(data.mcp7d.toolCalls, 'tool call')}`,
    `Studio & rejected calls (24h): ${studioLine24h}`,
    `Studio & rejected calls (7d):  ${studioAndRejected(data.mcp7d)}`,
    ...realUsersList24h.map((u) => {
      const activity = u.toolCalls > 0
        ? plural(u.toolCalls, 'tool call')
        : (u.starts ?? 0) > 0
            ? u.isReturning
              ? `agent started ${plural(u.starts ?? 0, 'time')}`
              : `installed, agent started ${plural(u.starts ?? 0, 'time')}`
            : u.studioOpens
              ? 'no agent connected yet'
              : 'ran init (agent not started yet)'
      const studioTag = u.studioOpens ? `, opened Studio ${plural(u.studioOpens, 'time')}` : ''
      const gateTag = u.gateHits && u.gateHits > 0 ? `, ${plural(u.gateHits, 'Pro prompt')}` : ''
      return `  - ${fmtCountry(u.country)} (${fmtOs(u.os)}, ${u.client}): ${activity}${studioTag}${gateTag}${formatUserRetentionTagText(u)} [${u.anonPrefix}]`
    }),
    ...renderMcpRetentionText(data.mcpRetention),
    ...renderProGatesText(data.topGates7d),
    ...(filteredParts.length > 0 ? [`Ignored: ${filteredParts.join(' · ')}.`] : []),
    ...(ownUsers24h.length > 0
      ? [`Your devices (not counted above): ${ownUsers24h.map(u => `${fmtCountry(u.country)}/${fmtOs(u.os)} (${plural(u.toolCalls, 'tool call')}) [${u.anonPrefix}]`).join('; ')}`]
      : []),
    ...(data.subscribers
      ? [
          `Email Update Subscribers: ${data.subscribers.activeTotal} total (+${data.subscribers.new24h} in 24h)`,
          ...recentSubs.map(s => `  - ${s.isNew24h ? '[NEW] ' : ''}${s.email} (${fmtCountry(s.country)}, ${s.tier}, ${s.day})`),
        ]
      : []),
    '',
    'UI Library Installs (latest day / 30d weekday avg):',
    ...data.npm.map(p => `  - ${p.shortName}: ${p.latestDownloads}${p.latestIsPublishWindow ? ' (release day)' : ''} | ${p.curWkdayAvg ?? '-'}/day ${fmtPctDelta(p.curWkdayAvg, p.prevWkdayAvg)}`.trimEnd()),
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
