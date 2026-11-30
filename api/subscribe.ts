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
import { parseSubscribePayload, syncResendContact, upsertSubscriber } from './_lib/subscribers.js'

const SUBSCRIBE_RATE_LIMIT = {
  perMinute: 10,
  perDay: 50,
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

  try {
    const [dbResult] = await Promise.all([
      upsertSubscriber(input),
      syncResendContact(input.email, false),
    ])

    return res.status(200).json({
      ok: true,
      subscribed: true,
      alreadySubscribed: dbResult.persisted ? !dbResult.isNew : false,
    })
  }
  catch (err) {
    console.error('[tinypivot-subscribe] failed:', err instanceof Error ? err.message : String(err))
    return res.status(500).json({ error: 'Unable to save subscription right now' })
  }
}
