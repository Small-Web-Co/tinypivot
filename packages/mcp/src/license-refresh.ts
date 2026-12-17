import type { McpLicenseInfo } from './license.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inspectMcpLicenseKey, verifyActivationToken } from './license.js'

/**
 * Yearly licenses carry the end of the paid period. While the subscription is active, TinyPivot
 * swaps the key for a renewed one before it runs out, and keeps that copy next to its preferences.
 * Team licenses also report a one-way hash of this install once a day, so the buyer can be told
 * when more people use a key than it covers. Nothing is ever blocked over seats, and an offline
 * machine keeps working until the key's own end date.
 */
export const LICENSE_REFRESH_URL = 'https://tiny-pivot.com/api/license-refresh'
export const LICENSE_ACTIVATE_URL = 'https://tiny-pivot.com/api/license-activate'
export const LICENSE_DEACTIVATE_URL = 'https://tiny-pivot.com/api/license-deactivate'

const DAY_MS = 86_400_000
const HEARTBEAT_DAYS = 7
const RENEW_WITHIN_DAYS = 30
const TIMEOUT_MS = 5000

interface SavedLicense {
  key?: string
  checkedAt?: number
}

export function licenseStorePath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config')
  return path.join(base, 'tinypivot', 'license.json')
}

function readSaved(file: string): SavedLicense {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as SavedLicense
  }
  catch {
    return {}
  }
}

function writeSaved(file: string, saved: SavedLicense): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(saved)}\n`, { mode: 0o600 })
  }
  catch {
    // A read-only home only means the renewal is fetched again next time.
  }
}

/** The key to use: a renewed copy of the configured key when one is saved and lasts longer. */
export function effectiveLicenseKey(configured: string | undefined, file = licenseStorePath()): string | undefined {
  const saved = configured ? readSaved(file).key : undefined
  if (!configured || !saved || saved === configured)
    return configured
  const current = inspectMcpLicenseKey(configured)
  const renewed = inspectMcpLicenseKey(saved)
  const sameLicense = Boolean(current.licenseId) && current.licenseId === renewed.licenseId
  return sameLicense && renewed.status === 'mcp' && renewed.expiry! > (current.expiry ?? '') ? saved : configured
}

function daysUntil(expiry: string, now: Date): number {
  const end = Date.UTC(Number(expiry.slice(0, 4)), Number(expiry.slice(4, 6)) - 1, Number(expiry.slice(6, 8)))
  return (end - now.getTime()) / DAY_MS
}

/** Team keys check in once a day (for the seat count); other yearly keys only in their last month. */
export function shouldRefresh(info: McpLicenseInfo, lastCheck: number | undefined, now = new Date()): boolean {
  if (!info.licenseId?.startsWith('sub_') || !info.expiry)
    return false
  if (lastCheck && now.getTime() - lastCheck < DAY_MS)
    return false
  return info.typeCode === 'MCPT' || daysUntil(info.expiry, now) <= RENEW_WITHIN_DAYS
}

/** A per-license hash of this install: it counts seats without linking to telemetry or to the machine. */
export function installHash(anonId: string, licenseId: string): string {
  return crypto.createHash('sha256').update(`${licenseId}:${anonId}`).digest('hex').slice(0, 16)
}

interface RefreshReply {
  key?: string
  seats?: { used: number, limit: number }
  message?: string
}

function seatNotice(seats: RefreshReply['seats']): string | undefined {
  if (!seats || seats.used <= seats.limit)
    return undefined
  return `[tinypivot-mcp] Notice: this Team license was used on ${seats.used} installs in the last 30 days; it covers ${seats.limit} people. Add seats at https://tiny-pivot.com/pricing — nothing has been switched off.`
}

function renewalNotice(reply: RefreshReply, info: McpLicenseInfo, now?: Date): string | undefined {
  const renewed = reply.key ? inspectMcpLicenseKey(reply.key, { now }) : undefined
  if (!renewed || renewed.status !== 'mcp' || renewed.licenseId !== info.licenseId || renewed.expiry! <= info.expiry!)
    return undefined
  const day = `${renewed.expiry!.slice(0, 4)}-${renewed.expiry!.slice(4, 6)}-${renewed.expiry!.slice(6, 8)}`
  return info.status === 'expired'
    ? `[tinypivot-mcp] License renewed through ${day}. Restart your agent to switch Pro back on.`
    : `[tinypivot-mcp] License renewed through ${day}.`
}

