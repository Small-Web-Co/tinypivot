/**
 * Opt-in product-update subscribers (separate from anonymous zero-PII telemetry).
 *
 * Persists normalized emails in Neon Postgres (`update_subscribers`) with a
 * high-entropy one-click unsubscribe token, and mirrors subscribe/unsubscribe
 * status to Resend Global Contacts (`RESEND_API_KEY`, plus optional
 * `RESEND_SEGMENT_ID` / `RESEND_AUDIENCE_ID`). Never accepts or stores `anonId`.
 */

import crypto from 'node:crypto'
import { cleanToken, getSqlClient } from './telemetry-store.js'

const ALLOWED_SOURCES = new Set(['mcp_init', 'docs', 'studio', 'cli', 'mobile_install'] as const)
const ALLOWED_TIERS = new Set(['free', 'pro'] as const)
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const UNSUBSCRIBE_TOKEN_RE = /^[\w-]{16,128}$/

export type SubscribeSource = 'mcp_init' | 'docs' | 'studio' | 'cli' | 'mobile_install'
export type SubscribeTier = 'free' | 'pro'
export type InstallOptionId = 'init' | 'claude-code' | 'plugin' | 'pi' | 'cursor'

const INSTALL_OPTION_COMMANDS: Record<InstallOptionId, { label: string, lines: string[] }> = {
  'init': {
    label: 'Any harness (Claude Code, Claude Desktop, Cursor, Antigravity, OpenCode, Codex & pi)',
    lines: ['npx @smallwebco/tinypivot-mcp@latest init'],
  },
  'claude-code': {
    label: 'Claude Code',
    lines: ['claude mcp add tinypivot -- npx -y @smallwebco/tinypivot-mcp@latest'],
  },
  'plugin': {
    label: 'Claude Code / Desktop Plugin',
    lines: [
      '/plugin marketplace add Small-Web-Co/tinypivot',
      '/plugin install tinypivot@tinypivot',
    ],
  },
  'pi': {
    label: 'pi',
    lines: ['npx @smallwebco/tinypivot-mcp@latest init --targets=pi'],
  },
  'cursor': {
    label: 'Cursor',
    lines: ['npx @smallwebco/tinypivot-mcp@latest init --targets=cursor'],
  },
}

export interface SubscribeInput {
  email: string
  source: SubscribeSource
  tier: SubscribeTier
  version?: string
  country?: string
  optionId?: InstallOptionId
}

export interface UpsertSubscriberResult {
  persisted: boolean
  email: string
  unsubscribeToken: string
  isNew: boolean
}

export interface UnsubscribeResult {
  found: boolean
  email?: string
}

export interface ResendSyncResult {
  synced: boolean
  status?: number
  reason?: string
}

export const SUBSCRIBERS_SCHEMA_STATEMENTS = [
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
  `CREATE INDEX IF NOT EXISTS idx_update_subscribers_active
    ON update_subscribers (subscribed_at DESC)
    WHERE unsubscribed_at IS NULL`,
] as const

export function normalizeSubscriberEmail(raw: unknown): string | null {
  if (typeof raw !== 'string')
    return null
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed || trimmed.length > 254)
    return null
  if (/[\r\n]/.test(trimmed))
    return null
  return EMAIL_RE.test(trimmed) ? trimmed : null
}

export function parseSubscribePayload(
  rawBody: unknown,
  countryHeader?: unknown,
): SubscribeInput | null {
  const body = (rawBody && typeof rawBody === 'object') ? rawBody as Record<string, unknown> : {}
  const email = normalizeSubscriberEmail(body.email)
  if (!email)
    return null

  const source: SubscribeSource = typeof body.source === 'string' && ALLOWED_SOURCES.has(body.source as SubscribeSource)
    ? body.source as SubscribeSource
    : 'mcp_init'

  const tier: SubscribeTier = typeof body.tier === 'string' && ALLOWED_TIERS.has(body.tier as SubscribeTier)
    ? body.tier as SubscribeTier
    : 'free'

  const rawOption = typeof body.optionId === 'string' ? body.optionId.trim().toLowerCase() : ''
  const optionId: InstallOptionId | undefined = rawOption in INSTALL_OPTION_COMMANDS
    ? rawOption as InstallOptionId
    : undefined

  return {
    email,
    source,
    tier,
    version: cleanToken(body.version, 20),
    country: cleanToken(countryHeader, 8),
    ...(optionId ? { optionId } : {}),
  }
}

export function isValidUnsubscribeToken(raw: unknown): raw is string {
  return typeof raw === 'string' && UNSUBSCRIBE_TOKEN_RE.test(raw)
}

export function generateUnsubscribeToken(): string {
  return crypto.randomBytes(24).toString('base64url')
}

export interface UpsertSubscriberDeps {
  databaseUrl?: string
  tokenFactory?: () => string
  upsert?: (input: SubscribeInput, token: string) => Promise<{ unsubscribeToken: string, isNew: boolean }>
}

