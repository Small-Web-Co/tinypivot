/**
 * Conservative behavioral classifier separating automated npm/MCP publish
 * scanners from real external human installs.
 *
 * Raw telemetry rows are never deleted; callers simply exclude classified
 * scanner `anon_id`s from real-user metrics and summarize them in a minimal
 * footnote. Any device that starts the server (`server_start`), runs a tool
 * (`tool_call`), or hits a Pro gate (`gate_hit`) is NEVER classified as a
 * scanner.
 */

import type { NeonQueryFunction } from '@neondatabase/serverless'

export type ScannerKind = 'burst_init' | 'publish_sandbox'

/**
 * SQL ILIKE patterns for known automated MCP directory crawlers, health probes,
 * and schema/tool-menu test harnesses (e.g. MCPWatch, TestedMCP, toolmenu).
 * Excluded from real-user metrics and counted in the probe/harness footnote.
 */
export const AUTOMATED_HARNESS_CLIENT_PATTERNS: string[] = [
  '%-probe',
  'mcpwatch%',
  'testedmcp%',
  'toolmenu',
  'toolmenu-%',
]

export function isAutomatedHarnessClient(client: string | null | undefined): boolean {
  const normalized = (client ?? '').trim().toLowerCase()
  if (!normalized)
    return false
  return normalized.endsWith('-probe')
    || normalized.startsWith('mcpwatch')
    || normalized.startsWith('testedmcp')
    || normalized === 'toolmenu'
    || normalized.startsWith('toolmenu-')
}

export interface AnonBehaviorSummary {
  anonId: string
  country: string
  os: string
  client: string
  version: string
  inits: number
  starts: number
  tools: number
  gates: number
  spanSecs: number
}

const BURST_MIN_INITS = 4
const BURST_MAX_SPAN_SECS = 10
const SANDBOX_MIN_VERSIONS = 3
const SANDBOX_MIN_ANONS = 3

function isStrictInitOnly(row: AnonBehaviorSummary): boolean {
  return row.starts === 0 && row.tools === 0 && row.gates === 0 && row.inits > 0
}

function fingerprintKey(row: AnonBehaviorSummary): string {
  return `${row.country.trim().toUpperCase()}|${row.os.trim().toLowerCase()}|${row.client.trim().toLowerCase()}`
}

/**
 * Classifies automated scanner `anon_id`s using two behavior-only rules:
 * 1. `burst_init`: strictly `init`-only anon firing >= 4 `init` events within
 *    <= 10 seconds (automated test/sandbox loops on every publish).
 * 2. `publish_sandbox`: strictly `init`-only Linux anon whose `(country, os, client)`
 *    fingerprint appears as strictly `init`-only across >= 3 distinct package
 *    versions and >= 3 distinct ephemeral `anon_id`s in the lookback window.
 */
export function classifyScannerAnons(summaries: AnonBehaviorSummary[]): Map<string, ScannerKind> {
  const result = new Map<string, ScannerKind>()

  const fpStats = new Map<string, { versions: Set<string>, anons: Set<string> }>()
  for (const row of summaries) {
    if (!isStrictInitOnly(row))
      continue
    if (row.os.trim().toLowerCase() !== 'linux' || !row.version.trim())
      continue
    const key = fingerprintKey(row)
    let bucket = fpStats.get(key)
    if (!bucket) {
      bucket = { versions: new Set(), anons: new Set() }
      fpStats.set(key, bucket)
    }
    bucket.versions.add(row.version.trim())
    bucket.anons.add(row.anonId)
  }

  const sandboxFingerprints = new Set<string>()
  for (const [key, bucket] of fpStats.entries()) {
    if (bucket.versions.size >= SANDBOX_MIN_VERSIONS && bucket.anons.size >= SANDBOX_MIN_ANONS)
      sandboxFingerprints.add(key)
  }

  for (const row of summaries) {
    if (!isStrictInitOnly(row))
      continue
    if (row.inits >= BURST_MIN_INITS && row.spanSecs <= BURST_MAX_SPAN_SECS) {
      result.set(row.anonId, 'burst_init')
      continue
    }
    if (row.os.trim().toLowerCase() === 'linux' && sandboxFingerprints.has(fingerprintKey(row))) {
      result.set(row.anonId, 'publish_sandbox')
    }
  }

  return result
}

export async function queryScannerAnons(
  sql: NeonQueryFunction<false, false>,
  excludedAnons: string[],
  lookbackDays = 30,
): Promise<{ scannerAnonIds: string[], byAnon: Map<string, ScannerKind> }> {
  const rows = await sql`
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
    FROM telemetry_events
    WHERE ts >= now() - (${lookbackDays}::int * INTERVAL '1 day')
      AND anon_id IS NOT NULL
      AND NOT (anon_id = ANY(${excludedAnons}::text[]))
      AND COALESCE(client, '') NOT LIKE '%-local'
      AND NOT (COALESCE(client, '') ILIKE ANY(${AUTOMATED_HARNESS_CLIENT_PATTERNS}::text[]))
    GROUP BY anon_id
  ` as Array<Record<string, unknown>>

  const summaries: AnonBehaviorSummary[] = rows.map(r => ({
    anonId: String(r.anon_id),
    country: String(r.country ?? ''),
    os: String(r.os ?? ''),
    client: String(r.client ?? ''),
    version: String(r.version ?? ''),
    inits: Number(r.inits ?? 0),
    starts: Number(r.starts ?? 0),
    tools: Number(r.tools ?? 0),
    gates: Number(r.gates ?? 0),
    spanSecs: Number(r.span_secs ?? 0),
  }))

  const byAnon = classifyScannerAnons(summaries)
  return {
    scannerAnonIds: [...byAnon.keys()],
    byAnon,
  }
}