export interface RefreshOptions {
  anonId: string
  file?: string
  now?: Date
  url?: string
  fetchFn?: typeof fetch
}

/** Checks in with tiny-pivot.com when it is time; returns notices for stderr. Never throws. */
export async function refreshLicense(key: string | undefined, options: RefreshOptions): Promise<string[]> {
  const file = options.file ?? licenseStorePath()
  const info = inspectMcpLicenseKey(key, { now: options.now })
  const saved = readSaved(file)
  if (!key || process.env.TINYPIVOT_LICENSE_REFRESH === '0' || !shouldRefresh(info, saved.checkedAt, options.now))
    return []
  try {
    const res = await (options.fetchFn ?? fetch)(options.url ?? LICENSE_REFRESH_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, install: installHash(options.anonId, info.licenseId!) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const reply = await res.json().catch(() => ({})) as RefreshReply
    const renewal = res.ok ? renewalNotice(reply, info, options.now) : undefined
    writeSaved(file, { key: renewal ? reply.key : saved.key, checkedAt: (options.now ?? new Date()).getTime() })
    const message = res.ok ? undefined : reply.message && `[tinypivot-mcp] Notice: ${reply.message}`
    return [renewal, seatNotice(reply.seats), message].filter((n): n is string => Boolean(n))
  }
  catch {
    // Offline or tiny-pivot.com unreachable: try again next start; the key keeps working until it ends.
    return []
  }
}

interface SavedActivationEntry {
  token: string
  seats: number
  lastSeenAt: number
}

type SavedActivationStore = Record<string, SavedActivationEntry>

export function activationStorePath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config')
  return path.join(base, 'tinypivot', 'activation.json')
}

function readActivations(file: string): SavedActivationStore {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed as SavedActivationStore : {}
  }
  catch {
    return {}
  }
}

function writeActivations(file: string, store: SavedActivationStore): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 })
  }
  catch {
    // Read-only filesystem: activation will re-verify on next start.
  }
}

/** Stable, zero-PII 16-hex-char fingerprint for this machine (uses OS hardware ID when present, else host+home). */
export function getMachineHash(): string {
  let machineId = ''
  if (process.platform === 'linux') {
    for (const p of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      try {
        machineId = fs.readFileSync(p, 'utf8').trim()
        if (machineId)
          break
      }
      catch {}
    }
  }
  const basis = machineId
    ? `${process.platform}|${process.arch}|${machineId}`
    : `${process.platform}|${process.arch}|${os.hostname()}|${os.homedir()}`
  return crypto.createHash('sha256').update(`tinypivot-machine:${basis}`).digest('hex').slice(0, 16)
}

export function requiresMachineActivation(info: McpLicenseInfo): boolean {
  return info.status === 'mcp' && Boolean(info.licenseId) && !info.licenseId!.startsWith('sub_')
}

export interface MachineActivationResult {
  ok: boolean
  blocked?: boolean
  cached?: boolean
  offlineFallback?: boolean
  seats?: number
  activeSeats?: number
  message?: string
}

export interface MachineActivationOptions {
  file?: string
  machineHash?: string
  url?: string
  now?: Date
  fetchFn?: typeof fetch
  publicKeyPem?: string
  timeoutMs?: number
}

interface ActivateApiResponse {
  ok?: boolean
  code?: string
  token?: string
  seats?: number
  activeSeats?: number
  removed?: boolean
  message?: string
}

/**
 * Ensures a purchased per-machine MCP key is activated on this machine.
 * Once activated, a signed `TPACT` token is cached locally so future runs work 100% offline.
 */
