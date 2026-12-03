/**
 * TinyPivot Core - License Management
 * Framework-agnostic license validation logic
 *
 * Uses ECDSA P-256 asymmetric cryptography:
 * - Licenses are SIGNED with a private key (kept secret)
 * - Licenses are VERIFIED with a public key (embedded here)
 */
import type { LicenseInfo, LicenseType } from '../types/index.js'

const FREE_LICENSE: LicenseInfo = {
  type: 'free',
  isValid: true,
  features: {
    pivot: true, // Free tier includes pivot with sum aggregation
    advancedAggregations: false, // Pro: all aggregations beyond sum
    percentageMode: false,
    sessionPersistence: false,
    noWatermark: false,
    charts: true, // Core charts included in Free tier
    aiAnalyst: false, // AI Data Analyst is Pro only
    drillThrough: false, // Drill-through is Pro only
    xlsxExport: false, // XLSX export is Pro only
  },
}

const INVALID_LICENSE: LicenseInfo = {
  type: 'free',
  isValid: false,
  features: {
    pivot: true, // Free tier includes pivot with sum aggregation
    advancedAggregations: false,
    percentageMode: false,
    sessionPersistence: false,
    noWatermark: false,
    charts: true, // Core charts remain available on free fallback
    aiAnalyst: false,
    drillThrough: false,
    xlsxExport: false,
  },
}

const DEMO_LICENSE: LicenseInfo = {
  type: 'free',
  isValid: true,
  features: {
    pivot: true,
    advancedAggregations: true,
    percentageMode: true,
    sessionPersistence: true,
    noWatermark: false, // Still show watermark in demo
    charts: true, // Demo can use charts
    aiAnalyst: true, // Demo can use AI Analyst
    drillThrough: true, // Demo can use drill-through
    xlsxExport: true, // Demo can use XLSX export
  },
}

