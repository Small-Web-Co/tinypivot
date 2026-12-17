/**
 * Vercel Serverless Function: deactivate a TinyPivot MCP Pro license on the current machine,
 * freeing its seat slot immediately so it can be moved to another machine.
 *
 * POST { key, machineHash } -> { ok, removed, seats, activeSeats }
 */

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { getClientIP } from './_lib/http.js'
import { deactivateMachineSeat } from './_lib/mcp-seats.js'
import { checkRateLimit } from './_lib/rate-limit.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST')
    return res.status(405).json({ ok: false, message: 'Method not allowed' })

  const rate = await checkRateLimit(`deactivate:${getClientIP(req)}`, { perMinute: 20, perDay: 300 })
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfter))
    return res.status(429).json({ ok: false, message: rate.reason })
  }

  const body = (req.body && typeof req.body === 'object') ? req.body as Record<string, unknown> : {}
  try {
    const reply = await deactivateMachineSeat(body)
    return res.status(reply.status).json(reply.body)
  }
  catch (err) {
    console.error('[tinypivot-deactivate] failed:', err instanceof Error ? err.message : String(err))
    return res.status(503).json({ ok: false, code: 'unavailable', message: 'License deactivation temporarily unavailable.' })
  }
}
