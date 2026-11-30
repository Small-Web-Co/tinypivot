/**
 * Vercel Serverless Function: One-Click Unsubscribe
 *
 * Supports both browser clicks (`GET /api/unsubscribe?token=...`) and RFC 8058
 * one-click mail-client POST (`POST /api/unsubscribe?token=...`). Marks the
 * subscriber unsubscribed in Neon Postgres and mirrors `unsubscribed: true` to
 * Resend Contacts without exposing any email address in the response.
 */

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { isValidUnsubscribeToken, syncResendContact, unsubscribeByToken } from './_lib/subscribers.js'

function extractToken(req: VercelRequest): string | null {
  const queryToken = req.query?.token
  if (typeof queryToken === 'string' && queryToken.trim())
    return queryToken.trim()
  if (Array.isArray(queryToken) && typeof queryToken[0] === 'string' && queryToken[0].trim())
    return queryToken[0].trim()
  const body = (req.body && typeof req.body === 'object') ? req.body as Record<string, unknown> : null
  if (body && typeof body.token === 'string' && body.token.trim())
    return body.token.trim()
  return null
}

function renderConfirmationHtml(valid: boolean): string {
  const title = valid ? 'Unsubscribed from TinyPivot updates' : 'Invalid unsubscribe link'
  const heading = valid ? 'You are unsubscribed.' : 'This unsubscribe link is not valid.'
  const detail = valid
    ? 'You will not receive future TinyPivot product update emails. Your MCP server and any licenses continue working normally.'
    : 'If you are still receiving update emails, reply to any update or email license@tiny-pivot.com and we will remove you immediately.'

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>
    body { margin: 0; padding: 40px 20px; background: #faf8f4; color: #1f1d1a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, sans-serif; }
    main { max-width: 480px; margin: 48px auto; background: #ffffff; border: 1px solid #dfd9cd; border-radius: 10px; padding: 28px 26px; }
    .eyebrow { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #1d7a4f; font-family: ui-monospace, Menlo, monospace; }
    h1 { margin: 8px 0 12px; font-size: 22px; line-height: 1.25; color: #141311; }
    p { margin: 0 0 16px; font-size: 14px; line-height: 1.55; color: #524d44; }
    a { color: #1d7a4f; font-weight: 600; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <main>
    <div class="eyebrow">TinyPivot</div>
    <h1>${heading}</h1>
    <p>${detail}</p>
    <a href="https://tiny-pivot.com">Back to tiny-pivot.com</a>
  </main>
</body>
</html>`
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  const wantsJson = req.method === 'POST'
    || (typeof req.headers.accept === 'string' && req.headers.accept.includes('application/json'))

  const token = extractToken(req)
  if (!isValidUnsubscribeToken(token)) {
    if (wantsJson)
      return res.status(400).json({ ok: false, error: 'Invalid unsubscribe token' })
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.status(400).send(renderConfirmationHtml(false))
  }

  try {
    const result = await unsubscribeByToken(token)
    if (result.found && result.email) {
      await syncResendContact(result.email, true)
    }

    if (wantsJson) {
      return res.status(200).json({ ok: true, unsubscribed: true })
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.status(200).send(renderConfirmationHtml(true))
  }
  catch (err) {
    console.error('[tinypivot-unsubscribe] failed:', err instanceof Error ? err.message : String(err))
    if (wantsJson)
      return res.status(500).json({ ok: false, error: 'Unable to process unsubscribe right now' })
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    return res.status(500).send(renderConfirmationHtml(false))
  }
}
