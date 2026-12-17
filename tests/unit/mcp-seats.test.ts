// @vitest-environment node
import type { VercelRequest, VercelResponse } from '@vercel/node'
import type { McpSeatStore } from '../../api/_lib/mcp-seats'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { activateMachineSeat, deactivateMachineSeat } from '../../api/_lib/mcp-seats'
import createCheckoutHandler from '../../api/create-checkout'
import { verifyActivationToken } from '../../packages/mcp/src/license'
import { deactivateMachineLicense, ensureMachineActivated } from '../../packages/mcp/src/license-refresh'
import { installTestLicenseKeypair } from '../helpers/license'

const stripeCreateSpy = vi.fn(async (params: Record<string, unknown>) => ({
  url: `https://checkout.stripe.test/session?seats=${(params.metadata as Record<string, string>)?.seats ?? '1'}`,
}))

vi.mock('stripe', () => ({
  default: class MockStripe {
    checkout = { sessions: { create: stripeCreateSpy } }
  },
}))

function createMemorySeatStore(initialSeats: Record<string, number> = {}): McpSeatStore {
  const licenses = new Map<string, number>(Object.entries(initialSeats))
  const activations = new Map<string, Map<string, Date>>()

  return {
    async ensureLicense(licenseId, defaultSeats) {
      if (!licenses.has(licenseId))
        licenses.set(licenseId, defaultSeats)
      return { seats: licenses.get(licenseId)! }
    },
    async listActivations(licenseId) {
      const m = activations.get(licenseId) ?? new Map<string, Date>()
      return [...m.entries()]
        .map(([machineHash, lastSeenAt]) => ({ machineHash, lastSeenAt }))
        .sort((a, b) => a.lastSeenAt.getTime() - b.lastSeenAt.getTime())
    },
    async touchActivation(licenseId, machineHash) {
      let m = activations.get(licenseId)
      if (!m) {
        m = new Map()
        activations.set(licenseId, m)
      }
      m.set(machineHash, new Date())
    },
    async insertActivation(licenseId, machineHash) {
      let m = activations.get(licenseId)
      if (!m) {
        m = new Map()
        activations.set(licenseId, m)
      }
      m.set(machineHash, new Date())
    },
    async deleteActivation(licenseId, machineHash) {
      const m = activations.get(licenseId)
      if (!m)
        return false
      return m.delete(machineHash)
    },
  }
}

function signPayloadWithPem(privateKeyPem: string) {
  return async (payload: string) => {
    const der = crypto.sign('sha256', Buffer.from(payload, 'utf8'), privateKeyPem)
    return der.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }
}

