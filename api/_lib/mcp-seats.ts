/**
 * Per-machine seat storage and signed offline activation tokens for TinyPivot MCP Pro.
 *
 * Purchased keys (`TP-MCPP.<licenseId>-<sig>-20991231`) activate once per machine against
 * Neon Postgres (`mcp_licenses` + `mcp_license_activations`). After activation, the server
 * returns a signed `TPACT.<licenseId>.<machineHash>.<seats>.<sig>` token that the MCP server
 * verifies 100% offline. Machines inactive for >30 days are automatically reclaimed if a seat
 * slot is needed, and `npx @smallwebco/tinypivot-mcp deactivate` frees a slot immediately.
 */

import type { IssuedLicense } from './license.js'
import { readLicenseKey, signLicensePayload } from './license.js'
import { getSqlClient } from './telemetry-store.js'

const MCP_TYPES = new Set(['MCPP', 'MCPT'])
const MACHINE_HASH_RE = /^[0-9a-f]{16}$/
const STALE_DAYS = 30

export const MCP_SEATS_SCHEMA_STATEMENTS = [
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
] as const

export interface McpSeatStore {
  ensureLicense: (licenseId: string, defaultSeats: number) => Promise<{ seats: number }>
  listActivations: (licenseId: string) => Promise<Array<{ machineHash: string, lastSeenAt: Date }>>
  touchActivation: (licenseId: string, machineHash: string, os?: string, label?: string) => Promise<void>
  insertActivation: (licenseId: string, machineHash: string, os?: string, label?: string) => Promise<void>
  deleteActivation: (licenseId: string, machineHash: string) => Promise<boolean>
}

export interface ActivationDeps {
  store?: McpSeatStore
  now?: Date
  readKey?: (key: string) => IssuedLicense | null
  signPayload?: (payload: string) => Promise<string>
}

export interface ActivationReply {
  status: number
  body: {
    ok: boolean
    code?: 'invalid_key' | 'invalid_machine' | 'expired' | 'seat_limit' | 'unavailable'
    token?: string
    seats?: number
    activeSeats?: number
    removed?: boolean
    message?: string
  }
}

let migratedSeats = false

async function runWithSchema<T>(fn: (sql: NonNullable<ReturnType<typeof getSqlClient>>) => Promise<T>): Promise<T> {
  const sql = getSqlClient()
  if (!sql)
    throw new Error('DATABASE_URL is not configured')
  try {
    return await fn(sql)
  }
  catch (err) {
    const code = (err as { code?: string } | null)?.code
    const msg = err instanceof Error ? err.message : String(err)
    if (!migratedSeats && (code === '42P01' || /relation .* does not exist/i.test(msg))) {
      migratedSeats = true
      for (const stmt of MCP_SEATS_SCHEMA_STATEMENTS)
        await sql.query(stmt)
      return await fn(sql)
    }
    throw err
  }
}

export async function upsertMcpLicense(input: {
  licenseId: string
  seats: number
  plan: string
  email?: string
  sessionId?: string
}): Promise<boolean> {
  const seats = Math.max(1, Math.min(100, Math.floor(input.seats || 1)))
  try {
    await runWithSchema(async (sql) => {
      await sql`
        INSERT INTO mcp_licenses (license_id, seats, plan, email, session_id, updated_at)
        VALUES (${input.licenseId}, ${seats}, ${input.plan}, ${input.email ?? null}, ${input.sessionId ?? null}, now())
        ON CONFLICT (license_id) DO UPDATE SET
          seats = GREATEST(mcp_licenses.seats, EXCLUDED.seats),
          plan = EXCLUDED.plan,
          email = COALESCE(EXCLUDED.email, mcp_licenses.email),
          session_id = COALESCE(EXCLUDED.session_id, mcp_licenses.session_id),
          updated_at = now()
      `
    })
    return true
  }
  catch (err) {
    console.error('[tinypivot-seats] failed to upsert license:', err instanceof Error ? err.message : String(err))
    return false
  }
}

