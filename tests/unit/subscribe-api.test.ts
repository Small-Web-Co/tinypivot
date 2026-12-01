import type { VercelRequest, VercelResponse } from '@vercel/node'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildInstallReminderEmail,
  isValidUnsubscribeToken,
  normalizeSubscriberEmail,
  parseSubscribePayload,
  sendInstallReminderEmail,
  syncResendContact,
  unsubscribeByToken,
  upsertSubscriber,
} from '../../api/_lib/subscribers'
import subscribeHandler from '../../api/subscribe'
import unsubscribeHandler from '../../api/unsubscribe'

function mockRes() {
  const headers: Record<string, string> = {}
  const res = {
    statusCode: 0,
    headers,
    jsonBody: undefined as unknown,
    sentBody: undefined as unknown,
    ended: false,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value
    },
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(body: unknown) {
      res.jsonBody = body
      return res
    },
    send(body: unknown) {
      res.sentBody = body
      return res
    },
    end() {
      res.ended = true
      return res
    },
  }
  return res
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('subscriber validation and parsing', () => {
  it('normalizes valid emails and rejects malformed or header-injected values', () => {
    expect(normalizeSubscriberEmail('  Alice@Example.COM ')).toBe('alice@example.com')
    expect(normalizeSubscriberEmail('')).toBeNull()
    expect(normalizeSubscriberEmail('not-an-email')).toBeNull()
    expect(normalizeSubscriberEmail('a@b')).toBeNull()
    expect(normalizeSubscriberEmail('alice@example.com\r\nBcc: evil@example.com')).toBeNull()
  })

  it('sanitizes subscribe payloads and drops telemetry identifiers like anonId', () => {
    const parsed = parseSubscribePayload(
      {
        email: 'Dev@Company.IO',
        source: 'mcp_init',
        tier: 'pro',
        version: '0.9.9',
        anonId: 'should-never-be-stored',
      },
      'IT',
    )

    expect(parsed).toEqual({
      email: 'dev@company.io',
      source: 'mcp_init',
      tier: 'pro',
      version: '0.9.9',
      country: 'IT',
    })
    expect('anonId' in (parsed as unknown as Record<string, unknown>)).toBe(false)
  })

  it('defaults unknown source/tier values and validates unsubscribe tokens', () => {
    const parsed = parseSubscribePayload({ email: 'a@b.co', source: 'bogus', tier: 'enterprise' })
    expect(parsed).toMatchObject({ email: 'a@b.co', source: 'mcp_init', tier: 'free' })

    expect(isValidUnsubscribeToken('AbCdEf1234567890-_xyz')).toBe(true)
    expect(isValidUnsubscribeToken('short')).toBe(false)
    expect(isValidUnsubscribeToken('bad token with spaces!!')).toBe(false)
  })
})

describe('subscriber persistence and Resend contact sync', () => {
  it('upserts and unsubscribes via injectable storage deps', async () => {
    const upserted = await upsertSubscriber(
      { email: 'a@b.co', source: 'mcp_init', tier: 'free' },
      {
        tokenFactory: () => 'tok_1234567890123456',
        upsert: async (_input, token) => ({ unsubscribeToken: token, isNew: true }),
      },
    )
    expect(upserted).toEqual({
      persisted: true,
      email: 'a@b.co',
      unsubscribeToken: 'tok_1234567890123456',
      isNew: true,
    })

    const unsub = await unsubscribeByToken('tok_1234567890123456', {
      markUnsubscribed: async () => 'a@b.co',
    })
    expect(unsub).toEqual({ found: true, email: 'a@b.co' })
  })

  it('syncs subscribe, conflict fallback, segment assignment, and unsubscribe to Resend', async () => {
    const calls: Array<{ url: string, method: string, body?: string }> = []
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url)
      calls.push({ url: u, method: init?.method ?? 'GET', body: init?.body ? String(init.body) : undefined })
      if (u.endsWith('/contacts') && init?.method === 'POST') {
        return { ok: false, status: 409 } as Response
      }
      return { ok: true, status: 200 } as Response
    }) as unknown as typeof fetch

    const sub = await syncResendContact('dev@example.com', false, {
      apiKey: 're_test',
      segmentId: 'seg_123',
      fetchImpl,
    })
    expect(sub).toMatchObject({ synced: true, status: 200 })
    expect(calls.map(c => `${c.method} ${c.url}`)).toEqual([
      'POST https://api.resend.com/contacts',
      'PATCH https://api.resend.com/contacts/dev%40example.com',
      'POST https://api.resend.com/contacts/dev%40example.com/segments/seg_123',
    ])

    calls.length = 0
    const unsub = await syncResendContact('dev@example.com', true, {
      apiKey: 're_test',
      fetchImpl,
    })
    expect(unsub).toMatchObject({ synced: true, status: 200 })
    expect(calls).toEqual([
      {
        url: 'https://api.resend.com/contacts/dev%40example.com',
        method: 'PATCH',
        body: JSON.stringify({ unsubscribed: true }),
      },
    ])
  })

  it('skips Resend sync cleanly when RESEND_API_KEY is unset', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    const res = await syncResendContact('dev@example.com', false)
    expect(res).toEqual({ synced: false, reason: 'RESEND_API_KEY not configured' })
  })
})

