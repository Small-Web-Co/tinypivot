#!/usr/bin/env node
/**
 * Initialize, snapshot, or query TinyPivot telemetry & growth tables in Neon Postgres.
 *
 * Usage:
 *   node scripts/telemetry-stats.mjs --init            # create/migrate telemetry_events + growth_daily
 *   node scripts/telemetry-stats.mjs --snapshot        # snapshot last 14d npm + today's GitHub stats
 *   node scripts/telemetry-stats.mjs --backfill 90     # backfill 90d of npm history + GitHub stats
 *   node scripts/telemetry-stats.mjs                   # 30d report (external MCP + UI/npm + GitHub)
 *   node scripts/telemetry-stats.mjs --days 7          # 7d report
 *   node scripts/telemetry-stats.mjs --include-self    # include local anonId & *-local bench clients
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { neon } from '@neondatabase/serverless'

const NPM_PACKAGES = [
  '@smallwebco/tinypivot-core',
  '@smallwebco/tinypivot-react',
  '@smallwebco/tinypivot-vue',
  '@smallwebco/tinypivot-server',
  '@smallwebco/tinypivot-mcp',
]

const GITHUB_REPOS = [
  'Small-Web-Co/tinypivot',
  'Small-Web-Co/tinypivot-plugin',
]

const AUTOMATED_HARNESS_CLIENT_PATTERNS = [
  '%-probe',
  'mcpwatch%',
  'testedmcp%',
  'toolmenu',
  'toolmenu-%',
]

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS telemetry_events (
    id         BIGSERIAL PRIMARY KEY,
    ts         TIMESTAMPTZ NOT NULL DEFAULT now(),
    event      TEXT NOT NULL,
    tier       TEXT NOT NULL,
    tool       TEXT,
    row_bucket TEXT,
    client     TEXT,
    truncated  BOOLEAN,
    outcome    TEXT,
    error_code TEXT,
    feature    TEXT,
    version    TEXT,
    os         TEXT,
    anon_id    TEXT,
    country    TEXT
  )`,
  `ALTER TABLE telemetry_events ADD COLUMN IF NOT EXISTS outcome TEXT`,
  `ALTER TABLE telemetry_events ADD COLUMN IF NOT EXISTS error_code TEXT`,
  `ALTER TABLE telemetry_events ADD COLUMN IF NOT EXISTS feature TEXT`,
  `ALTER TABLE telemetry_events ADD COLUMN IF NOT EXISTS model TEXT`,
  `ALTER TABLE telemetry_events ADD COLUMN IF NOT EXISTS tokens_saved BIGINT`,
  `ALTER TABLE telemetry_events ADD COLUMN IF NOT EXISTS usd_saved DOUBLE PRECISION`,
  `CREATE INDEX IF NOT EXISTS idx_telemetry_events_ts ON telemetry_events (ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_telemetry_events_anon_ts ON telemetry_events (anon_id, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_telemetry_events_event_ts ON telemetry_events (event, ts DESC)`,
  `CREATE TABLE IF NOT EXISTS growth_daily (
    day        DATE NOT NULL,
    source     TEXT NOT NULL,
    metric     TEXT NOT NULL,
    value      INTEGER NOT NULL,
    meta       JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (day, source, metric)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_growth_daily_source_day ON growth_daily (source, metric, day DESC)`,
  `CREATE TABLE IF NOT EXISTS update_subscribers (
    id                BIGSERIAL PRIMARY KEY,
    email             TEXT NOT NULL UNIQUE,
    source            TEXT NOT NULL DEFAULT 'mcp_init',
    tier              TEXT NOT NULL DEFAULT 'free',
    version           TEXT,
    country           TEXT,
    unsubscribe_token TEXT NOT NULL UNIQUE,
    subscribed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    unsubscribed_at   TIMESTAMPTZ
  )`,
  `CREATE INDEX IF NOT EXISTS idx_update_subscribers_active ON update_subscribers (subscribed_at DESC) WHERE unsubscribed_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS mcp_licenses (
    license_id  TEXT PRIMARY KEY,
    seats       INTEGER NOT NULL DEFAULT 1,
    plan        TEXT NOT NULL DEFAULT 'mcp_pro',
    email       TEXT,
    session_id  TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS mcp_license_activations (
    license_id   TEXT NOT NULL REFERENCES mcp_licenses(license_id) ON DELETE CASCADE,
    machine_hash TEXT NOT NULL,
    os           TEXT,
    label        TEXT,
    activated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (license_id, machine_hash)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_mcp_license_activations_seen ON mcp_license_activations (license_id, last_seen_at ASC)`,
]

function readLocalAnonId() {
  const base = process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config')
  const prefPath = path.join(base, 'tinypivot', 'preferences.json')
  try {
    const parsed = JSON.parse(fs.readFileSync(prefPath, 'utf8'))
    return typeof parsed.anonId === 'string' ? parsed.anonId : null
  }
  catch {
    return null
  }
}

function resolveGithubToken() {
  if (process.env.GITHUB_TOKEN?.trim())
    return process.env.GITHUB_TOKEN.trim()
  try {
    const token = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return token || undefined
  }
  catch {
    return undefined
  }
}

function parseEnvFileValue(content, keys) {
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#'))
      continue
    const eq = trimmed.indexOf('=')
    if (eq === -1)
      continue
    const k = trimmed.slice(0, eq).trim()
    if (!keys.includes(k))
      continue
    let v = trimmed.slice(eq + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith('\'') && v.endsWith('\'')))
      v = v.slice(1, -1)
    if (v)
      return v
  }
  return null
}

function parseExcludedAnonsList(raw) {
  if (!raw)
    return []
  return raw.split(',').map(s => s.trim()).filter(Boolean)
}

function resolveRuntimeConfig(preferUnpooled) {
  const keys = preferUnpooled
    ? ['DATABASE_URL_UNPOOLED', 'DATABASE_URL', 'POSTGRES_URL']
    : ['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_URL_UNPOOLED']

  let dbUrl = null
  for (const k of keys) {
    if (process.env[k]?.trim()) {
      dbUrl = process.env[k].trim()
      break
    }
  }
  let excludedRaw = process.env.REPORT_EXCLUDE_ANONS?.trim() || ''

  if (!dbUrl || !excludedRaw) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-vercel-env-'))
    const tmpEnv = path.join(tmpDir, '.env.pulled')
    try {
      execFileSync('vercel', ['env', 'pull', tmpEnv, '--environment', 'production', '--yes'], {
        stdio: 'ignore',
      })
      const content = fs.readFileSync(tmpEnv, 'utf8')
      if (!dbUrl)
        dbUrl = parseEnvFileValue(content, keys)
      if (!excludedRaw)
        excludedRaw = parseEnvFileValue(content, ['REPORT_EXCLUDE_ANONS']) || ''
    }
    finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  if (!dbUrl)
    throw new Error('DATABASE_URL not found in Vercel production env.')

  return {
    dbUrl,
    excludedAnons: parseExcludedAnonsList(excludedRaw),
  }
}

function parseArgs(argv) {
  const init = argv.includes('--init')
  const snapshot = argv.includes('--snapshot')
  const includeSelf = argv.includes('--include-self')
  const daysIdx = argv.indexOf('--days')
  const days = daysIdx !== -1 && argv[daysIdx + 1] ? Math.max(1, Number.parseInt(argv[daysIdx + 1], 10) || 30) : 30
  const backfillIdx = argv.indexOf('--backfill')
  const backfillDays = backfillIdx !== -1
    ? Math.max(1, Math.min(365, Number.parseInt(argv[backfillIdx + 1] || '90', 10) || 90))
    : null
  return { init, snapshot, backfillDays, includeSelf, days }
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'tinypivot-growth-snapshot', ...headers },
    signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined,
  })
  if (!res.ok)
    throw new Error(`HTTP ${res.status} for ${url}`)
  return await res.json()
}

function nextUtcDay(isoDay) {
  const dt = new Date(`${isoDay}T00:00:00Z`)
  dt.setUTCDate(dt.getUTCDate() + 1)
  return dt.toISOString().slice(0, 10)
}

async function runInit(sql) {
  for (const stmt of SCHEMA_STATEMENTS)
    await sql.query(stmt)
  console.log('Schema ready: telemetry_events + growth_daily + update_subscribers verified.')
}

async function runSnapshot(sql, lookbackDays) {
  const now = new Date()
  const todayUtc = now.toISOString().slice(0, 10)
  const startDay = new Date(now.getTime() - lookbackDays * 86_400_000).toISOString().slice(0, 10)
  const ghToken = resolveGithubToken()
  const rows = []

  for (const pkg of NPM_PACKAGES) {
    const encoded = encodeURIComponent(pkg)
    const [meta, range, versions] = await Promise.all([
      fetchJson(`https://registry.npmjs.org/${encoded}`),
      fetchJson(`https://api.npmjs.org/downloads/range/${startDay}:${todayUtc}/${encoded}`),
      fetchJson(`https://api.npmjs.org/versions/${encoded}/last-week`).catch(() => ({ downloads: undefined })),
    ])
    const publishWindow = new Set()
    const versionsByDay = new Map()
    for (const [ver, ts] of Object.entries(meta.time ?? {})) {
      if (ver === 'created' || ver === 'modified' || typeof ts !== 'string' || ts.length < 10)
        continue
      const day = ts.slice(0, 10)
      versionsByDay.set(day, (versionsByDay.get(day) ?? 0) + 1)
      publishWindow.add(day)
      publishWindow.add(nextUtcDay(day))
    }
    const topVersions = versions.downloads
      ? Object.fromEntries(Object.entries(versions.downloads).sort((a, b) => b[1] - a[1]).slice(0, 8))
      : undefined
    const dls = range.downloads ?? []
    const latestNonZero = [...dls].reverse().find(d => d.downloads > 0)?.day
    for (const d of dls) {
      rows.push({
        day: d.day,
        source: 'npm',
        metric: pkg,
        value: d.downloads,
        meta: {
          isPublishWindow: publishWindow.has(d.day),
          versionsPublished: versionsByDay.get(d.day) ?? 0,
          ...(d.day === latestNonZero && topVersions ? { topVersions } : {}),
        },
      })
    }
  }

  for (const repo of GITHUB_REPOS) {
    const headers = { Accept: 'application/vnd.github+json', ...(ghToken ? { Authorization: `Bearer ${ghToken}` } : {}) }
    const info = await fetchJson(`https://api.github.com/repos/${repo}`, headers)
    const meta = { forks: info.forks_count ?? 0, openIssues: info.open_issues_count ?? 0 }
    if (ghToken) {
      const [views, clones] = await Promise.all([
        fetchJson(`https://api.github.com/repos/${repo}/traffic/views`, headers).catch(() => null),
        fetchJson(`https://api.github.com/repos/${repo}/traffic/clones`, headers).catch(() => null),
      ])
      if (views) {
        meta.views14d = views.count ?? 0
        meta.uniqueViews14d = views.uniques ?? 0
      }
      if (clones) {
        meta.clones14d = clones.count ?? 0
        meta.uniqueClones14d = clones.uniques ?? 0
      }
    }
    rows.push({ day: todayUtc, source: 'github', metric: repo, value: info.stargazers_count ?? 0, meta })
  }

  for (const row of rows) {
    await sql`
      INSERT INTO growth_daily (day, source, metric, value, meta, updated_at)
      VALUES (${row.day}::date, ${row.source}, ${row.metric}, ${row.value}, ${JSON.stringify(row.meta)}::jsonb, now())
      ON CONFLICT (day, source, metric) DO UPDATE SET
        value = EXCLUDED.value,
        meta = CASE
          WHEN EXCLUDED.meta ? 'topVersions' THEN EXCLUDED.meta
          WHEN growth_daily.meta ? 'topVersions' THEN EXCLUDED.meta || jsonb_build_object('topVersions', growth_daily.meta->'topVersions')
          ELSE EXCLUDED.meta
        END,
        updated_at = now()
    `
  }

  console.log(`Growth snapshot complete: upserted ${rows.length} rows (${lookbackDays}d npm + GitHub).`)
}

async function detectScannerAnons(sql, excludedAnons, lookbackDays = 30) {
  const rows = await sql`
    WITH base AS (
      SELECT anon_id, country, os, client, version, event, ts
      FROM telemetry_events
      WHERE ts >= now() - (${lookbackDays}::int * INTERVAL '1 day')
        AND anon_id IS NOT NULL
        AND NOT (anon_id = ANY(${excludedAnons}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
    ),
    per_anon AS (
      SELECT
        anon_id,
        COALESCE(MAX(country), '') AS country,
        COALESCE(MAX(os), '') AS os,
        COALESCE(MAX(client), '') AS client,
        COALESCE(MAX(version), '') AS version,
        COUNT(*) FILTER (WHERE event = 'init')::int AS inits,
        COUNT(*) FILTER (WHERE event = 'server_start')::int AS starts,
        COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tools,
        COUNT(*) FILTER (WHERE event = 'gate_hit')::int AS gates,
        EXTRACT(EPOCH FROM (MAX(ts) - MIN(ts)))::float AS span_secs
      FROM base
      GROUP BY anon_id
    ),
    init_only_fingerprints AS (
      SELECT country, os, client
      FROM per_anon
      WHERE starts = 0 AND tools = 0 AND gates = 0 AND inits > 0
        AND LOWER(os) = 'linux'
        AND version <> ''
      GROUP BY country, os, client
      HAVING COUNT(DISTINCT version) >= 3 AND COUNT(DISTINCT anon_id) >= 3
    )
    SELECT p.anon_id
    FROM per_anon p
    LEFT JOIN init_only_fingerprints f
      ON p.country = f.country AND p.os = f.os AND p.client = f.client
    WHERE
      (p.starts = 0 AND p.tools = 0 AND p.gates = 0 AND p.inits >= 4 AND p.span_secs <= 10)
      OR (p.starts = 0 AND p.tools = 0 AND p.gates = 0 AND p.inits > 0 AND LOWER(p.os) = 'linux' AND f.client IS NOT NULL)
  `
  return rows.map(r => String(r.anon_id))
}

async function runStats(sql, { days, includeSelf }, configuredExcluded = []) {
  const localAnonId = readLocalAnonId()
  const excludedAnons = includeSelf
    ? []
    : [...new Set([localAnonId, ...configuredExcluded].filter(Boolean))]
  const excludeLocal = !includeSelf
  const scannerAnons = excludeLocal
    ? await detectScannerAnons(sql, excludedAnons, Math.max(90, days))
    : []
  const realUserExcluded = excludeLocal
    ? [...new Set([...excludedAnons, ...scannerAnons])]
    : []

  const [totals] = await sql`
    WITH filtered AS (
      SELECT anon_id, event, tier, outcome
      FROM telemetry_events
      WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
        AND (${excludeLocal} = false OR (
          NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
        ))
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
      COUNT(*)::int AS total_events,
      (SELECT COUNT(*)::int FROM per_anon) AS unique_anons,
      (SELECT COUNT(*) FILTER (WHERE has_tool)::int FROM per_anon) AS active_anons,
      (SELECT COUNT(*) FILTER (WHERE has_init AND NOT has_tool AND NOT has_start)::int FROM per_anon) AS init_only_anons,
      COUNT(*) FILTER (WHERE event = 'init')::int AS inits,
      COUNT(*) FILTER (WHERE event = 'server_start')::int AS starts,
      COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tool_calls,
      COUNT(*) FILTER (WHERE event = 'tool_call' AND outcome = 'error')::int AS tool_errors,
      COUNT(*) FILTER (WHERE event = 'gate_hit')::int AS gate_hits,
      (SELECT COUNT(*) FILTER (WHERE is_pro)::int FROM per_anon) AS pro_anons
    FROM filtered
  `

  const [probes] = await sql`
    SELECT COUNT(*)::int AS hits
    FROM telemetry_events
    WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
      AND COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[])
  `

  const [scannerStats] = excludeLocal && scannerAnons.length > 0
    ? await sql`
        SELECT
          COUNT(DISTINCT anon_id)::int AS anons,
          COUNT(*)::int AS hits
        FROM telemetry_events
        WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
          AND anon_id = ANY(${scannerAnons}::text[])
      `
    : [{ anons: 0, hits: 0 }]

  const daily = await sql`
    SELECT
      to_char(date_trunc('day', ts AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
      COUNT(DISTINCT anon_id) FILTER (WHERE event = 'tool_call')::int AS active_anons,
      COUNT(DISTINCT anon_id)::int AS anons,
      COUNT(*)::int AS events,
      COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tool_calls,
      COUNT(*) FILTER (WHERE event = 'gate_hit')::int AS gates
    FROM telemetry_events
    WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
      AND (${excludeLocal} = false OR (
        NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ))
    GROUP BY 1
    ORDER BY 1 DESC
    LIMIT 30
  `

  const byClient = await sql`
    SELECT
      COALESCE(client, '(unknown)') AS client,
      COUNT(DISTINCT anon_id) FILTER (WHERE event = 'tool_call')::int AS active_anons,
      COUNT(DISTINCT anon_id)::int AS anons,
      COUNT(*)::int AS events
    FROM telemetry_events
    WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
      AND (${excludeLocal} = false OR (
        NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ))
    GROUP BY 1
    ORDER BY active_anons DESC, anons DESC, events DESC
    LIMIT 15
  `

  const byTool = await sql`
    SELECT
      tool,
      COUNT(DISTINCT anon_id)::int AS anons,
      COUNT(*)::int AS calls,
      COUNT(*) FILTER (WHERE outcome = 'error')::int AS errors
    FROM telemetry_events
    WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
      AND event = 'tool_call'
      AND tool IS NOT NULL
      AND (${excludeLocal} = false OR (
        NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ))
    GROUP BY 1
    ORDER BY calls DESC
    LIMIT 15
  `

  const byError = await sql`
    SELECT
      error_code,
      COALESCE(tool, '(none)') AS tool,
      COUNT(*)::int AS hits
    FROM telemetry_events
    WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
      AND error_code IS NOT NULL
      AND (${excludeLocal} = false OR (
        NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ))
    GROUP BY 1, 2
    ORDER BY hits DESC
    LIMIT 10
  `

  const byGate = await sql`
    SELECT
      COALESCE(feature, '(unknown)') AS feature,
      COUNT(DISTINCT anon_id)::int AS anons,
      COUNT(*)::int AS hits
    FROM telemetry_events
    WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
      AND event = 'gate_hit'
      AND (${excludeLocal} = false OR (
        NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ))
    GROUP BY 1
    ORDER BY hits DESC
    LIMIT 10
  `

  const [savingsTotals] = await sql`
    SELECT
      COALESCE(SUM(tokens_saved), 0)::bigint AS tokens_saved,
      COALESCE(SUM(usd_saved), 0)::double precision AS usd_saved,
      COUNT(*) FILTER (WHERE event = 'local_action')::int AS local_actions,
      COUNT(DISTINCT anon_id) FILTER (WHERE COALESCE(tokens_saved, 0) > 0)::int AS saving_anons
    FROM telemetry_events
    WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
      AND (${excludeLocal} = false OR (
        NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ))
  `.catch(() => [{ tokens_saved: '0', usd_saved: 0, local_actions: 0, saving_anons: 0 }])

  const byModel = await sql`
    SELECT
      COALESCE(model, '(unknown)') AS model,
      COUNT(DISTINCT anon_id)::int AS anons,
      COUNT(*)::int AS events,
      COALESCE(SUM(tokens_saved), 0)::bigint AS tokens_saved,
      COALESCE(SUM(usd_saved), 0)::double precision AS usd_saved
    FROM telemetry_events
    WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
      AND model IS NOT NULL
      AND (${excludeLocal} = false OR (
        NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ))
    GROUP BY 1
    ORDER BY tokens_saved DESC, events DESC
    LIMIT 15
  `.catch(() => [])

  const byCountry = await sql`
    SELECT
      COALESCE(country, '(unknown)') AS country,
      COUNT(DISTINCT anon_id) FILTER (WHERE event = 'tool_call')::int AS active_anons,
      COUNT(DISTINCT anon_id)::int AS anons,
      COUNT(*)::int AS events
    FROM telemetry_events
    WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
      AND (${excludeLocal} = false OR (
        NOT (COALESCE(anon_id, '') = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ))
    GROUP BY 1
    ORDER BY active_anons DESC, anons DESC, events DESC
    LIMIT 15
  `

  const weeklyCohorts = await sql`
    WITH real_events AS (
      SELECT
        anon_id,
        ts,
        event,
        date_trunc('day', ts AT TIME ZONE 'UTC')::date AS day,
        date_trunc('week', ts AT TIME ZONE 'UTC')::date AS wk
      FROM telemetry_events
      WHERE anon_id IS NOT NULL
        AND (${excludeLocal} = false OR (
          NOT (anon_id = ANY(${realUserExcluded}::text[]))
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
        ))
    ),
    annotated AS (
      SELECT anon_id, ts, event, day, wk, MIN(wk) OVER (PARTITION BY anon_id) AS cohort_wk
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
    )
    SELECT
      to_char(cohort_wk, 'YYYY-MM-DD') AS cohort_week,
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
    ORDER BY cohort_wk ASC
  `.catch(() => [])

  const returningUsers = await sql`
    SELECT
      LEFT(anon_id, 8) AS anon_prefix,
      COALESCE(MODE() WITHIN GROUP (ORDER BY country), '?') AS country,
      COALESCE(MODE() WITHIN GROUP (ORDER BY os), '?') AS os,
      COALESCE(MODE() WITHIN GROUP (ORDER BY client), '(unknown)') AS client,
      to_char(MIN(ts) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS first_day,
      to_char(MAX(ts) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS last_day,
      COUNT(DISTINCT date_trunc('day', ts AT TIME ZONE 'UTC'))::int AS days_seen,
      COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tool_calls,
      COUNT(*) FILTER (WHERE event = 'server_start')::int AS starts
    FROM telemetry_events
    WHERE anon_id IS NOT NULL
      AND (${excludeLocal} = false OR (
        NOT (anon_id = ANY(${realUserExcluded}::text[]))
        AND COALESCE(client, '') NOT LIKE '%-local'
        AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
      ))
    GROUP BY anon_id
    HAVING COUNT(DISTINCT date_trunc('day', ts AT TIME ZONE 'UTC')) >= 2
      AND (MAX(ts) - MIN(ts)) >= INTERVAL '1 hour'
    ORDER BY days_seen DESC, tool_calls DESC, last_day DESC
    LIMIT 15
  `.catch(() => [])

  const ownDevices = excludeLocal && excludedAnons.length > 0
    ? await sql`
        SELECT
          LEFT(anon_id, 8) AS anon_prefix,
          COALESCE(MAX(country), '?') AS country,
          COALESCE(MAX(os), '?') AS os,
          COALESCE(MAX(tier), 'free') AS tier,
          COUNT(*)::int AS events,
          COUNT(*) FILTER (WHERE event = 'tool_call')::int AS tool_calls
        FROM telemetry_events
        WHERE ts >= now() - (${days}::int * INTERVAL '1 day')
          AND COALESCE(anon_id, '') = ANY(${excludedAnons}::text[])
          AND COALESCE(client, '') NOT LIKE '%-local'
          AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
        GROUP BY anon_id
        ORDER BY tool_calls DESC, events DESC
      `
    : []

  const npmTrend = await sql`
    SELECT
      metric,
      ROUND(AVG(value) FILTER (
        WHERE day >= CURRENT_DATE - 30
          AND EXTRACT(ISODOW FROM day) < 6
          AND COALESCE((meta->>'isPublishWindow')::boolean, false) = false
          AND value > 0
      ), 1) AS cur_wkday_avg,
      ROUND(AVG(value) FILTER (
        WHERE day >= CURRENT_DATE - 60 AND day < CURRENT_DATE - 30
          AND EXTRACT(ISODOW FROM day) < 6
          AND COALESCE((meta->>'isPublishWindow')::boolean, false) = false
          AND value > 0
      ), 1) AS prev_wkday_avg,
      SUM(value) FILTER (WHERE day >= CURRENT_DATE - 30)::int AS raw_30d
    FROM growth_daily
    WHERE source = 'npm'
    GROUP BY metric
    ORDER BY metric
  `.catch(() => [])

  const ghLatest = await sql`
    SELECT DISTINCT ON (metric)
      metric,
      to_char(day, 'YYYY-MM-DD') AS day,
      value AS stars,
      meta
    FROM growth_daily
    WHERE source = 'github'
    ORDER BY metric, day DESC
  `.catch(() => [])

  const [subCounts] = await sql`
    SELECT
      COUNT(*) FILTER (WHERE unsubscribed_at IS NULL)::int AS active_total,
      COUNT(*) FILTER (WHERE unsubscribed_at IS NULL AND subscribed_at >= now() - (${days}::int * INTERVAL '1 day'))::int AS new_in_window
    FROM update_subscribers
  `.catch(() => [{ active_total: 0, new_in_window: 0 }])

  const recentSubs = await sql`
    SELECT
      email,
      source,
      tier,
      COALESCE(country, '?') AS country,
      to_char(subscribed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day
    FROM update_subscribers
    WHERE unsubscribed_at IS NULL
    ORDER BY subscribed_at DESC
    LIMIT 10
  `.catch(() => [])

  const scopeLabel = includeSelf ? 'ALL (including local dev/bench, scanners & probes)' : 'REAL EXTERNAL USERS (excluding own devices, scanners & probes)'
  const excludedParts = []
  if (excludeLocal && scannerStats.anons > 0)
    excludedParts.push(`${scannerStats.anons} scanners (${scannerStats.hits} hits)`)
  if (excludeLocal && probes.hits > 0)
    excludedParts.push(`${probes.hits} probe hits`)
  const probeNote = excludedParts.length > 0 ? ` | ${excludedParts.join(' + ')} excluded` : ''
  console.log(`\nTinyPivot MCP Telemetry — Last ${days}d [${scopeLabel}]`)
  console.log(`Totals: ${totals.active_anons} active anons (${totals.pro_anons} pro) | ${totals.init_only_anons} init-only (${totals.unique_anons} total anons) | ${totals.total_events} events (${totals.inits} inits, ${totals.starts} starts, ${totals.tool_calls} tools [${totals.tool_errors} err], ${totals.gate_hits} gates)${probeNote}`)

  if (daily.length > 0) {
    console.log('\nDaily (UTC):')
    for (const r of daily)
      console.log(`  ${r.day}  active=${String(r.active_anons).padStart(4)}  anons=${String(r.anons).padStart(4)}  events=${String(r.events).padStart(5)}  tools=${String(r.tool_calls).padStart(5)}  gates=${String(r.gates).padStart(4)}`)
  }
  if (byClient.length > 0) {
    console.log('\nBy Client:')
    for (const r of byClient)
      console.log(`  ${r.client.padEnd(24)} active=${String(r.active_anons).padStart(4)}  anons=${String(r.anons).padStart(4)}  events=${String(r.events).padStart(5)}`)
  }
  if (byTool.length > 0) {
    console.log('\nTop Tools:')
    for (const r of byTool)
      console.log(`  ${r.tool.padEnd(24)} anons=${String(r.anons).padStart(4)}  calls=${String(r.calls).padStart(5)}  errors=${String(r.errors).padStart(4)}`)
  }
  if (byError.length > 0) {
    console.log('\nErrors (enum-only):')
    for (const r of byError)
      console.log(`  ${r.error_code.padEnd(20)} tool=${r.tool.padEnd(18)} hits=${String(r.hits).padStart(4)}`)
  }
  if (byGate.length > 0) {
    console.log('\nPro Gate Hits:')
    for (const r of byGate)
      console.log(`  ${r.feature.padEnd(24)} anons=${String(r.anons).padStart(4)}  hits=${String(r.hits).padStart(5)}`)
  }
  const totalTokSaved = Number(savingsTotals?.tokens_saved ?? 0)
  const totalUsdSaved = Number(savingsTotals?.usd_saved ?? 0)
  const fmtTok = n => n >= 1_000_000_000 ? `${(n / 1_000_000_000).toFixed(2)}B` : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n))
  const fmtUsd = u => `$${u.toFixed(2)}`
  if (totalTokSaved > 0 || byModel.length > 0) {
    const avgUsd = savingsTotals.saving_anons > 0 ? totalUsdSaved / savingsTotals.saving_anons : 0
    console.log(`\nToken & Cost Savings: ${fmtTok(totalTokSaved)} tokens saved (${fmtUsd(totalUsdSaved)} imputed across ${savingsTotals.saving_anons} anons, avg ${fmtUsd(avgUsd)}/anon, ${savingsTotals.local_actions} local 0-tok actions)`)
    if (byModel.length > 0) {
      console.log('By Model:')
      for (const r of byModel)
        console.log(`  ${r.model.padEnd(24)} anons=${String(r.anons).padStart(4)}  events=${String(r.events).padStart(5)}  saved=${fmtTok(Number(r.tokens_saved)).padStart(8)} tok (${fmtUsd(Number(r.usd_saved))})`)
    }
  }
  if (byCountry.length > 0) {
    console.log('\nBy Country:')
    for (const r of byCountry)
      console.log(`  ${r.country.padEnd(10)} active=${String(r.active_anons).padStart(4)}  anons=${String(r.anons).padStart(4)}  events=${String(r.events).padStart(5)}`)
  }
  if (weeklyCohorts.length > 0) {
    const allUsers = weeklyCohorts.reduce((s, r) => s + Number(r.users), 0)
    const allRet = weeklyCohorts.reduce((s, r) => s + Number(r.returned_multi_day), 0)
    const allAct = weeklyCohorts.reduce((s, r) => s + Number(r.active_users), 0)
    const pct = (n, d) => (n === null ? '-' : d > 0 && n > 0 ? `${n} (${Math.round((n / d) * 100)}%)` : String(n))
    console.log(`\nRetention & Weekly Cohorts (all-time: ${allUsers} users, ${allRet} returning [${allUsers > 0 ? Math.round((allRet / allUsers) * 100) : 0}%], ${allAct} active):`)
    for (const r of weeklyCohorts)
      console.log(`  ${r.cohort_week}  new=${String(r.users).padStart(3)} (act=${String(r.active_users).padStart(2)})  2+d=${pct(r.returned_multi_day, r.users).padEnd(9)}  W+1=${pct(r.returned_w1, r.users).padEnd(9)}  W+2+=${pct(r.returned_w2plus, r.users)}`)
  }
  if (returningUsers.length > 0) {
    console.log('\nReturning Users (2+ days, >=1h span):')
    for (const u of returningUsers)
      console.log(`  ${u.anon_prefix}  ${String(u.days_seen).padStart(2)}d (${u.first_day} -> ${u.last_day})  ${u.country.padEnd(4)} ${u.os.padEnd(7)} ${u.client.padEnd(18)} tools=${String(u.tool_calls).padStart(3)}  starts=${String(u.starts).padStart(3)}`)
  }
  if (ownDevices.length > 0) {
    console.log('\nYour Devices (flagged, excluded from totals):')
    for (const d of ownDevices)
      console.log(`  ${d.anon_prefix}  [yours]  ${d.country.padEnd(4)} ${d.os.padEnd(8)} ${d.tier.padEnd(5)} events=${String(d.events).padStart(4)}  tools=${String(d.tool_calls).padStart(4)}`)
  }
  if (npmTrend.length > 0) {
    console.log('\nnpm Clean Weekday Avg (excluding publish-day mirrors):')
    for (const r of npmTrend)
      console.log(`  ${r.metric.padEnd(30)} last30d=${String(r.cur_wkday_avg ?? '-').padStart(6)}/wkday  prev30d=${String(r.prev_wkday_avg ?? '-').padStart(6)}/wkday  raw30d=${String(r.raw_30d ?? 0).padStart(6)}`)
  }
  if (ghLatest.length > 0) {
    console.log('\nGitHub Latest Snapshot:')
    for (const r of ghLatest) {
      const m = r.meta ?? {}
      const traffic = m.uniqueViews14d !== undefined ? `  views14d=${m.views14d} (${m.uniqueViews14d} uniq)` : ''
      console.log(`  ${r.metric.padEnd(30)} stars=${String(r.stars).padStart(4)}  forks=${String(m.forks ?? 0).padStart(3)}${traffic}  (${r.day})`)
    }
  }
  if (subCounts.active_total > 0 || recentSubs.length > 0) {
    console.log(`\nOpt-in Update Subscribers: ${subCounts.active_total} active (+${subCounts.new_in_window} in last ${days}d)`)
    for (const s of recentSubs)
      console.log(`  ${s.day}  ${s.email.padEnd(32)} ${s.tier.padEnd(5)} ${s.country.padEnd(4)} (${s.source})`)
  }
}

const opts = parseArgs(process.argv.slice(2))
const { dbUrl, excludedAnons } = resolveRuntimeConfig(opts.init)
const sql = neon(dbUrl)

if (opts.init)
  await runInit(sql)
else if (opts.backfillDays)
  await runSnapshot(sql, opts.backfillDays)
else if (opts.snapshot)
  await runSnapshot(sql, 14)
else
  await runStats(sql, opts, excludedAnons)