function createNeonSeatStore(): McpSeatStore {
  return {
    async ensureLicense(licenseId, defaultSeats) {
      return runWithSchema(async (sql) => {
        const rows = await sql`
          INSERT INTO mcp_licenses (license_id, seats)
          VALUES (${licenseId}, ${defaultSeats})
          ON CONFLICT (license_id) DO NOTHING
          RETURNING seats
        ` as Array<{ seats: number }>
        if (rows[0])
          return { seats: Number(rows[0].seats) }
        const [existing] = await sql`
          SELECT seats FROM mcp_licenses WHERE license_id = ${licenseId}
        ` as Array<{ seats: number }>
        return { seats: Number(existing?.seats ?? defaultSeats) }
      })
    },
    async listActivations(licenseId) {
      return runWithSchema(async (sql) => {
        const rows = await sql`
          SELECT machine_hash, last_seen_at
          FROM mcp_license_activations
          WHERE license_id = ${licenseId}
          ORDER BY last_seen_at ASC
        ` as Array<{ machine_hash: string, last_seen_at: string }>
        return rows.map(r => ({
          machineHash: String(r.machine_hash),
          lastSeenAt: new Date(r.last_seen_at),
        }))
      })
    },
    async touchActivation(licenseId, machineHash, os, label) {
      await runWithSchema(async (sql) => {
        await sql`
          UPDATE mcp_license_activations
          SET last_seen_at = now(),
              os = COALESCE(${os ?? null}, os),
              label = COALESCE(${label ?? null}, label)
          WHERE license_id = ${licenseId} AND machine_hash = ${machineHash}
        `
      })
    },
    async insertActivation(licenseId, machineHash, os, label) {
      await runWithSchema(async (sql) => {
        await sql`
          INSERT INTO mcp_license_activations (license_id, machine_hash, os, label)
          VALUES (${licenseId}, ${machineHash}, ${os ?? null}, ${label ?? null})
          ON CONFLICT (license_id, machine_hash) DO UPDATE SET
            last_seen_at = now(),
            os = COALESCE(EXCLUDED.os, mcp_license_activations.os),
            label = COALESCE(EXCLUDED.label, mcp_license_activations.label)
        `
      })
    },
    async deleteActivation(licenseId, machineHash) {
      return runWithSchema(async (sql) => {
        const rows = await sql`
          DELETE FROM mcp_license_activations
          WHERE license_id = ${licenseId} AND machine_hash = ${machineHash}
          RETURNING machine_hash
        ` as Array<{ machine_hash: string }>
        return rows.length > 0
      })
    },
  }
}

export async function mintActivationToken(
  licenseId: string,
  machineHash: string,
  seats: number,
  signFn: (payload: string) => Promise<string> = signLicensePayload,
): Promise<string> {
  const payload = `TPACT|${licenseId}|${machineHash}|${seats}`
  const sig = await signFn(payload)
  return `TPACT.${licenseId}.${machineHash}.${seats}.${sig}`
}

function isExpiredYyyymmdd(expiry: string, now: Date): boolean {
  if (expiry === '20991231')
    return false
  const today = now.toISOString().slice(0, 10).replace(/-/g, '')
  return expiry < today
}

function sanitizeShort(value: unknown, maxLen = 32): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const clean = value.trim().replace(/[^\w .-]/g, '').slice(0, maxLen)
  return clean || undefined
}

