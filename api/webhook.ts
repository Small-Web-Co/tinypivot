/**
 * Vercel Serverless Function: Stripe Webhook Handler
 *
 * This handles successful payments and generates license keys.
 *
 * Environment Variables needed:
 * - STRIPE_SECRET_KEY: Your Stripe secret key
 * - STRIPE_WEBHOOK_SECRET: Webhook signing secret (whsec_...)
 * - LICENSE_PRIVATE_KEY: ECDSA P-256 private key (PEM format) for signing licenses
 * - RESEND_API_KEY: (Optional) For sending license emails via Resend
 * - STRIPE_PRICE_SINGLE / STRIPE_PRICE_UNLIMITED / STRIPE_PRICE_TEAM: Price IDs,
 *   used to verify that the purchased line item matches the plan
 *
 * Setup in Stripe Dashboard:
 * 1. Go to Developers → Webhooks
 * 2. Add endpoint: https://your-domain.vercel.app/api/webhook
 * 3. Select event: checkout.session.completed
 * 4. Copy the signing secret to STRIPE_WEBHOOK_SECRET
 */

import type { VercelRequest, VercelResponse } from '@vercel/node'
import type { SubscriptionLike } from './_lib/renewal.js'
import Stripe from 'stripe'
import {
  buildAbandonedCheckoutAlertEmail,
  buildCheckoutRecoveryEmail,
  extractRecoveryTarget,
} from './_lib/checkout-recovery.js'
import { claimEvent } from './_lib/idempotency.js'
import { buildLicenseEmail } from './_lib/license-email.js'
import { expiryAfter, mintLicenseKey, PERPETUAL_EXPIRY } from './_lib/license.js'
import { upsertMcpLicense } from './_lib/mcp-seats.js'

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: '2025-02-24.acacia',
})

// License type codes (UI Library keys stay TP-PRO*, MCP keys use TP-MCP*)
const PLAN_CODES: Record<string, string> = {
  single: 'PRO1',
  unlimited: 'PROU',
  team: 'PROT',
  mcp_pro: 'MCPP',
  mcp_pro_yearly: 'MCPP',
  mcp_pro_lifetime: 'MCPP',
  mcp_team_yearly: 'MCPT',
}

const VALID_PLANS = new Set(Object.keys(PLAN_CODES))

// Price IDs per plan, used to verify the purchased line item.
const PLAN_PRICES: Record<string, string | undefined> = {
  single: process.env.STRIPE_PRICE_SINGLE || 'price_1SZZLxBMwUz92tuidNM2wzOn',
  unlimited: process.env.STRIPE_PRICE_UNLIMITED || 'price_1SZZMFBMwUz92tuiMy5AZ4xD',
  team: process.env.STRIPE_PRICE_TEAM || 'price_1SZZMWBMwUz92tuibrSiGNhb',
  mcp_pro: process.env.STRIPE_PRICE_MCP_SEAT_FIRST || 'price_1UneA8BMwUz92tui52dEtCMI',
  mcp_pro_yearly: process.env.STRIPE_PRICE_MCP_PRO_YEARLY || 'price_1UfR6nBMwUz92tuiR83KcMYF',
  mcp_pro_lifetime: process.env.STRIPE_PRICE_MCP_PRO_LIFETIME || 'price_1UfRhNBMwUz92tuiDxc0F0Ht',
  mcp_team_yearly: process.env.STRIPE_PRICE_MCP_TEAM_YEARLY || 'price_1UfR73BMwUz92tuiNd8bx6A7',
}

function resolvePurchasedSeats(plan: string, rawSeats?: string): number {
  if (plan === 'mcp_team_yearly')
    return 5
  const parsed = Number.parseInt(rawSeats ?? '', 10)
  return Number.isFinite(parsed) && parsed >= 1 ? Math.min(100, parsed) : 1
}

