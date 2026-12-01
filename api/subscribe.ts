/**
 * Vercel Serverless Function: Opt-In Release Updates Subscription
 *
 * Accepts an explicit user email opt-in (e.g., from `tinypivot-mcp init`),
 * persists it in Neon Postgres (`update_subscribers`), and mirrors the contact
 * to Resend Global Contacts. Strictly separate from zero-PII telemetry (never
 * accepts or stores `anonId`).
 */

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { applyCors, getClientIP, handlePreflight, rejectDisallowedOrigin } from './_lib/http.js'
import { checkRateLimit } from './_lib/rate-limit.js'
import { parseSubscribePayload, sendInstallReminderEmail, syncResendContact, upsertSubscriber } from './_lib/subscribers.js'

const SUBSCRIBE_RATE_LIMIT = {
  perMinute: 10,
  perDay: 50,
}

const MOBILE_INSTALL_EMAIL_LIMIT = {
  perMinute: 3,
  perDay: 10,
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const cors = applyCors(req, res)
  if (req.method === 'OPTIONS') {
    return handlePreflight(res)
  }
  if (!cors.allowed) {
    return rejectDisallowedOrigin(res)
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const clientIp = getClientIP(req)
  const limit = await checkRateLimit(`subscribe:${clientIp}`, SUBSCRIBE_RATE_LIMIT)
  if (!limit.allowed) {
    if (limit.retryAfter)
      res.setHeader('Retry-After', String(limit.retryAfter))
    return res.status(429).json({ error: limit.reason ?? 'Too many requests' })
  }

  const input = parseSubscribePayload(req.body, req.headers['x-vercel-ip-country'])
  if (!input) {
    return res.status(400).json({ error: 'Valid email address is required' })
  }

  const shouldEmailInstall = input.source === 'mobile_install'
  if (shouldEmailInstall) {
    const emailLimit = await checkRateLimit(`mobile-install:${clientIp}`, MOBILE_INSTALL_EMAIL_LIMIT)
    if (!emailLimit.allowed) {
      if (emailLimit.retryAfter)
        res.setHeader('Retry-After', String(emailLimit.retryAfter))
      return res.status(429).json({ error: emailLimit.reason ?? 'Too many email requests. Try again shortly.' })
    }
  }

  try {
    const [dbResult] = await Promise.all([
      upsertSubscriber(input),
      syncResendContact(input.email, false),
    ])

    let emailed = false
    if (shouldEmailInstall) {
      const sendRes = await sendInstallReminderEmail(input.email, input.optionId ?? 'init', dbResult.unsubscribeToken)
      emailed = sendRes.sent
      if (!sendRes.sent) {
        console.error('[tinypivot-subscribe] install reminder email failed:', sendRes.reason)
      }
    }

    return res.status(200).json({
      ok: true,
      subscribed: true,
      ...(shouldEmailInstall ? { emailed } : {}),
      alreadySubscribed: dbResult.persisted ? !dbResult.isNew : false,
    })
  }
  catch (err) {
    console.error('[tinypivot-subscribe] failed:', err instanceof Error ? err.message : String(err))
    return res.status(500).json({ error: 'Unable to save subscription right now' })
  }
}