export async function activateMachineSeat(
  body: { key?: unknown, machineHash?: unknown, os?: unknown, label?: unknown },
  deps: ActivationDeps = {},
): Promise<ActivationReply> {
  const now = deps.now ?? new Date()
  const key = typeof body.key === 'string' ? body.key.trim() : ''
  const machineHash = typeof body.machineHash === 'string' ? body.machineHash.trim().toLowerCase() : ''

  if (!MACHINE_HASH_RE.test(machineHash)) {
    return { status: 400, body: { ok: false, code: 'invalid_machine', message: 'Invalid machine fingerprint.' } }
  }

  const issued = key ? (deps.readKey ?? readLicenseKey)(key) : null
  if (!issued || !MCP_TYPES.has(issued.typeCode)) {
    return { status: 400, body: { ok: false, code: 'invalid_key', message: 'This is not a valid TinyPivot MCP license key.' } }
  }
  if (isExpiredYyyymmdd(issued.expiry, now)) {
    return { status: 403, body: { ok: false, code: 'expired', message: 'This license key has expired. Get a perpetual license at https://tiny-pivot.com/pricing.' } }
  }

  const defaultSeats = issued.typeCode === 'MCPT' ? 5 : 1
  const signFn = deps.signPayload ?? signLicensePayload

  // Legacy dev/manual keys without a purchase id or active subscriptions bypass hard seat DB checks.
  if (!issued.licenseId || issued.licenseId.startsWith('sub_')) {
    const id = issued.licenseId ?? 'legacy'
    const token = await mintActivationToken(id, machineHash, defaultSeats, signFn)
    return { status: 200, body: { ok: true, token, seats: defaultSeats, activeSeats: 1 } }
  }

  const store = deps.store ?? createNeonSeatStore()
  const os = sanitizeShort(body.os, 20)
  const label = sanitizeShort(body.label, 48)
  const { seats } = await store.ensureLicense(issued.licenseId, defaultSeats)
  const activations = await store.listActivations(issued.licenseId)

  if (activations.some(a => a.machineHash === machineHash)) {
    await store.touchActivation(issued.licenseId, machineHash, os, label)
    const token = await mintActivationToken(issued.licenseId, machineHash, seats, signFn)
    return { status: 200, body: { ok: true, token, seats, activeSeats: activations.length } }
  }

  // Reclaim stale machines (>30d inactive) if all slots are currently full.
  let activeCount = activations.length
  if (activeCount >= seats) {
    const cutoff = now.getTime() - STALE_DAYS * 86_400_000
    for (const row of activations) {
      if (activeCount < seats)
        break
      if (row.lastSeenAt.getTime() < cutoff) {
        const deleted = await store.deleteActivation(issued.licenseId, row.machineHash)
        if (deleted)
          activeCount--
      }
    }
  }

  if (activeCount >= seats) {
    const pluralSeat = seats === 1 ? 'machine seat' : 'machine seats'
    return {
      status: 403,
      body: {
        ok: false,
        code: 'seat_limit',
        seats,
        activeSeats: activeCount,
        message: `All ${seats} ${pluralSeat} for this license are active. Run "npx @smallwebco/tinypivot-mcp deactivate" on an old machine to free a slot, or add seats at https://tiny-pivot.com/pricing.`,
      },
    }
  }

  await store.insertActivation(issued.licenseId, machineHash, os, label)
  const token = await mintActivationToken(issued.licenseId, machineHash, seats, signFn)
  return { status: 200, body: { ok: true, token, seats, activeSeats: activeCount + 1 } }
}

export async function deactivateMachineSeat(
  body: { key?: unknown, machineHash?: unknown },
  deps: ActivationDeps = {},
): Promise<ActivationReply> {
  const key = typeof body.key === 'string' ? body.key.trim() : ''
  const machineHash = typeof body.machineHash === 'string' ? body.machineHash.trim().toLowerCase() : ''

  if (!MACHINE_HASH_RE.test(machineHash)) {
    return { status: 400, body: { ok: false, code: 'invalid_machine', message: 'Invalid machine fingerprint.' } }
  }

  const issued = key ? (deps.readKey ?? readLicenseKey)(key) : null
  if (!issued || !MCP_TYPES.has(issued.typeCode)) {
    return { status: 400, body: { ok: false, code: 'invalid_key', message: 'This is not a valid TinyPivot MCP license key.' } }
  }

  const defaultSeats = issued.typeCode === 'MCPT' ? 5 : 1
  if (!issued.licenseId || issued.licenseId.startsWith('sub_')) {
    return { status: 200, body: { ok: true, removed: true, seats: defaultSeats, activeSeats: 0 } }
  }

  const store = deps.store ?? createNeonSeatStore()
  const { seats } = await store.ensureLicense(issued.licenseId, defaultSeats)
  const removed = await store.deleteActivation(issued.licenseId, machineHash)
  const remaining = await store.listActivations(issued.licenseId)
  return {
    status: 200,
    body: { ok: true, removed, seats, activeSeats: remaining.length },
  }
}