export async function upsertSubscriber(
  input: SubscribeInput,
  deps: UpsertSubscriberDeps = {},
): Promise<UpsertSubscriberResult> {
  const token = (deps.tokenFactory ?? generateUnsubscribeToken)()

  if (deps.upsert) {
    const res = await deps.upsert(input, token)
    return { persisted: true, email: input.email, unsubscribeToken: res.unsubscribeToken, isNew: res.isNew }
  }

  const sql = getSqlClient(deps.databaseUrl)
  if (!sql) {
    return { persisted: false, email: input.email, unsubscribeToken: token, isNew: true }
  }

  const [row] = await sql`
    INSERT INTO update_subscribers (
      email, source, tier, version, country, unsubscribe_token
    ) VALUES (
      ${input.email},
      ${input.source},
      ${input.tier},
      ${input.version ?? null},
      ${input.country ?? null},
      ${token}
    )
    ON CONFLICT (email) DO UPDATE SET
      source = EXCLUDED.source,
      tier = EXCLUDED.tier,
      version = COALESCE(EXCLUDED.version, update_subscribers.version),
      country = COALESCE(EXCLUDED.country, update_subscribers.country),
      unsubscribed_at = NULL,
      updated_at = now()
    RETURNING unsubscribe_token, (xmax = 0) AS is_new
  ` as Array<{ unsubscribe_token: string, is_new: boolean }>

  return {
    persisted: true,
    email: input.email,
    unsubscribeToken: row?.unsubscribe_token ?? token,
    isNew: Boolean(row?.is_new ?? true),
  }
}

export interface UnsubscribeDeps {
  databaseUrl?: string
  markUnsubscribed?: (token: string) => Promise<string | null>
}

export async function unsubscribeByToken(
  token: string,
  deps: UnsubscribeDeps = {},
): Promise<UnsubscribeResult> {
  if (!isValidUnsubscribeToken(token))
    return { found: false }

  if (deps.markUnsubscribed) {
    const email = await deps.markUnsubscribed(token)
    return email ? { found: true, email } : { found: false }
  }

  const sql = getSqlClient(deps.databaseUrl)
  if (!sql)
    return { found: false }

  const [row] = await sql`
    UPDATE update_subscribers
    SET unsubscribed_at = COALESCE(unsubscribed_at, now()),
        updated_at = now()
    WHERE unsubscribe_token = ${token}
    RETURNING email
  ` as Array<{ email?: string }>

  return row?.email ? { found: true, email: row.email } : { found: false }
}

export interface ResendSyncDeps {
  apiKey?: string
  segmentId?: string
  fetchImpl?: typeof fetch
  onError?: (err: unknown) => void
}

