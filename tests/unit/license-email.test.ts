import { describe, expect, it } from 'vitest'
import { buildLicenseEmail } from '../../api/_lib/license-email'

const SAMPLE_PRO_KEY = 'TP-MCPP.sub_test123-abcDEF_123-20271211'
const SAMPLE_TEAM_KEY = 'TP-MCPT.sub_team456-xyz789_000-20271211'
const SAMPLE_UI_KEY = 'TP-PRO1-sig123-20991231'

describe('buildLicenseEmail', () => {
  it('gives MCP Pro yearly buyers a clean 2-step setup, alternative paths, verification tip, and accurate Pro features', () => {
    const email = buildLicenseEmail(SAMPLE_PRO_KEY, 'mcp_pro_yearly')

    expect(email.subject).toBe('Your TinyPivot MCP License')
    // Clean <pre> contents with no leading/trailing whitespace around the key or command
    expect(email.html).toContain(`>${SAMPLE_PRO_KEY}</pre>`)
    expect(email.html).toContain(`>npx @smallwebco/tinypivot-mcp@latest init --license=${SAMPLE_PRO_KEY}</pre>`)
    expect(email.html).toContain('Activate in 2 steps')
    expect(email.html).toContain('Restart your AI client')
    expect(email.html).toContain('Confirm it worked')
    expect(email.html).toContain('Claude Code plugin')
    expect(email.html).toContain('Gemini CLI extension')
    expect(email.html).toContain('https://tiny-pivot.com/docs')
    expect(email.html).toContain('renews it automatically')
    expect(email.html).not.toContain('Sharing with your team')
    // Free-tier capabilities should not be pitched as Pro unlocks
    expect(email.html).not.toContain('unlocks unlimited rows')
    expect(email.html).not.toContain('direct read-only queries')
    expect(email.html).toContain('deep SQL trap guards')

    // Plain-text fallback carries the same key and command
    expect(email.text).toContain(SAMPLE_PRO_KEY)
    expect(email.text).toContain(`npx @smallwebco/tinypivot-mcp@latest init --license=${SAMPLE_PRO_KEY}`)
  })

  it('adds 5-seat sharing instructions for Team plans', () => {
    const email = buildLicenseEmail(SAMPLE_TEAM_KEY, 'mcp_team_yearly')

    expect(email.html).toContain('TinyPivot MCP — Team 5 Seats (Yearly)')
    expect(email.html).toContain('Sharing with your team (up to 5 seats)')
    expect(email.text).toContain('Sharing with your team (up to 5 seats)')
  })

  it('uses perpetual wording for MCP lifetime and UI plans, and prefixes [TEST] in dev', () => {
    const lifetime = buildLicenseEmail(SAMPLE_PRO_KEY, 'mcp_pro_lifetime', { isDev: true })
    expect(lifetime.subject).toBe('[TEST] Your TinyPivot MCP License')
    expect(lifetime.html).toContain('license is perpetual')
    expect(lifetime.html).not.toContain('renews it automatically')

    const ui = buildLicenseEmail(SAMPLE_UI_KEY, 'single')
    expect(ui.subject).toBe('Your TinyPivot Pro License')
    expect(ui.html).toContain(`setLicenseKey('${SAMPLE_UI_KEY}')`)
    expect(ui.html).not.toContain('init --license=')
    expect(ui.html).toContain('license is perpetual')
  })
})