/** The purchase a key belongs to and when it ends: yearly keys run to the paid period's end plus grace. */
async function licenseTerms(plan: string, session: Stripe.Checkout.Session): Promise<{ licenseId?: string, expiry: string }> {
  if (!plan.startsWith('mcp_'))
    return { expiry: PERPETUAL_EXPIRY }
  const subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id
  if (!subscriptionId) {
    const paymentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
    return { licenseId: paymentId ?? undefined, expiry: PERPETUAL_EXPIRY }
  }
  const subscription = await stripe.subscriptions.retrieve(subscriptionId) as unknown as SubscriptionLike
  const periodEnd = subscription.current_period_end ?? subscription.items.data[0]?.current_period_end
  // If Stripe has no period yet, a year from now; the MCP server renews it from the subscription anyway.
  return { licenseId: subscriptionId, expiry: expiryAfter(periodEnd ?? Math.floor(Date.now() / 1000) + 365 * 86_400) }
}

/**
 * A signed key (ECDSA P-256; the public key ships in the library). UI library keys are perpetual;
 * MCP keys carry the Stripe subscription or payment they belong to, and yearly ones an end date.
 */
async function generateLicenseKey(plan: string, session: Stripe.Checkout.Session): Promise<{ licenseKey: string, licenseId?: string }> {
  const { licenseId, expiry } = await licenseTerms(plan, session)
  const licenseKey = await mintLicenseKey(PLAN_CODES[plan] || 'PRO1', expiry, licenseId)
  return { licenseKey, licenseId }
}

// Local development detection (only affects the email sender/subject)
const isDev = process.env.VERCEL_ENV !== 'production' && process.env.NODE_ENV !== 'production'

// Local development escape hatch (never active on Vercel production/preview).
const allowUnverifiedWebhook
  = process.env.ALLOW_UNVERIFIED_WEBHOOKS === '1'
    && process.env.VERCEL_ENV !== 'production'
    && process.env.VERCEL_ENV !== 'preview'

/**
 * Mask an email address for logs: first character plus the domain.
 */
function maskEmail(email: string): string {
  const at = email.lastIndexOf('@')
  if (at <= 0) {
    return '[redacted]'
  }
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  return `${local[0]}${'*'.repeat(Math.max(2, local.length - 1))}@${domain}`
}

interface ResendMessage {
  from: string
  to: string
  replyTo?: string
  subject: string
  html: string
  text: string
}

async function sendResendEmail(msg: ResendMessage): Promise<boolean> {
  if (!process.env.RESEND_API_KEY)
    return false

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: msg.from,
        to: msg.to,
        ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
      }),
    })

    const result = await response.json()

    if (!response.ok) {
      console.error('❌ Resend API error:', result)
      return false
    }

    console.log(`✅ Email sent successfully! ID: ${result.id}`)
    return true
  }
  catch (error) {
    console.error('❌ Failed to send email:', error)
    return false
  }
}

/**
 * Send license email via Resend
 */
async function sendLicenseEmail(email: string, licenseKey: string, plan: string, seats?: number): Promise<boolean> {
  if (!process.env.RESEND_API_KEY) {
    // Fallback delivery path when email is not configured.
    console.warn('⚠️ RESEND_API_KEY not set - license NOT emailed. Manual fulfillment required.')
    console.log('LICENSE FOR MANUAL FULFILLMENT:', {
      email: maskEmail(email),
      plan,
      seats,
      licenseKey,
    })
    return false
  }

  // Use test sender in dev (no domain verification needed)
  const fromAddress = isDev
    ? 'TinyPivot <onboarding@resend.dev>'
    : 'TinyPivot <license@tiny-pivot.com>'

  const emailContent = buildLicenseEmail(licenseKey, plan, { isDev, seats })
  console.log(`📧 Sending license email to ${maskEmail(email)}... (${isDev ? 'DEV MODE' : 'PRODUCTION'})`)

  return sendResendEmail({
    from: fromAddress,
    to: email,
    replyTo: 'brice@thesmallweb.co',
    subject: emailContent.subject,
    html: emailContent.html,
    text: emailContent.text,
  })
}