async function addContactToSegment(
  email: string,
  segmentId: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<void> {
  const segRes = await fetchImpl(
    `https://api.resend.com/contacts/${encodeURIComponent(email)}/segments/${encodeURIComponent(segmentId)}`,
    {
      method: 'POST',
      headers,
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(4000) : undefined,
    },
  )
  if (!segRes.ok && segRes.status !== 409) {
    throw new Error(`Resend segment assign HTTP ${segRes.status}`)
  }
}

/**
 * Mirror subscription state to Resend Global Contacts (best-effort).
 * Never throws; returns `{ synced: false }` when unconfigured or unreachable.
 */
export async function syncResendContact(
  email: string,
  unsubscribed: boolean,
  deps: ResendSyncDeps = {},
): Promise<ResendSyncResult> {
  const apiKey = deps.apiKey ?? process.env.RESEND_API_KEY?.trim()
  if (!apiKey)
    return { synced: false, reason: 'RESEND_API_KEY not configured' }

  const segmentId = deps.segmentId
    ?? process.env.RESEND_SEGMENT_ID?.trim()
    ?? process.env.RESEND_AUDIENCE_ID?.trim()
  const fetchImpl = deps.fetchImpl ?? fetch
  const headers = {
    'Authorization': `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  }
  const timeout = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(4000) : undefined

  try {
    if (unsubscribed) {
      const res = await fetchImpl(`https://api.resend.com/contacts/${encodeURIComponent(email)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ unsubscribed: true }),
        signal: timeout,
      })
      return { synced: res.ok, status: res.status }
    }

    const createRes = await fetchImpl('https://api.resend.com/contacts', {
      method: 'POST',
      headers,
      body: JSON.stringify({ email, unsubscribed: false }),
      signal: timeout,
    })

    let ok = createRes.ok
    let status = createRes.status

    if (!ok && (status === 409 || status === 422)) {
      const patchRes = await fetchImpl(`https://api.resend.com/contacts/${encodeURIComponent(email)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ unsubscribed: false }),
        signal: timeout,
      })
      ok = patchRes.ok
      status = patchRes.status
    }

    if (ok && segmentId) {
      await addContactToSegment(email, segmentId, headers, fetchImpl)
    }

    return { synced: ok, status }
  }
  catch (err) {
    if (deps.onError)
      deps.onError(err)
    else
      console.error('[tinypivot-subscribe] Resend sync failed:', err instanceof Error ? err.message : String(err))
    return { synced: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

export interface InstallReminderEmailResult {
  sent: boolean
  id?: string
  reason?: string
}

export function buildInstallReminderEmail(
  optionId: InstallOptionId = 'init',
  unsubscribeToken?: string,
): { subject: string, text: string, html: string } {
  const option = INSTALL_OPTION_COMMANDS[optionId] ?? INSTALL_OPTION_COMMANDS.init
  const commandBlock = option.lines.join('\n')
  const unsubUrl = unsubscribeToken && isValidUnsubscribeToken(unsubscribeToken)
    ? `https://www.tiny-pivot.com/api/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`
    : null

  const subject = 'Your TinyPivot Studio install command'
  const textLines = [
    'Here is your TinyPivot Studio install command for when you are back at your computer:',
    '',
    `Setup (${option.label}):`,
    commandBlock,
    '',
    'Have BigQuery, Snowflake, Databricks, ClickHouse, MySQL, or Postgres CLI auth locally?',
    'Run this instead to connect read-only warehouses automatically (included in Free):',
    'npx @smallwebco/tinypivot-mcp@latest init --connect',
    '',
    'First prompt to try once installed:',
    '"Open TinyPivot with the built-in sample dataset"',
    '',
    'Docs: https://tiny-pivot.com/docs',
    'GitHub: https://github.com/Small-Web-Co/tinypivot',
    '',
    '— Brice (Small Web, LLC)',
    ...(unsubUrl ? ['', `Unsubscribe from release updates: ${unsubUrl}`] : []),
  ]

  const esc = (s: string) => s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:16px;background:#ece7dc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif;color:#111111;">
  <div style="max-width:520px;margin:0 auto;background:#faf8f4;border:2px solid #111111;padding:18px 20px;">
    <div style="font-family:ui-monospace,Menlo,monospace;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#e8502a;margin-bottom:6px;">TinyPivot Studio</div>
    <h1 style="margin:0 0 10px;font-size:20px;line-height:1.25;color:#111111;">Your 1-line install command</h1>
    <p style="margin:0 0 12px;font-size:14px;line-height:1.5;color:#3f3b35;">Run this in your terminal when you're back at your laptop (${esc(option.label)}):</p>
    <pre style="margin:0 0 14px;padding:12px 14px;background:#111111;color:#ece7dc;font-family:ui-monospace,Menlo,monospace;font-size:13px;line-height:1.5;overflow-x:auto;white-space:pre-wrap;word-break:break-word;">${esc(commandBlock)}</pre>
    <p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#3f3b35;"><strong>Connecting SQL warehouses?</strong> Add <code>--connect</code> to reuse existing read-only CLI sign-ins for BigQuery, Snowflake, Databricks, ClickHouse, MySQL &amp; Postgres (free, no signup):</p>
    <pre style="margin:0 0 14px;padding:10px 12px;background:#e3ddcf;border:1px solid #111111;color:#111111;font-family:ui-monospace,Menlo,monospace;font-size:12px;line-height:1.4;white-space:pre-wrap;word-break:break-word;">npx @smallwebco/tinypivot-mcp@latest init --connect</pre>
    <p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:#3f3b35;"><strong>First prompt to try:</strong> <em>&ldquo;Open TinyPivot with the built-in sample dataset&rdquo;</em></p>
    <p style="margin:0;font-size:13px;line-height:1.5;">
      <a href="https://tiny-pivot.com/docs" style="color:#111111;font-weight:700;">Docs</a>
      &nbsp;·&nbsp;
      <a href="https://github.com/Small-Web-Co/tinypivot" style="color:#111111;font-weight:700;">GitHub</a>
    </p>
    <hr style="border:0;border-top:1px solid #c9c2b3;margin:16px 0 10px;" />
    <p style="margin:0;font-size:11.5px;color:#6d665a;">Sent at your request from tiny-pivot.com. Hit reply anytime with questions — Brice.${unsubUrl ? ` <a href="${esc(unsubUrl)}" style="color:#6d665a;">Unsubscribe</a>` : ''}</p>
  </div>
</body>
</html>`

  return { subject, text: textLines.join('\n'), html }
}

export async function sendInstallReminderEmail(
  email: string,
  optionId: InstallOptionId = 'init',
  unsubscribeToken?: string,
  deps: { apiKey?: string, fetchImpl?: typeof fetch } = {},
): Promise<InstallReminderEmailResult> {
  const apiKey = deps.apiKey ?? process.env.RESEND_API_KEY?.trim()
  if (!apiKey)
    return { sent: false, reason: 'RESEND_API_KEY not configured' }

  const { subject, text, html } = buildInstallReminderEmail(optionId, unsubscribeToken)
  const fetchImpl = deps.fetchImpl ?? fetch
  const timeout = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(5000) : undefined

  try {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: 'TinyPivot <brice@tiny-pivot.com>',
        reply_to: 'brice@thesmallweb.co',
        to: email,
        subject,
        html,
        text,
      }),
      signal: timeout,
    })

    const body = await res.json().catch(() => ({})) as { id?: string, message?: string }
    if (!res.ok)
      return { sent: false, reason: body.message || `Resend HTTP ${res.status}` }

    return { sent: true, id: body.id }
  }
  catch (err) {
    return { sent: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