describe('per-machine MCP seat activation & deactivation', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('activates within seat limit, blocks extra machines, reclaims >30d stale seats, and frees on deactivate', async () => {
    const signer = installTestLicenseKeypair()
    try {
      const key = signer.signLicense('MCPP', '20991231', 'pi_single_1')
      const store = createMemorySeatStore({ pi_single_1: 1 })
      const deps = {
        store,
        readKey: () => ({ typeCode: 'MCPP', licenseId: 'pi_single_1', expiry: '20991231' }),
        signPayload: signPayloadWithPem(signer.privateKeyPem),
      }

      const m1 = '1111111111111111'
      const m2 = '2222222222222222'
      const m3 = '3333333333333333'

      // Machine 1 activates cleanly and receives a verifiable offline TPACT token
      const act1 = await activateMachineSeat({ key, machineHash: m1, os: 'darwin' }, deps)
      expect(act1.status).toBe(200)
      expect(act1.body.ok).toBe(true)
      expect(act1.body.seats).toBe(1)
      expect(act1.body.activeSeats).toBe(1)
      const verified = verifyActivationToken(act1.body.token, 'pi_single_1', m1, { publicKeyPem: signer.publicKeyPem })
      expect(verified).toEqual({ licenseId: 'pi_single_1', machineHash: m1, seats: 1 })
      // Token must NOT validate for a different machine
      expect(verifyActivationToken(act1.body.token, 'pi_single_1', m2, { publicKeyPem: signer.publicKeyPem })).toBeNull()

      // Re-activating same machine succeeds without using a 2nd seat
      const reAct1 = await activateMachineSeat({ key, machineHash: m1 }, deps)
      expect(reAct1.status).toBe(200)
      expect(reAct1.body.activeSeats).toBe(1)

      // Machine 2 is blocked by the 1-seat cap
      const blocked = await activateMachineSeat({ key, machineHash: m2 }, deps)
      expect(blocked.status).toBe(403)
      expect(blocked.body.ok).toBe(false)
      expect(blocked.body.code).toBe('seat_limit')
      expect(blocked.body.message).toContain('deactivate')

      // Deactivating Machine 1 frees the slot immediately so Machine 2 can activate
      const deact = await deactivateMachineSeat({ key, machineHash: m1 }, deps)
      expect(deact.status).toBe(200)
      expect(deact.body.removed).toBe(true)
      expect(deact.body.activeSeats).toBe(0)

      const act2 = await activateMachineSeat({ key, machineHash: m2 }, deps)
      expect(act2.status).toBe(200)
      expect(act2.body.activeSeats).toBe(1)

      // Fast-forward 31 days -> stale Machine 2 slot is automatically reclaimed for Machine 3
      const future = new Date(Date.now() + 31 * 86_400_000)
      const act3 = await activateMachineSeat({ key, machineHash: m3 }, { ...deps, now: future })
      expect(act3.status).toBe(200)
      expect(act3.body.ok).toBe(true)
      expect(act3.body.activeSeats).toBe(1)
    }
    finally {
      signer.restore()
    }
  })

  it('supports multi-seat purchases (e.g., 3 machines) and blocks the 4th', async () => {
    const signer = installTestLicenseKeypair()
    try {
      const key = signer.signLicense('MCPP', '20991231', 'pi_team_3')
      const store = createMemorySeatStore({ pi_team_3: 3 })
      const deps = {
        store,
        readKey: () => ({ typeCode: 'MCPP', licenseId: 'pi_team_3', expiry: '20991231' }),
        signPayload: signPayloadWithPem(signer.privateKeyPem),
      }

      for (const [idx, hash] of ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc'].entries()) {
        const res = await activateMachineSeat({ key, machineHash: hash }, deps)
        expect(res.status).toBe(200)
        expect(res.body.activeSeats).toBe(idx + 1)
      }

      const fourth = await activateMachineSeat({ key, machineHash: 'dddddddddddddddd' }, deps)
      expect(fourth.status).toBe(403)
      expect(fourth.body.code).toBe('seat_limit')
      expect(fourth.body.message).toContain('All 3 machine seats')
    }
    finally {
      signer.restore()
    }
  })

  it('caches signed activation locally for offline runs, enforces 403 block, and clears cache on deactivate', async () => {
    const signer = installTestLicenseKeypair()
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tp-act-test-'))
    const actFile = path.join(tmpDir, 'activation.json')
    try {
      const key = signer.signLicense('MCPP', '20991231', 'pi_client_1')
      const machineHash = 'abcdef0123456789'
      const tokenPayload = `TPACT|pi_client_1|${machineHash}|2`
      const sig = await signPayloadWithPem(signer.privateKeyPem)(tokenPayload)
      const token = `TPACT.pi_client_1.${machineHash}.2.${sig}`

      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, token, seats: 2, activeSeats: 1 }), { status: 200 }))
      const first = await ensureMachineActivated(key, {
        file: actFile,
        machineHash,
        fetchFn: fetchMock as unknown as typeof fetch,
        publicKeyPem: signer.publicKeyPem,
      })
      expect(first).toMatchObject({ ok: true, seats: 2, activeSeats: 1 })
      expect(fetchMock).toHaveBeenCalledOnce()

      // Second run uses cached offline token without hitting the network
      const offlineFetch = vi.fn(async () => {
        throw new Error('offline')
      })
      const second = await ensureMachineActivated(key, {
        file: actFile,
        machineHash,
        fetchFn: offlineFetch as unknown as typeof fetch,
        publicKeyPem: signer.publicKeyPem,
      })
      expect(second).toMatchObject({ ok: true, cached: true, seats: 2 })
      expect(offlineFetch).not.toHaveBeenCalled()

      // Deactivating clears the local token cache
      const deactFetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, removed: true, seats: 2, activeSeats: 0 }), { status: 200 }))
      const deact = await deactivateMachineLicense(key, {
        file: actFile,
        machineHash,
        fetchFn: deactFetch as unknown as typeof fetch,
        publicKeyPem: signer.publicKeyPem,
      })
      expect(deact).toMatchObject({ ok: true, removed: true, activeSeats: 0 })

      // Next activation returning 403 seat_limit blocks Pro cleanly
      const blockFetch = vi.fn(async () => new Response(JSON.stringify({ ok: false, code: 'seat_limit', seats: 2, activeSeats: 2, message: 'All 2 machine seats active' }), { status: 403 }))
      const blocked = await ensureMachineActivated(key, {
        file: actFile,
        machineHash,
        fetchFn: blockFetch as unknown as typeof fetch,
        publicKeyPem: signer.publicKeyPem,
      })
      expect(blocked).toMatchObject({ ok: false, blocked: true, seats: 2 })
    }
    finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
      signer.restore()
    }
  })

  it('builds 1-seat and multi-seat (1st $49 + extra $44) Stripe Checkout line items in payment mode', async () => {
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_dummy')
    stripeCreateSpy.mockClear()

    const makeRes = () => {
      const res = {
        statusCode: 0,
        body: undefined as unknown,
        headers: {} as Record<string, string>,
        setHeader(k: string, v: string) {
          res.headers[k] = v
        },
        status(code: number) {
          res.statusCode = code
          return res
        },
        json(body: unknown) {
          res.body = body
          return res
        },
      }
      return res
    }

    const res1 = makeRes()
    await createCheckoutHandler(
      { method: 'POST', headers: { origin: 'https://tiny-pivot.com' }, body: { plan: 'mcp_pro', seats: 1 } } as unknown as VercelRequest,
      res1 as unknown as VercelResponse,
    )
    expect(res1.statusCode).toBe(200)
    const call1 = stripeCreateSpy.mock.calls[0][0] as { mode: string, line_items: Array<{ price: string, quantity: number }>, metadata: Record<string, string> }
    expect(call1.mode).toBe('payment')
    expect(call1.line_items).toEqual([{ price: 'price_1UneA8BMwUz92tui52dEtCMI', quantity: 1 }])
    expect(call1.metadata).toEqual({ plan: 'mcp_pro', seats: '1' })

    const res5 = makeRes()
    await createCheckoutHandler(
      { method: 'POST', headers: { origin: 'https://tiny-pivot.com' }, body: { plan: 'mcp_pro', seats: 5 } } as unknown as VercelRequest,
      res5 as unknown as VercelResponse,
    )
    expect(res5.statusCode).toBe(200)
    const call5 = stripeCreateSpy.mock.calls[1][0] as { mode: string, line_items: Array<{ price: string, quantity: number }>, metadata: Record<string, string> }
    expect(call5.mode).toBe('payment')
    expect(call5.line_items).toEqual([
      { price: 'price_1UneA8BMwUz92tui52dEtCMI', quantity: 1 },
      { price: 'price_1UneA8BMwUz92tuiRp9rsDdT', quantity: 4 },
    ])
    expect(call5.metadata).toEqual({ plan: 'mcp_pro', seats: '5' })
  })
})
