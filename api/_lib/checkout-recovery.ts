/**
 * Abandoned-checkout recovery helpers shared by the Stripe webhook and unit tests.
 *
 * When Stripe fires `checkout.session.expired` for a TinyPivot checkout where the
 * buyer entered their email on Stripe's page, we:
 *   1. Respect `consent.promotions` (never email buyers who opted out).
 *   2. Send one short, founder-written check-in with Stripe's one-click recovery link.
 *   3. Ping Brice with the plan, email, country, and recovery status.
 */

import { PLAN_NAMES } from './license-email.js'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export interface ExpiredSessionLike {
  id: string
  status?: string | null
  payment_status?: string | null
  amount_total?: number | null
  currency?: string | null
  customer_email?: string | null
  customer_details?: {
    email?: string | null
    name?: string | null
    address?: { country?: string | null } | null
  } | null
  metadata?: Record<string, string | undefined> | null
  consent?: {
    promotions?: 'opt_in' | 'opt_out' | null
  } | null
  after_expiration?: {
    recovery?: {
      url?: string | null
      enabled?: boolean | null
    } | null
  } | null
}

export interface CheckoutRecoveryTarget {
  sessionId: string
  plan: string
  planName: string
  isMcpPlan: boolean
  email: string
  customerName?: string
  country?: string
  amountUsd?: number
  recoveryUrl: string
  canEmailBuyer: boolean
  optedOut: boolean
}

export interface RecoveryEmailContent {
  subject: string
  html: string
  text: string
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function normalizeEmail(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string')
    return null
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed || trimmed.length > 254 || /[\r\n]/.test(trimmed))
    return null
  return EMAIL_RE.test(trimmed) ? trimmed : null
}

function safeRecoveryUrl(raw: string | null | undefined, isMcpPlan: boolean): string {
  const fallback = isMcpPlan ? 'https://tiny-pivot.com/pricing' : 'https://tiny-pivot.com/pricing?product=ui'
  if (typeof raw !== 'string')
    return fallback
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'https:' && parsed.hostname === 'checkout.stripe.com')
      return parsed.toString()
  }
  catch {
    return fallback
  }
  return fallback
}

/**
 * Inspect an expired Stripe Checkout session and return a validated recovery target,
 * or `null` when the session is not a recoverable TinyPivot checkout (wrong product,
 * already paid, or no buyer email was entered).
 */
export function extractRecoveryTarget(session: ExpiredSessionLike): CheckoutRecoveryTarget | null {
  if (session.payment_status === 'paid')
    return null

  const plan = session.metadata?.plan?.trim()
  if (!plan || !(plan in PLAN_NAMES))
    return null

  const email = normalizeEmail(session.customer_details?.email) ?? normalizeEmail(session.customer_email)
  if (!email)
    return null

  const isMcpPlan = plan.startsWith('mcp_')
  const optedOut = session.consent?.promotions === 'opt_out'
  const customerName = session.customer_details?.name?.trim() || undefined
  const country = session.customer_details?.address?.country?.trim().toUpperCase() || undefined
  const amountUsd = typeof session.amount_total === 'number' && session.amount_total > 0
    ? Number((session.amount_total / 100).toFixed(2))
    : undefined

  return {
    sessionId: session.id,
    plan,
    planName: PLAN_NAMES[plan],
    isMcpPlan,
    email,
    customerName,
    country,
    amountUsd,
    recoveryUrl: safeRecoveryUrl(session.after_expiration?.recovery?.url, isMcpPlan),
    canEmailBuyer: !optedOut,
    optedOut,
  }
}

/**
 * Build a concise, founder-written one-time follow-up email for an abandoned checkout.
 */