// Public key for license verification (ECDSA P-256)
// This is safe to embed - it can only VERIFY signatures, not create them
export const LICENSE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE436rfGofder4lfo4UHsRF2M88Gs0
zLsikg2H9GMkL8hLGuOtnGMpVfLRlc7cD8FdkPBBRgiQ8UFnG8hm+nMIug==
-----END PUBLIC KEY-----`

export interface ParsedLicenseKey {
  typeCode: string
  /** Which purchase the key belongs to (a Stripe subscription or payment id), on keys issued since MCP 0.9.2. */
  licenseId?: string
  signature: string
  expiry: string
  payload: string
}

/** A license id rides inside the signed type segment (`MCPT.sub_123`), so it cannot be changed. */
const LICENSE_ID = /^\w{1,64}$/

/**
 * Parse a TinyPivot license key (`TP-{TYPE}-{SIGNATURE}-{YYYYMMDD}`).
 * Returns null if the structural format is invalid.
 */
export function parseLicenseKey(key: string): ParsedLicenseKey | null {
  if (!key || !key.startsWith('TP-')) {
    return null
  }

  const lastDashIdx = key.lastIndexOf('-')
  if (lastDashIdx === -1 || key.length - lastDashIdx !== 9) {
    return null
  }
  const expiry = key.slice(lastDashIdx + 1)
  if (!/^\d{8}$/.test(expiry)) {
    return null
  }

  const withoutPrefix = key.slice(3)
  const secondDashIdx = withoutPrefix.indexOf('-')
  if (secondDashIdx === -1) {
    return null
  }
  const typeSegment = withoutPrefix.slice(0, secondDashIdx)
  const signature = withoutPrefix.slice(secondDashIdx + 1, withoutPrefix.lastIndexOf('-'))
  const [typeCode, licenseId, ...extra] = typeSegment.split('.')
  if (!typeCode || !signature || extra.length > 0 || (licenseId !== undefined && !LICENSE_ID.test(licenseId))) {
    return null
  }

  return {
    typeCode,
    ...(licenseId ? { licenseId } : {}),
    signature,
    expiry,
    payload: `TP-${typeSegment}-${expiry}`,
  }
}

/**
 * Parse the YYYYMMDD segment into a UTC end-of-day Date, or null if invalid.
 */
export function parseLicenseExpiryDate(expiry: string): Date | null {
  if (!/^\d{8}$/.test(expiry)) {
    return null
  }
  const year = Number.parseInt(expiry.slice(0, 4), 10)
  const month = Number.parseInt(expiry.slice(4, 6), 10)
  const day = Number.parseInt(expiry.slice(6, 8), 10)
  const date = new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 999))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null
  }
  return date
}

/**
 * Check whether an embedded expiry date has passed. `20991231` is treated as perpetual.
 */
export function isLicenseExpired(expiry: string, now: Date = new Date()): boolean {
  if (expiry === '20991231') {
    return false
  }
  const expiresAt = parseLicenseExpiryDate(expiry)
  if (!expiresAt) {
    return true
  }
  return expiresAt.getTime() < now.getTime()
}

/**
 * Convert base64 (or URL-safe base64) to Uint8Array
 */
function base64ToUint8Array(base64: string): Uint8Array {
  // Convert URL-safe base64 to standard base64
  let standardBase64 = base64.replace(/-/g, '+').replace(/_/g, '/')
  // Add padding if needed
  while (standardBase64.length % 4) {
    standardBase64 += '='
  }

  const binaryString = atob(standardBase64)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }
  return bytes
}

/**
 * Convert DER-encoded ECDSA signature to raw format (r || s)
 * Web Crypto API expects raw format, but Node.js produces DER format
 */
function derToRaw(der: Uint8Array): Uint8Array {
  // DER format: 0x30 [length] 0x02 [r-length] [r] 0x02 [s-length] [s]
  if (der[0] !== 0x30) {
    throw new Error('Invalid DER signature')
  }

  let offset = 2 // Skip 0x30 and length byte

  // Read r
  if (der[offset] !== 0x02)
    throw new Error('Invalid DER signature')
  offset++
  const rLen = der[offset]
  offset++
  let r = der.slice(offset, offset + rLen)
  offset += rLen

  // Read s
  if (der[offset] !== 0x02)
    throw new Error('Invalid DER signature')
  offset++
  const sLen = der[offset]
  offset++
  let s = der.slice(offset, offset + sLen)

  // For P-256, r and s should each be 32 bytes
  // Remove leading zero padding if present (used for positive sign in DER)
  if (r.length === 33 && r[0] === 0)
    r = r.slice(1)
  if (s.length === 33 && s[0] === 0)
    s = s.slice(1)

  // Pad to 32 bytes if shorter
  const padR = new Uint8Array(32)
  const padS = new Uint8Array(32)
  padR.set(r, 32 - r.length)
  padS.set(s, 32 - s.length)

  // Concatenate r || s
  const raw = new Uint8Array(64)
  raw.set(padR, 0)
  raw.set(padS, 32)

  return raw
}

/**
 * ECDSA P-256 verification via @noble/curves (pure JS fallback)
 * Used when SubtleCrypto is unavailable (e.g. browser on plain HTTP)
 */
async function verifySignatureNoble(
  rawSig: Uint8Array,
  msgBytes: Uint8Array,
  spkiBytes: Uint8Array,
): Promise<boolean> {
  const { p256 } = await import('@noble/curves/p256')
  // SPKI for P-256 has a fixed 26-byte header; raw key starts at offset 26
  const rawPublicKey = spkiBytes.slice(26)
  // prehash: true makes noble SHA-256 hash the message before verifying,
  // matching Web Crypto's { name: 'ECDSA', hash: 'SHA-256' } behavior
  return p256.verify(rawSig, msgBytes, rawPublicKey, { prehash: true })
}

/**
 * SHA-256 hashing via @noble/hashes (pure JS fallback)
 * Used when SubtleCrypto is unavailable (e.g. browser on plain HTTP)
 */
async function hashSecretNoble(secret: string): Promise<string> {
  const { sha256 } = await import('@noble/hashes/sha256')
  const data = new TextEncoder().encode(secret)
  const hash = sha256(data)
  return Array.from(hash).map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase()
}

/**
 * Cached SubtleCrypto instance (undefined = not yet checked)
 */
let subtleCryptoCache: SubtleCrypto | null | undefined

/**
 * Get a SubtleCrypto instance, falling back to Node.js webcrypto for SSR
 */
async function getSubtleCrypto(): Promise<SubtleCrypto | null> {
  if (subtleCryptoCache !== undefined)
    return subtleCryptoCache

  if (globalThis.crypto?.subtle) {
    subtleCryptoCache = globalThis.crypto.subtle
    return subtleCryptoCache
  }

  try {
    // Node.js / SSR fallback
    const nodeCrypto = await import('node:crypto')
    const subtle = (nodeCrypto as any).webcrypto?.subtle as SubtleCrypto | undefined
    if (subtle) {
      subtleCryptoCache = subtle
      return subtleCryptoCache
    }
  }
  catch {}

  subtleCryptoCache = null
  return null
}

/**
 * @internal
 */
export function _resetCryptoState(forcedValue?: SubtleCrypto | null): void {
  // undefined = re-detect on next call, null = force "no crypto available"
  subtleCryptoCache = forcedValue
  insecureContextWarned = false
}

let insecureContextWarned = false

/**
 * Log a one-time info message when crypto.subtle is unavailable (plain HTTP)
 * Not a blocker since @noble/curves provides a pure JS fallback.
 */
function warnInsecureContext(): void {
  if (insecureContextWarned)
    return
  insecureContextWarned = true

  console.info(
    '[TinyPivot] crypto.subtle is not available — using pure JS crypto fallback.\n'
    + 'This typically happens when serving over plain HTTP. For best performance, consider:\n'
    + '  1. Serve your app over HTTPS (recommended for production)\n'
    + '  2. Access via localhost (e.g. http://localhost:3000)\n'
    + '  3. Use a self-signed certificate for internal IPs',
  )
}

/**
 * Import the public key for verification
 */
async function importPublicKey(): Promise<CryptoKey | null> {
  try {
    const subtle = await getSubtleCrypto()
    if (!subtle) {
      return null
    }

    // Convert PEM to binary
    const pemContents = LICENSE_PUBLIC_KEY_PEM
      .replace('-----BEGIN PUBLIC KEY-----', '')
      .replace('-----END PUBLIC KEY-----', '')
      .replace(/\s/g, '')

    const binaryKey = base64ToUint8Array(pemContents)

    return await subtle.importKey(
      'spki',
      new Uint8Array(binaryKey).buffer,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    )
  }
  catch {
    return null
  }
}

/**
 * Get SPKI bytes from the embedded PEM public key
 */
function getSpkiBytes(): Uint8Array {
  const pemContents = LICENSE_PUBLIC_KEY_PEM
    .replace('-----BEGIN PUBLIC KEY-----', '')
    .replace('-----END PUBLIC KEY-----', '')
    .replace(/\s/g, '')
  return base64ToUint8Array(pemContents)
}

/**
 * ECDSA P-256 signature verification
 * Verifies that the license was signed with our private key
 * Falls back to @noble/curves when SubtleCrypto is unavailable
 */
async function verifyPayload(
  payload: string,
  signature: string,
): Promise<boolean> {
  const encoder = new TextEncoder()
  const msgData = encoder.encode(payload)
  const derSig = base64ToUint8Array(signature)

  const subtle = await getSubtleCrypto()
  if (!subtle) {
    // Fall back to @noble/curves pure JS implementation
    warnInsecureContext()
    try {
      const rawSig = derToRaw(derSig)
      const spkiBytes = getSpkiBytes()
      return await verifySignatureNoble(rawSig, msgData, spkiBytes)
    }
    catch {
      return false
    }
  }

  try {
    const rawSig = derToRaw(derSig)
    const publicKey = await importPublicKey()
    if (!publicKey)
      return false

    return await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      new Uint8Array(rawSig).buffer,
      msgData,
    )
  }
  catch {
    return false
  }
}

/**
 * Validate a license key and extract info
 *
 * TinyPivot licenses are perpetual.
 * The trailing date remains part of the key format, but it does not disable features.
 */
export async function validateLicenseKey(key: string): Promise<LicenseInfo> {
  // Free tier - no key needed
  if (!key || key === '') {
    return FREE_LICENSE
  }

  const parsed = parseLicenseKey(key)
  if (!parsed) {
    return INVALID_LICENSE
  }

  // Verify cryptographic signature
  const isValidSignature = await verifyPayload(parsed.payload, parsed.signature)
  if (!isValidSignature) {
    return INVALID_LICENSE
  }

  const expiresAt = parseLicenseExpiryDate(parsed.expiry)
  if (!expiresAt) {
    return INVALID_LICENSE
  }

  // Determine license type
  let type: LicenseType = 'free'
  if (parsed.typeCode === 'PRO1')
    type = 'pro-single'
  else if (parsed.typeCode === 'PROU')
    type = 'pro-unlimited'
  else if (parsed.typeCode === 'PROT')
    type = 'pro-team'
  else if (parsed.typeCode === 'MCPP')
    type = 'mcp-pro'
  else if (parsed.typeCode === 'MCPT')
    type = 'mcp-team'

  if ((type === 'mcp-pro' || type === 'mcp-team') && isLicenseExpired(parsed.expiry)) {
    return INVALID_LICENSE
  }

  // UI library licenses remain perpetual; MCP licenses with 20991231 also never expire.
  return {
    type,
    isValid: true,
    expiresAt,
    features: {
      pivot: true,
      advancedAggregations: type !== 'free',
      percentageMode: type !== 'free',
      sessionPersistence: type !== 'free',
      noWatermark: type !== 'free',
      charts: true,
      aiAnalyst: type !== 'free',
      drillThrough: type !== 'free',
      xlsxExport: type !== 'free',
    },
  }
}

/**
 * @deprecated No longer needed - license verification now uses asymmetric cryptography.
 * Kept for backwards compatibility but does nothing.
 */
export function configureLicenseSecret(_secret: string): void {
  // No-op: Asymmetric verification doesn't need a shared secret
  console.warn('[TinyPivot] configureLicenseSecret() is deprecated and no longer needed.')
}

// Hardcoded SHA-256 hash of the demo secret (legacy secret-based demo mode)
const DEMO_SECRET_HASH = 'A48AA0618518D3E62F31FCFCA2DD2B86E7FE0863E2F90756FB0A960AE7A51583'

// Prefix for server-minted demo tokens
const DEMO_TOKEN_PREFIX = 'TPDEMO'

/**
 * Decode a base64url string to UTF-8.
 */
function decodeBase64Url(value: string): string {
  let standardBase64 = value.replace(/-/g, '+').replace(/_/g, '/')
  while (standardBase64.length % 4) {
    standardBase64 += '='
  }

  const binaryString = atob(standardBase64)
  const bytes = new Uint8Array(binaryString.length)
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i)
  }

  return new TextDecoder().decode(bytes)
}

/**
 * The current page origin, when running in a browser.
 */
function getCurrentOrigin(): string | null {
  const location = (globalThis as { location?: { origin?: unknown } }).location
  const origin = location?.origin
  if (typeof origin === 'string' && origin.length > 0 && origin !== 'null') {
    return origin
  }
  return null
}

/**
 * Verify a server-minted demo token.
 *
 * Format: `TPDEMO.<expiry>.<base64url(origin)>.<signature>`
 * Payload: `TPDEMO|<expiry>|<origin>`
 */
async function verifyDemoToken(token: string): Promise<LicenseInfo | null> {
  const parts = token.split('.')
  if (parts.length !== 4 || parts[0] !== DEMO_TOKEN_PREFIX) {
    return null
  }

  const expiryStr = parts[1]
  const expiry = Number.parseInt(expiryStr, 10)
  if (!Number.isFinite(expiry) || expiry <= Date.now()) {
    return null
  }

  let origin: string
  try {
    origin = decodeBase64Url(parts[2])
  }
  catch {
    return null
  }

  // The token only unlocks the site it was minted for. In non-browser
  // environments (SSR, tests) there is no origin to compare against.
  const currentOrigin = getCurrentOrigin()
  if (currentOrigin && origin !== currentOrigin) {
    return null
  }

  const valid = await verifyPayload(
    `${DEMO_TOKEN_PREFIX}|${expiryStr}|${origin}`,
    parts[3],
  )

  return valid ? DEMO_LICENSE : null
}

/**
 * Hash a string using SHA-256 (async for Web Crypto API)
 */
async function hashSecret(secret: string): Promise<string> {
  try {
    const subtle = await getSubtleCrypto()
    if (!subtle) {
      // Fall back to @noble/hashes pure JS implementation
      warnInsecureContext()
      return await hashSecretNoble(secret)
    }

    const encoder = new TextEncoder()
    const data = encoder.encode(secret)
    const hashBuffer = await subtle.digest('SHA-256', data)
    const hashArray = Array.from(new Uint8Array(hashBuffer))
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase()
  }
  catch {
    return ''
  }
}

/**
 * Validate a demo secret or a server-minted demo token and return demo
 * license info if valid. Returns null if invalid.
 *
 * - `TPDEMO.…` tokens are signed with the license private key, bound to the
 *   requesting origin, and expire.
 * - Legacy secrets are still accepted (SHA-256 compared to a hardcoded hash).
 */
export async function getDemoLicenseInfo(secret?: string): Promise<LicenseInfo | null> {
  if (!secret) {
    return null
  }

  if (secret.startsWith(`${DEMO_TOKEN_PREFIX}.`)) {
    return verifyDemoToken(secret)
  }

  const hash = await hashSecret(secret)
  if (hash !== DEMO_SECRET_HASH) {
    return null
  }

  return DEMO_LICENSE
}

/**
 * Get free license info
 */
export function getFreeLicenseInfo(): LicenseInfo {
  return FREE_LICENSE
}

/**
 * Check if license allows pivot feature
 */
export function canUsePivot(info: LicenseInfo): boolean {
  return info.features.pivot
}

/**
 * Check if license allows chart builder feature
 */
export function canUseCharts(info: LicenseInfo): boolean {
  return info.features.charts
}

/**
 * Check if license allows AI Data Analyst feature
 */
export function canUseAIAnalyst(info: LicenseInfo): boolean {
  return info.features.aiAnalyst
}

/**
 * Check if license allows drill-through feature
 */
export function canUseDrillThrough(info: LicenseInfo): boolean {
  return info.features.drillThrough
}

/**
 * Check if license allows XLSX export feature
 */
export function canUseXlsxExport(info: LicenseInfo): boolean {
  return info.features.xlsxExport
}

/**
 * Check if license is pro (any tier)
 */
export function isPro(info: LicenseInfo): boolean {
  return info.isValid && info.type !== 'free'
}

/**
 * Check if watermark should be shown
 */
export function shouldShowWatermark(info: LicenseInfo, isDemo: boolean): boolean {
  return isDemo || !info.features.noWatermark
}

/**
 * Log pro requirement warning
 */
export function logProRequired(feature: string): void {
  console.warn(
    `[TinyPivot] "${feature}" requires a Pro license. `
    + `Visit https://tiny-pivot.com/pricing?product=ui to upgrade.`,
  )
}