describe('api/subscribe and api/unsubscribe handlers', () => {
  it('handles OPTIONS, method checks, invalid origins, invalid email, and valid subscribe POST', async () => {
    vi.stubEnv('DATABASE_URL', '')
    vi.stubEnv('POSTGRES_URL', '')
    vi.stubEnv('RESEND_API_KEY', '')

    const resOpt = mockRes()
    await subscribeHandler({ method: 'OPTIONS', headers: {} } as unknown as VercelRequest, resOpt as unknown as VercelResponse)
    expect(resOpt.statusCode).toBe(204)

    const resGet = mockRes()
    await subscribeHandler({ method: 'GET', headers: {} } as unknown as VercelRequest, resGet as unknown as VercelResponse)
    expect(resGet.statusCode).toBe(405)

    const resBadOrigin = mockRes()
    await subscribeHandler(
      { method: 'POST', headers: { origin: 'https://evil.example' }, body: { email: 'a@b.co' } } as unknown as VercelRequest,
      resBadOrigin as unknown as VercelResponse,
    )
    expect(resBadOrigin.statusCode).toBe(403)

    const resBadEmail = mockRes()
    await subscribeHandler(
      { method: 'POST', headers: {}, body: { email: 'not-valid' }, socket: { remoteAddress: '10.0.0.1' } } as unknown as VercelRequest,
      resBadEmail as unknown as VercelResponse,
    )
    expect(resBadEmail.statusCode).toBe(400)

    const resOk = mockRes()
    await subscribeHandler(
      {
        method: 'POST',
        headers: { 'x-vercel-ip-country': 'IT' },
        body: { email: 'dev@italy.it', source: 'mcp_init', tier: 'free', version: '0.9.9' },
        socket: { remoteAddress: '10.0.0.2' },
      } as unknown as VercelRequest,
      resOk as unknown as VercelResponse,
    )
    expect(resOk.statusCode).toBe(200)
    expect(resOk.jsonBody).toEqual({ ok: true, subscribed: true, alreadySubscribed: false })
  })

  it('handles GET HTML and POST JSON one-click unsubscribe', async () => {
    vi.stubEnv('DATABASE_URL', '')
    vi.stubEnv('POSTGRES_URL', '')
    vi.stubEnv('RESEND_API_KEY', '')

    const resDel = mockRes()
    await unsubscribeHandler({ method: 'DELETE', headers: {}, query: {} } as unknown as VercelRequest, resDel as unknown as VercelResponse)
    expect(resDel.statusCode).toBe(405)

    const resBad = mockRes()
    await unsubscribeHandler(
      { method: 'GET', headers: { accept: 'text/html' }, query: { token: 'bad' } } as unknown as VercelRequest,
      resBad as unknown as VercelResponse,
    )
    expect(resBad.statusCode).toBe(400)
    expect(String(resBad.sentBody)).toContain('not valid')

    const resGet = mockRes()
    await unsubscribeHandler(
      { method: 'GET', headers: { accept: 'text/html' }, query: { token: 'validToken_1234567890' } } as unknown as VercelRequest,
      resGet as unknown as VercelResponse,
    )
    expect(resGet.statusCode).toBe(200)
    expect(String(resGet.sentBody)).toContain('You are unsubscribed.')

    const resPost = mockRes()
    await unsubscribeHandler(
      { method: 'POST', headers: {}, query: { token: 'validToken_1234567890' } } as unknown as VercelRequest,
      resPost as unknown as VercelResponse,
    )
    expect(resPost.statusCode).toBe(200)
    expect(resPost.jsonBody).toEqual({ ok: true, unsubscribed: true })
  })

  it('builds and sends install reminder emails for mobile_install signups', async () => {
    const parsed = parseSubscribePayload(
      { email: 'Phone@Example.com', source: 'mobile_install', optionId: 'claude-code' },
      'US',
    )
    expect(parsed).toMatchObject({
      email: 'phone@example.com',
      source: 'mobile_install',
      optionId: 'claude-code',
      country: 'US',
    })

    const bogusOpt = parseSubscribePayload({ email: 'a@b.co', source: 'mobile_install', optionId: 'rm -rf /' })
    expect(bogusOpt?.optionId).toBeUndefined()

    const built = buildInstallReminderEmail('claude-code', 'validToken_1234567890')
    expect(built.subject).toBe('Your TinyPivot Studio install command')
    expect(built.text).toContain('claude mcp add tinypivot -- npx -y @smallwebco/tinypivot-mcp@latest')
    expect(built.text).toContain('init --connect')
    expect(built.text).toContain('https://www.tiny-pivot.com/api/unsubscribe?token=validToken_1234567890')
    expect(built.html).toContain('claude mcp add tinypivot')

    vi.stubEnv('RESEND_API_KEY', '')
    const unconfigured = await sendInstallReminderEmail('phone@example.com', 'init')
    expect(unconfigured).toMatchObject({ sent: false })

    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 'email_mobile_1' }),
    })) as unknown as typeof fetch

    const sent = await sendInstallReminderEmail('phone@example.com', 'plugin', 'validToken_1234567890', {
      apiKey: 're_test',
      fetchImpl,
    })
    expect(sent).toEqual({ sent: true, id: 'email_mobile_1' })
    expect(fetchImpl).toHaveBeenCalledOnce()

    vi.stubEnv('DATABASE_URL', '')
    vi.stubEnv('POSTGRES_URL', '')
    vi.stubEnv('RESEND_API_KEY', 're_test')
    vi.stubGlobal('fetch', fetchImpl)

    const resMobile = mockRes()
    await subscribeHandler(
      {
        method: 'POST',
        headers: { 'x-vercel-ip-country': 'US' },
        body: { email: 'mobile@example.com', source: 'mobile_install', optionId: 'init' },
        socket: { remoteAddress: '10.0.0.99' },
      } as unknown as VercelRequest,
      resMobile as unknown as VercelResponse,
    )
    expect(resMobile.statusCode).toBe(200)
    expect(resMobile.jsonBody).toEqual({
      ok: true,
      subscribed: true,
      emailed: true,
      alreadySubscribed: false,
    })
  })
})