async function handleExpiredCheckout(session: Stripe.Checkout.Session): Promise<void> {
  const target = extractRecoveryTarget(session)
  if (!target) {
    console.log(`Ignoring expired checkout ${session.id}: non-TinyPivot, already paid, or no buyer email`)
    return
  }

  const fromAddress = isDev
    ? 'TinyPivot <onboarding@resend.dev>'
    : 'TinyPivot <brice@tiny-pivot.com>'
  const replyTo = 'brice@thesmallweb.co'

  let recoverySent = false
  if (target.canEmailBuyer) {
    const recovery = buildCheckoutRecoveryEmail(target, { isDev })
    console.log(`📧 Sending checkout recovery email to ${maskEmail(target.email)} for ${target.plan}`)
    recoverySent = await sendResendEmail({
      from: fromAddress,
      to: target.email,
      replyTo,
      subject: recovery.subject,
      html: recovery.html,
      text: recovery.text,
    })
  }
  else {
    console.log(`Skipping buyer recovery email for ${maskEmail(target.email)}: opted out of promotions`)
  }

  const notifyEmail = process.env.NOTIFY_EMAIL?.trim() || 'brice@thesmallweb.co'
  const alert = buildAbandonedCheckoutAlertEmail(target, recoverySent, { isDev })
  await sendResendEmail({
    from: fromAddress,
    to: notifyEmail,
    replyTo: target.email,
    subject: alert.subject,
    html: alert.html,
    text: alert.text,
  })
}

/**
 * Verify that a checkout session was actually paid and that the purchased
 * line item matches the plan recorded in metadata.
 */
async function verifyPaidCheckout(
  session: Stripe.Checkout.Session,
): Promise<{ ok: boolean, reason?: string }> {
  if (session.payment_status !== 'paid') {
    return { ok: false, reason: `payment_status is "${session.payment_status}"` }
  }

  const plan = session.metadata?.plan
  if (!plan || !VALID_PLANS.has(plan)) {
    return { ok: false, reason: 'missing or unknown plan metadata' }
  }

  const expectedPrice = PLAN_PRICES[plan]
  if (!expectedPrice || process.env.SKIP_PRICE_VERIFICATION === '1') {
    // Price ID not configured (or verification disabled) - we cannot verify,
    // but do not block fulfillment.
    return { ok: true }
  }

  try {
    const full = await stripe.checkout.sessions.retrieve(session.id, {
      expand: ['line_items'],
    })
    const priceIds = (full.line_items?.data ?? [])
      .map(item => item.price?.id)
      .filter((id): id is string => Boolean(id))

    if (!priceIds.includes(expectedPrice)) {
      return { ok: false, reason: `line item does not match the "${plan}" price` }
    }
  }
  catch (error) {
    // A transient Stripe API failure must not deny a paying customer.
    console.error('⚠️ Could not verify checkout line items:', error)
  }

  return { ok: true }
}

export const config = {
  api: {
    bodyParser: false, // Required for webhook signature verification
  },
}

/**
 * Get raw body for Stripe webhook signature verification.
 *
 * CRITICAL: The body must be the exact original bytes from Stripe.
 * Re-serializing via JSON.stringify() breaks signatures because:
 * - Forward slashes: \/ becomes /
 * - Number formatting may change (1.0 → 1)
 * - Unicode escaping differences
 */
