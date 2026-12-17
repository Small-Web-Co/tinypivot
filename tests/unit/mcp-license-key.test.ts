import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeMcpSeatPricing, plans } from '../../demo/site/pricing'
import { isLicenseExpired, parseLicenseKey } from '../../packages/core/src/license'
import { resolveLicenseKey } from '../../packages/mcp/src/server'

describe('resolveLicenseKey', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('reads the Claude plugin option when TINYPIVOT_LICENSE_KEY is not set', () => {
    vi.stubEnv('TINYPIVOT_LICENSE_KEY', '')
    vi.stubEnv('CLAUDE_PLUGIN_OPTION_LICENSE_KEY', ' TP-MCPP-example ')
    expect(resolveLicenseKey()).toBe('TP-MCPP-example')
  })

  it('prefers TINYPIVOT_LICENSE_KEY, then an explicit key over both', () => {
    vi.stubEnv('TINYPIVOT_LICENSE_KEY', 'TP-MCPT-from-init')
    vi.stubEnv('CLAUDE_PLUGIN_OPTION_LICENSE_KEY', 'TP-MCPP-from-plugin')
    expect(resolveLicenseKey()).toBe('TP-MCPT-from-init')
    expect(resolveLicenseKey('TP-MCPP-explicit')).toBe('TP-MCPP-explicit')
  })

  it('treats an unexpanded plugin placeholder as no key', () => {
    // What Claude Code may pass when the option is left empty.
    const placeholder = ['$', '{user_config.license_key}'].join('')
    vi.stubEnv('TINYPIVOT_LICENSE_KEY', '')
    vi.stubEnv('CLAUDE_PLUGIN_OPTION_LICENSE_KEY', placeholder)
    expect(resolveLicenseKey()).not.toBe(placeholder)
  })
})

describe('license key parsing, expiry & MCP pricing invariants', () => {
  it('parses valid key structure and detects expired dates while keeping 20991231 perpetual', () => {
    const parsed = parseLicenseKey('TP-MCPP-abc-def_123-20991231')
    expect(parsed).toEqual({
      typeCode: 'MCPP',
      signature: 'abc-def_123',
      expiry: '20991231',
      payload: 'TP-MCPP-20991231',
    })
    expect(parseLicenseKey('not-a-key')).toBeNull()
    expect(isLicenseExpired('20991231', new Date('2100-01-01T00:00:00Z'))).toBe(false)
    expect(isLicenseExpired('20250101', new Date('2026-01-01T00:00:00Z'))).toBe(true)
    expect(isLicenseExpired('20270101', new Date('2026-01-01T00:00:00Z'))).toBe(false)
  })

  it('offers one-time per-machine MCP Pro pricing with 10% off each additional seat (no subscription)', () => {
    const optionIds = plans.mcp.flatMap(p => p.options.map(o => o.id))
    expect(optionIds).toEqual(['free', 'mcp_pro'])
    expect(computeMcpSeatPricing(1)).toEqual({ seats: 1, total: 49, savings: 0, perSeatAvg: 49 })
    expect(computeMcpSeatPricing(2)).toEqual({ seats: 2, total: 93, savings: 5, perSeatAvg: 46.5 })
    expect(computeMcpSeatPricing(5)).toEqual({ seats: 5, total: 225, savings: 20, perSeatAvg: 45 })
    expect(computeMcpSeatPricing(10)).toEqual({ seats: 10, total: 445, savings: 45, perSeatAvg: 44.5 })
  })
})
