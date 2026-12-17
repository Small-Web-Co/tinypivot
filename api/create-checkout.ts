/**
 * Vercel Serverless Function: Create Stripe Checkout Session
 */

import type { VercelRequest, VercelResponse } from '@vercel/node'
import Stripe from 'stripe'
import { applyCors, getClientIP, handlePreflight, rejectDisallowedOrigin } from './_lib/http.js'
import { checkRateLimit } from './_lib/rate-limit.js'

interface PlanConfig {
  priceId: string | undefined
  extraSeatPriceId?: string
  mode: 'payment' | 'subscription'
  cancelPath: string
}

function parseRequestedSeats(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw))
    return Math.max(1, Math.min(100, Math.floor(raw)))
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Number.parseInt(raw, 10)
    if (Number.isFinite(parsed))
      return Math.max(1, Math.min(100, parsed))
  }
  return 1
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const cors = applyCors(req, res)

  if (!cors.allowed) {
    return rejectDisallowedOrigin(res)
  }

  if (req.method === 'OPTIONS') {
    return handlePreflight(res)
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  if (!process.env.STRIPE_SECRET_KEY) {
    console.error('Missing STRIPE_SECRET_KEY')
    return res.status(500).json({ error: 'Server configuration error: Missing Stripe key' })
  }

  const rateCheck = await checkRateLimit(getClientIP(req), {
    perMinute: Number(process.env.CHECKOUT_RATE_LIMIT_PER_MINUTE) || 20,
    perDay: Number(process.env.CHECKOUT_RATE_LIMIT_DAILY) || 200,
  })

  if (!rateCheck.allowed) {
    res.setHeader('Retry-After', String(rateCheck.retryAfter))
    return res.status(429).json({
      error: rateCheck.reason,
      retryAfter: rateCheck.retryAfter,
    })
  }

  const PLANS: Record<string, PlanConfig> = {
    // TinyPivot UI Library (one-time perpetual commercial licenses)
    single: {
      priceId: process.env.STRIPE_PRICE_SINGLE || 'price_1SZZLxBMwUz92tuidNM2wzOn',
      mode: 'payment',
      cancelPath: '/pricing?product=ui',
    },
    unlimited: {
      priceId: process.env.STRIPE_PRICE_UNLIMITED || 'price_1SZZMFBMwUz92tuiMy5AZ4xD',
      mode: 'payment',
      cancelPath: '/pricing?product=ui',
    },
    team: {
      priceId: process.env.STRIPE_PRICE_TEAM || 'price_1SZZMWBMwUz92tuibrSiGNhb',
      mode: 'payment',
      cancelPath: '/pricing?product=ui',
    },

    // TinyPivot MCP (One-time perpetual per-machine license: $49 1st seat + $44 each extra)
    mcp_pro: {
      priceId: process.env.STRIPE_PRICE_MCP_SEAT_FIRST || 'price_1UneA8BMwUz92tui52dEtCMI',
      extraSeatPriceId: process.env.STRIPE_PRICE_MCP_SEAT_EXTRA || 'price_1UneA8BMwUz92tuiRp9rsDdT',
      mode: 'payment',
      cancelPath: '/pricing',
    },

    // Legacy MCP plans kept for backward compatibility
    mcp_pro_yearly: {
      priceId: process.env.STRIPE_PRICE_MCP_PRO_YEARLY || 'price_1UfR6nBMwUz92tuiR83KcMYF',
      mode: 'subscription',
      cancelPath: '/pricing',
    },
    mcp_pro_lifetime: {
      priceId: process.env.STRIPE_PRICE_MCP_PRO_LIFETIME || 'price_1UfRhNBMwUz92tuiDxc0F0Ht',
      mode: 'payment',
      cancelPath: '/pricing',
    },
    mcp_team_yearly: {
      priceId: process.env.STRIPE_PRICE_MCP_TEAM_YEARLY || 'price_1UfR73BMwUz92tuiNd8bx6A7',
      mode: 'subscription',
      cancelPath: '/pricing',
    },
  }

  try {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
      apiVersion: '2025-02-24.acacia',
    })

    const { plan, seats: rawSeats } = req.body as { plan: string, seats?: number | string }
    const planConfig = plan ? PLANS[plan] : undefined

    if (!plan || !planConfig || !planConfig.priceId) {
      console.error('Invalid plan or missing price:', { plan })
      return res.status(400).json({ error: `Invalid plan: ${plan}` })
    }

    const seats = plan === 'mcp_pro' ? parseRequestedSeats(rawSeats) : 1
    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[] = [
      {
        price: planConfig.priceId,
        quantity: 1,
      },
    ]
    if (plan === 'mcp_pro' && seats > 1 && planConfig.extraSeatPriceId) {
      lineItems.push({
        price: planConfig.extraSeatPriceId,
        quantity: seats - 1,
      })
    }

    const baseUrl = process.env.BASE_URL || 'https://tiny-pivot.com'
    const expiresAt = Math.floor(Date.now() / 1000) + 3600 // 1 hour so abandoned-checkout recovery fires promptly

    const successParams = new URLSearchParams({
      plan,
      ...(plan === 'mcp_pro' ? { seats: String(seats) } : {}),
    })

    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: planConfig.mode,
      payment_method_types: ['card'],
      expires_at: expiresAt,
      after_expiration: {
        recovery: {
          enabled: true,
          allow_promotion_codes: true,
        },
      },
      consent_collection: {
        promotions: 'auto',
      },
      automatic_tax: {
        enabled: true,
      },
      tax_id_collection: {
        enabled: true,
      },
      billing_address_collection: 'auto',
      allow_promotion_codes: true,
      line_items: lineItems,
      success_url: `${baseUrl}/success?session_id={CHECKOUT_SESSION_ID}&${successParams.toString()}`,
      cancel_url: `${baseUrl}${planConfig.cancelPath}`,
      metadata: {
        plan,
        ...(plan === 'mcp_pro' ? { seats: String(seats) } : {}),
      },
    }

    if (planConfig.mode === 'payment') {
      sessionParams.invoice_creation = { enabled: true }
    }
    else {
      sessionParams.subscription_data = {
        metadata: { plan },
      }
    }

    const session = await stripe.checkout.sessions.create(sessionParams)
    return res.status(200).json({ url: session.url })
  }
  catch (error) {
    console.error('Stripe error:', error)
    return res.status(500).json({ error: 'Could not create checkout session' })
  }
}