export async function ensureMachineActivated(
  key: string | undefined,
  options: MachineActivationOptions = {},
): Promise<MachineActivationResult> {
  const info = inspectMcpLicenseKey(key, { now: options.now, publicKeyPem: options.publicKeyPem })
  if (!key || !requiresMachineActivation(info))
    return { ok: true }
  if (process.env.TINYPIVOT_LICENSE_ACTIVATE === '0')
    return { ok: true, offlineFallback: true }

  const licenseId = info.licenseId!
  const machineHash = options.machineHash ?? getMachineHash()
  const file = options.file ?? activationStorePath()
  const nowMs = (options.now ?? new Date()).getTime()
  const store = readActivations(file)
  const cached = store[licenseId]
  const verified = cached
    ? verifyActivationToken(cached.token, licenseId, machineHash, { publicKeyPem: options.publicKeyPem })
    : null

  const endpoint = options.url ?? process.env.TINYPIVOT_ACTIVATE_URL?.trim() ?? LICENSE_ACTIVATE_URL
  const doFetch = options.fetchFn ?? fetch

  if (verified) {
    // Already activated on this machine — works 100% offline; refresh last_seen_at in background weekly.
    if (nowMs - (cached.lastSeenAt ?? 0) >= HEARTBEAT_DAYS * DAY_MS) {
      void doFetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key, machineHash, os: process.platform }),
        signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      }).then((res) => {
        if (res.ok) {
          store[licenseId] = { ...cached, lastSeenAt: nowMs }
          writeActivations(file, store)
        }
      }).catch(() => {})
    }
    return { ok: true, cached: true, seats: verified.seats }
  }

  try {
    const res = await doFetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, machineHash, os: process.platform }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 2500),
    })
    const reply = await res.json().catch(() => ({})) as ActivateApiResponse
    if (res.ok && reply.ok && reply.token) {
      const tokenCheck = verifyActivationToken(reply.token, licenseId, machineHash, { publicKeyPem: options.publicKeyPem })
      if (tokenCheck) {
        store[licenseId] = { token: reply.token, seats: tokenCheck.seats, lastSeenAt: nowMs }
        writeActivations(file, store)
        return { ok: true, seats: reply.seats ?? tokenCheck.seats, activeSeats: reply.activeSeats }
      }
    }
    if (res.status === 403 || reply.code === 'seat_limit' || reply.code === 'expired') {
      return {
        ok: false,
        blocked: true,
        seats: reply.seats,
        activeSeats: reply.activeSeats,
        message: reply.message || 'Machine seat limit reached for this license.',
      }
    }
    return { ok: true, offlineFallback: true }
  }
  catch {
    // Offline or firewall: allow provisional offline use until activation can complete.
    return { ok: true, offlineFallback: true }
  }
}

export async function deactivateMachineLicense(
  key: string | undefined,
  options: MachineActivationOptions = {},
): Promise<{ ok: boolean, removed?: boolean, seats?: number, activeSeats?: number, message?: string }> {
  const info = inspectMcpLicenseKey(key, { now: options.now, publicKeyPem: options.publicKeyPem })
  if (!key || info.status !== 'mcp') {
    return { ok: false, message: 'No valid TinyPivot MCP license key found to deactivate.' }
  }

  const machineHash = options.machineHash ?? getMachineHash()
  const file = options.file ?? activationStorePath()
  const store = readActivations(file)
  if (info.licenseId && store[info.licenseId]) {
    delete store[info.licenseId]
    writeActivations(file, store)
  }

  if (!requiresMachineActivation(info)) {
    return { ok: true, removed: true, seats: info.typeCode === 'MCPT' ? 5 : 1, activeSeats: 0 }
  }

  const endpoint = options.url ?? process.env.TINYPIVOT_DEACTIVATE_URL?.trim() ?? LICENSE_DEACTIVATE_URL
  try {
    const res = await (options.fetchFn ?? fetch)(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, machineHash }),
      signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
    })
    const reply = await res.json().catch(() => ({})) as ActivateApiResponse
    if (res.ok && reply.ok) {
      return { ok: true, removed: reply.removed, seats: reply.seats, activeSeats: reply.activeSeats }
    }
    return { ok: false, message: reply.message || `Deactivation failed (HTTP ${res.status}).` }
  }
  catch (err) {
    return { ok: false, message: `Could not reach tiny-pivot.com to deactivate: ${err instanceof Error ? err.message : String(err)}` }
  }
}