export function buildCheckoutRecoveryEmail(
  target: Pick<CheckoutRecoveryTarget, 'planName' | 'isMcpPlan' | 'recoveryUrl' | 'customerName'>,
  options: { isDev?: boolean } = {},
): RecoveryEmailContent {
  const firstName = target.customerName?.split(/\s+/)[0]?.trim()
  const greeting = firstName ? `Hi ${firstName},` : 'Hi there,'
  const subjectPrefix = options.isDev ? '[TEST] ' : ''
  const productShort = target.isMcpPlan ? 'TinyPivot Studio' : 'TinyPivot UI'
  const subject = `${subjectPrefix}Any questions about ${productShort}?`

  const safeGreeting = escapeHtml(greeting)
  const safePlan = escapeHtml(target.planName)
  const safeUrl = escapeHtml(target.recoveryUrl)

  const html = `<!DOCTYPE html>
<html>
<body style="margin:0;padding:16px;background:#ece7dc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Roboto,Helvetica,Arial,sans-serif;color:#111111;">
  <div style="max-width:520px;margin:0 auto;background:#faf8f4;border:2px solid #111111;padding:20px 22px;">
    <div style="font-family:ui-monospace,Menlo,monospace;font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#e8502a;margin-bottom:8px;">TinyPivot</div>
    <p style="margin:0 0 12px;font-size:14.5px;line-height:1.55;">${safeGreeting}</p>
    <p style="margin:0 0 12px;font-size:14.5px;line-height:1.55;">I saw you started checking out <strong>${safePlan}</strong> and didn&rsquo;t finish.</p>
    <p style="margin:0 0 16px;font-size:14.5px;line-height:1.55;">If you ran into a question on licensing, invoicing/procurement, or whether TinyPivot fits your stack, just hit reply &mdash; it goes straight to me.</p>
    <p style="margin:0 0 18px;">
      <a href="${safeUrl}" style="display:inline-block;padding:10px 16px;background:#111111;color:#ece7dc;border:2px solid #111111;font-family:ui-monospace,Menlo,monospace;font-size:12.5px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;text-decoration:none;">Resume checkout &rarr;</a>
    </p>
    <p style="margin:0 0 14px;font-size:14px;line-height:1.5;">&mdash; Brice<br><span style="color:#5c564c;font-size:13px;">Founder, TinyPivot (Small Web, LLC)</span></p>
    <hr style="border:0;border-top:1px solid #c9c2b3;margin:14px 0 10px;" />
    <p style="margin:0;font-size:11.5px;color:#6d665a;">This is a one-time follow-up for your expired checkout session. We won&rsquo;t email you again unless you reply.</p>
  </div>
</body>
</html>`

  const text = [
    greeting,
    '',
    `I saw you started checking out ${target.planName} and didn't finish.`,
    '',
    'If you ran into a question on licensing, invoicing/procurement, or whether TinyPivot fits your stack, just hit reply — it goes straight to me.',
    '',
    `Resume checkout: ${target.recoveryUrl}`,
    '',
    '— Brice',
    'Founder, TinyPivot (Small Web, LLC)',
    '',
    'This is a one-time follow-up for your expired checkout session. We won\'t email you again unless you reply.',
  ].join('\n')

  return { subject, html, text }
}

/**
 * Build a concise owner alert email so Brice knows when a buyer with an email dropped off.
 */
export function buildAbandonedCheckoutAlertEmail(
  target: CheckoutRecoveryTarget,
  recoveryEmailSent: boolean,
  options: { isDev?: boolean } = {},
): RecoveryEmailContent {
  const prefix = options.isDev ? '[TEST] ' : ''
  const amountStr = target.amountUsd !== undefined ? `$${target.amountUsd}` : 'n/a'
  const subject = `${prefix}Abandoned checkout: ${target.planName} (${amountStr}) — ${target.email}`

  const statusLine = target.optedOut
    ? 'Recovery email NOT sent (buyer opted out of promotional emails on Stripe).'
    : recoveryEmailSent
      ? 'One-time recovery email sent via Resend (replies go to brice@thesmallweb.co).'
      : 'Recovery email failed or Resend not configured — manual follow-up needed.'

  const rows = [
    ['Email', target.email],
    ...(target.customerName ? [['Name', target.customerName]] : []),
    ['Plan', `${target.planName} (${target.plan})`],
    ['Amount', amountStr],
    ...(target.country ? [['Country', target.country]] : []),
    ['Session', target.sessionId],
    ['Status', statusLine],
  ]

  const html = [
    '<h2 style="margin:0 0 12px;font-family:sans-serif;">Abandoned TinyPivot Checkout</h2>',
    '<table style="border-collapse:collapse;font-family:monospace;font-size:13px;">',
    ...rows.map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#666;">${escapeHtml(k)}</td><td style="padding:4px 0;">${escapeHtml(v)}</td></tr>`),
    '</table>',
  ].join('\n')

  const text = [
    'Abandoned TinyPivot Checkout',
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
  ].join('\n')

  return { subject, html, text }
}
