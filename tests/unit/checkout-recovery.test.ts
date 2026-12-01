import { describe, expect, it } from 'vitest'
import {
  buildAbandonedCheckoutAlertEmail,
  buildCheckoutRecoveryEmail,
  extractRecoveryTarget,
} from '../../api/_lib/checkout-recovery'

const RECOVERY_URL = 'https://checkout.stripe.com/c/pay/cs_live_recovery_123'

describe('extractRecoveryTarget', () => {
  it('extracts a valid TinyPivot UI checkout recovery target', () => {
    const target = extractRecoveryTarget({
      id: 'cs_live_123',
      status: 'expired',
      payment_status: 'unpaid',
      amount_total: 4900,
      customer_details: {
        email: '  Alex@Example.com ',
        name: 'Alex Rivera',
        address: { country: 'us' },
      },
      metadata: { plan: 'single' },
      consent: { promotions: 'opt_in' },
      after_expiration: { recovery: { enabled: true, url: RECOVERY_URL } },
    })

    expect(target).toEqual({
      sessionId: 'cs_live_123',
      plan: 'single',
      planName: 'TinyPivot UI — Single App',
      isMcpPlan: false,
      email: 'alex@example.com',
      customerName: 'Alex Rivera',
      country: 'US',
      amountUsd: 49,
      recoveryUrl: RECOVERY_URL,
      canEmailBuyer: true,
      optedOut: false,
    })
  })

  it('ignores non-TinyPivot checkouts, already-paid sessions, and sessions without an email', () => {
    expect(extractRecoveryTarget({
      id: 'cs_other',
      payment_status: 'unpaid',
      customer_details: { email: 'buyer@example.com' },
      metadata: { clerkUserId: 'user_123' },
    })).toBeNull()

    expect(extractRecoveryTarget({
      id: 'cs_paid',
      payment_status: 'paid',
      customer_details: { email: 'buyer@example.com' },
      metadata: { plan: 'single' },
    })).toBeNull()

    expect(extractRecoveryTarget({
      id: 'cs_no_email',
      payment_status: 'unpaid',
      customer_details: null,
      customer_email: null,
      metadata: { plan: 'mcp_pro_yearly' },
    })).toBeNull()
  })

  it('respects promotional opt-out and falls back when recovery URL is not Stripe Checkout', () => {
    const target = extractRecoveryTarget({
      id: 'cs_optout',
      payment_status: 'unpaid',
      amount_total: 6900,
      customer_email: 'dev@acme.io',
      metadata: { plan: 'mcp_pro_yearly' },
      consent: { promotions: 'opt_out' },
      after_expiration: { recovery: { url: 'https://evil.example/phish' } },
    })

    expect(target).not.toBeNull()
    expect(target?.canEmailBuyer).toBe(false)
    expect(target?.optedOut).toBe(true)
    expect(target?.isMcpPlan).toBe(true)
    expect(target?.recoveryUrl).toBe('https://tiny-pivot.com/pricing')
  })
})

describe('checkout recovery emails', () => {
  it('builds a founder-written buyer recovery email with safe HTML escaping', () => {
    const email = buildCheckoutRecoveryEmail({
      planName: 'TinyPivot UI — Single App',
      isMcpPlan: false,
      recoveryUrl: RECOVERY_URL,
      customerName: 'Alex <Admin> Rivera',
    })

    expect(email.subject).toBe('Any questions about TinyPivot UI?')
    expect(email.html).toContain('Hi Alex,')
    expect(email.html).toContain('TinyPivot UI — Single App')
    expect(email.html).toContain(`href="${RECOVERY_URL}"`)
    expect(email.html).toContain('one-time follow-up')
    expect(email.text).toContain(RECOVERY_URL)
  })

  it('builds a Studio subject for MCP plans and prefixes [TEST] in dev', () => {
    const email = buildCheckoutRecoveryEmail({
      planName: 'TinyPivot MCP — Pro (Yearly)',
      isMcpPlan: true,
      recoveryUrl: RECOVERY_URL,
    }, { isDev: true })

    expect(email.subject).toBe('[TEST] Any questions about TinyPivot Studio?')
    expect(email.html).toContain('Hi there,')
  })

  it('builds an owner alert summarizing opt-out or delivery status', () => {
    const target = extractRecoveryTarget({
      id: 'cs_live_999',
      payment_status: 'unpaid',
      amount_total: 14900,
      customer_details: { email: 'cto@company.com', name: 'Sam Lee', address: { country: 'DE' } },
      metadata: { plan: 'unlimited' },
      consent: { promotions: 'opt_out' },
      after_expiration: { recovery: { url: RECOVERY_URL } },
    })!

    const alert = buildAbandonedCheckoutAlertEmail(target, false)
    expect(alert.subject).toContain('TinyPivot UI — Unlimited Apps ($149) — cto@company.com')
    expect(alert.text).toContain('opted out')
    expect(alert.text).toContain('Country: DE')
  })
})