async function getRawBody(req: VercelRequest): Promise<Buffer> {
  // If body is already a string or Buffer (bodyParser: false working correctly)
  if (typeof req.body === 'string') {
    return Buffer.from(req.body)
  }
  if (Buffer.isBuffer(req.body)) {
    return req.body
  }

  // Read from stream (primary path for Vercel production with bodyParser: false)
  const buf = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []

    req.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
    })

    req.on('end', () => {
      resolve(Buffer.concat(chunks))
    })

    req.on('error', reject)

    setTimeout(() => {
      if (chunks.length === 0) {
        reject(new Error('Request body timeout - stream was empty (body may have been consumed by parser)'))
      }
    }, 10000)
  })

  if (buf.length > 0) {
    return buf
  }

  // Stream was empty — body was already consumed by Vercel's parser.
  // This should not happen when bodyParser: false is set correctly.
  // Log a warning so we can detect this in production logs.
  if (req.body && typeof req.body === 'object') {
    console.warn('⚠️ Raw body stream was empty — Vercel body parser may be active despite bodyParser: false config. Falling back to JSON.stringify which may break signature verification.')
    return Buffer.from(JSON.stringify(req.body))
  }

  throw new Error('No request body available')
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  let event: Stripe.Event

  if (allowUnverifiedWebhook) {
    console.log('🔧 DEV MODE: Skipping signature verification (ALLOW_UNVERIFIED_WEBHOOKS=1)')

    // Get the body - either already parsed or from stream
    let body: unknown
    if (req.body && typeof req.body === 'object') {
      body = req.body
    }
    else {
      const rawBody = await getRawBody(req)
      body = JSON.parse(rawBody.toString())
    }

    event = body as Stripe.Event
    console.log(`📥 Received webhook: ${event.type}`)
  }
  else {
    // Production: verify signature
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET
    if (!webhookSecret) {
      console.error('❌ STRIPE_WEBHOOK_SECRET is not configured')
      return res.status(500).json({ error: 'Webhook not configured' })
    }

    const signature = req.headers['stripe-signature'] as string
    console.log(`🔍 req.body type: ${typeof req.body}, isBuffer: ${Buffer.isBuffer(req.body)}, isNull: ${req.body === null}, isUndefined: ${req.body === undefined}`)

    if (!signature) {
      console.error('❌ No stripe-signature header')
      return res.status(400).json({ error: 'Missing stripe-signature header' })
    }

    let rawBody: Buffer
    try {
      rawBody = await getRawBody(req)
      console.log(`📥 Received webhook body (${rawBody.length} bytes)`)
    }
    catch (err) {
      console.error('❌ Failed to read request body:', err)
      return res.status(400).json({ error: 'Failed to read request body' })
    }

    try {
      event = stripe.webhooks.constructEvent(
        rawBody,
        signature,
        webhookSecret,
      )
      console.log(`✅ Webhook verified: ${event.type}`)
    }
    catch (err) {
      console.error('❌ Webhook signature verification failed:', err)
      return res.status(400).json({ error: 'Invalid signature' })
    }
  }

  const isPaidCheckoutEvent
    = event.type === 'checkout.session.completed'
      || event.type === 'checkout.session.async_payment_succeeded'

  if (isPaidCheckoutEvent) {
    // Stripe retries deliveries: only issue a license once per event.
    const isFirstDelivery = await claimEvent(event.id)
    if (!isFirstDelivery) {
      console.log(`Ignoring duplicate webhook event: ${event.id}`)
      return res.status(200).json({ received: true, duplicate: true })
    }

    const session = event.data.object as Stripe.Checkout.Session

    // Only process TinyPivot checkouts — must have a known "plan" metadata key
    // (other products on this Stripe account use different metadata like "clerkUserId")
    const plan = session.metadata?.plan
    if (!plan || !VALID_PLANS.has(plan)) {
      console.log('Ignoring checkout event: not a TinyPivot purchase (missing or unknown "plan" metadata)')
      return res.status(200).json({ received: true })
    }

    const verdict = await verifyPaidCheckout(session)
    if (!verdict.ok) {
      // Do not issue a license. Stripe sends checkout.session.async_payment_succeeded
      // once a delayed payment actually clears.
      console.warn(
        `⚠️ Not issuing a license for session ${session.id}: ${verdict.reason}.`
        + ` Customer: ${session.customer_details?.email ? maskEmail(session.customer_details.email) : 'unknown'}`,
      )
      return res.status(200).json({ received: true })
    }

    const email = session.customer_details?.email
    const seats = plan.startsWith('mcp_') ? resolvePurchasedSeats(plan, session.metadata?.seats) : undefined

    if (email) {
      const { licenseKey, licenseId } = await generateLicenseKey(plan, session)
      if (plan.startsWith('mcp_') && licenseId && seats) {
        await upsertMcpLicense({
          licenseId,
          seats,
          plan,
          email,
          sessionId: session.id,
        })
      }
      const emailSent = await sendLicenseEmail(email, licenseKey, plan, seats)
      console.log(`📋 License issued | Session: ${session.id} | Plan: ${plan}${seats ? ` (${seats} seat${seats === 1 ? '' : 's'})` : ''} | Email: ${maskEmail(email)} | Sent: ${emailSent ? 'YES' : 'NO'}`)
    }
    else {
      console.error('⚠️ No email found in checkout session!')
    }
  }
  else if (event.type === 'checkout.session.expired') {
    const isFirstDelivery = await claimEvent(event.id)
    if (!isFirstDelivery) {
      console.log(`Ignoring duplicate expired-checkout webhook event: ${event.id}`)
      return res.status(200).json({ received: true, duplicate: true })
    }

    const session = event.data.object as Stripe.Checkout.Session
    await handleExpiredCheckout(session)
  }

  return res.status(200).json({ received: true })
}
