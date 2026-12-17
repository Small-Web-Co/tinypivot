/**
 * License fulfillment email builder shared by the Stripe webhook and unit tests.
 */

export const PLAN_NAMES: Record<string, string> = {
  single: 'TinyPivot UI — Single App',
  unlimited: 'TinyPivot UI — Unlimited Apps',
  team: 'TinyPivot UI — Team License',
  mcp_pro: 'TinyPivot MCP — Pro',
  mcp_pro_yearly: 'TinyPivot MCP — Pro (Yearly)',
  mcp_pro_lifetime: 'TinyPivot MCP — Pro (Lifetime)',
  mcp_team_yearly: 'TinyPivot MCP — Team 5 Seats (Yearly)',
}

export interface LicenseEmailContent {
  subject: string
  html: string
  text: string
}

const KEY_PRE_STYLE = 'background: #f4f4f4; padding: 14px 16px; border-radius: 8px; font-size: 14px; font-family: monospace; word-break: break-all; white-space: pre-wrap;'
const CMD_PRE_STYLE = 'background: #1e1e1e; color: #d4d4d4; padding: 14px 16px; border-radius: 8px; font-size: 13px; font-family: monospace; word-break: break-all; white-space: pre-wrap;'

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function buildMcpSections(licenseKey: string, seats: number, isPerMachine: boolean): { html: string, text: string } {
  const safeKey = escapeHtml(licenseKey)
  const initCmd = `npx @smallwebco/tinypivot-mcp@latest init --license=${licenseKey}`
  const safeInitCmd = escapeHtml(initCmd)

  const teamHtml = seats > 1
    ? `<p><strong>Sharing across ${seats} machines:</strong> Share this same key (or the <code>init</code> command above) on up to ${seats} machines — each machine activates automatically on first run.</p>`
    : ''
  const teamText = seats > 1
    ? `\nSharing across ${seats} machines:\nShare this same key (or the init command above) on up to ${seats} machines — each machine activates automatically on first run.\n`
    : ''

  const moveHtml = isPerMachine
    ? `<p><strong>Moving to a new machine:</strong> Run <code>npx @smallwebco/tinypivot-mcp@latest deactivate</code> on your old machine to free its seat immediately (inactive machines also free their slot automatically after 30 days).</p>`
    : ''
  const moveText = isPerMachine
    ? 'Moving to a new machine: run "npx @smallwebco/tinypivot-mcp@latest deactivate" on your old machine to free its seat immediately (inactive machines also free their slot automatically after 30 days).'
    : ''

  const html = `
<h2>Activate in 2 steps</h2>
<p><strong>1. Run this command in your terminal</strong> (activates this machine and configures every detected AI client — Claude Code, Claude Desktop, Cursor, Antigravity, OpenCode, Codex CLI, and pi):</p>
<pre style="${CMD_PRE_STYLE}">${safeInitCmd}</pre>
<p><strong>2. Restart your AI client</strong> so it reloads TinyPivot with your license.</p>
<p><strong>Confirm it worked:</strong> Ask your agent <code>"Open TinyPivot"</code> — the watermark is gone and all 13 visual themes (including <code>Daylight</code>, <code>Sand</code>, <code>Graphite</code>, and <code>Paper</code>) are unlocked.</p>
<h3>Installed via a plugin, Gemini CLI, or manual config?</h3>
<ul>
  <li><strong>Claude Code plugin</strong> (<code>/plugin install tinypivot@tinypivot</code>): set the plugin's <code>license_key</code> option instead of running <code>init</code> (running <code>init</code> adds a second server entry in <code>~/.claude.json</code>).</li>
  <li><strong>Gemini CLI extension:</strong> enter your key in the extension's <strong>TinyPivot license key</strong> setting (or set <code>TINYPIVOT_LICENSE_KEY</code> in your environment).</li>
  <li><strong>Manual MCP config</strong> (Claude Desktop <code>claude_desktop_config.json</code>, Cursor <code>~/.cursor/mcp.json</code>, or any other host): add <code>"TINYPIVOT_LICENSE_KEY": "${safeKey}"</code> inside <code>mcpServers.tinypivot.env</code> and restart. See <a href="https://tiny-pivot.com/docs">tiny-pivot.com/docs</a> for config paths and examples.</li>
</ul>
${teamHtml}
${moveHtml}
<p><strong>What's unlocked:</strong> direct read-only connections to BigQuery, Snowflake, Databricks, ClickHouse, MySQL &amp; Postgres, deep SQL trap guards (join fan-out, partial periods, NULL drops, mixed currencies, outliers), 1-call deep warehouse &amp; file profiling, Recursive Data Memory, the full <code>analyze</code> Data Science shelf (SRM + Holm-Bonferroni, controlled regression, cohorts, seasonal anomalies), all 13 visual themes, double-click drill-through, styled <code>.xlsx</code> exports, and watermark-free Studio, terminal cards &amp; HTML reports.</p>`.trim()

  const text = [
    'Activate in 2 steps:',
    '1. Run this command in your terminal (activates this machine and configures every detected AI client — Claude Code, Claude Desktop, Cursor, Antigravity, OpenCode, Codex CLI, and pi):',
    '',
    `   ${initCmd}`,
    '',
    '2. Restart your AI client so it reloads TinyPivot with your license.',
    '',
    'Confirm it worked: Ask your agent "Open TinyPivot" — the watermark is gone and all 13 visual themes (including Daylight, Sand, Graphite, and Paper) are unlocked.',
    '',
    'Installed via a plugin, Gemini CLI, or manual config?',
    '- Claude Code plugin (/plugin install tinypivot@tinypivot): set the plugin\'s license_key option instead of running init (running init adds a second server entry in ~/.claude.json).',
    '- Gemini CLI extension: enter your key in the extension\'s TinyPivot license key setting (or set TINYPIVOT_LICENSE_KEY in your environment).',
    `- Manual MCP config (Claude Desktop claude_desktop_config.json, Cursor ~/.cursor/mcp.json, or any other host): add "TINYPIVOT_LICENSE_KEY": "${licenseKey}" inside mcpServers.tinypivot.env and restart. See https://tiny-pivot.com/docs for config paths and examples.`,
    teamText.trimEnd(),
    moveText,
    '',
    'What\'s unlocked: direct read-only connections to BigQuery, Snowflake, Databricks, ClickHouse, MySQL & Postgres, deep SQL trap guards (join fan-out, partial periods, NULL drops, mixed currencies, outliers), 1-call deep warehouse & file profiling, Recursive Data Memory, the full analyze Data Science shelf (SRM + Holm-Bonferroni, controlled regression, cohorts, seasonal anomalies), all 13 visual themes, double-click drill-through, styled .xlsx exports, and watermark-free Studio, terminal cards & HTML reports.',
  ].filter(Boolean).join('\n')

  return { html, text }
}

function buildUiSections(licenseKey: string): { html: string, text: string } {
  const snippet = `import { setLicenseKey } from '@smallwebco/tinypivot-react' // or '@smallwebco/tinypivot-vue'\n\nsetLicenseKey('${licenseKey}')`
  const html = `
<h2>How to use your license</h2>
<pre style="${CMD_PRE_STYLE}">${escapeHtml(snippet)}</pre>`.trim()
  const text = `How to use your license:\n\n${snippet}`
  return { html, text }
}

/**
 * Build the subject, HTML, and plain-text bodies for a TinyPivot license email.
 */
export function buildLicenseEmail(
  licenseKey: string,
  plan: string,
  options: { isDev?: boolean, seats?: number } = {},
): LicenseEmailContent {
  const isMcpPlan = plan.startsWith('mcp_')
  const isPerMachine = plan === 'mcp_pro'
  const seats = options.seats ?? (plan === 'mcp_team_yearly' ? 5 : 1)
  const isPerpetual = !isMcpPlan || plan === 'mcp_pro' || plan === 'mcp_pro_lifetime'
  const basePlanName = PLAN_NAMES[plan] || plan
  const planName = isPerMachine
    ? `${basePlanName} (${seats} ${seats === 1 ? 'machine' : 'machines'})`
    : basePlanName
  const subjectPrefix = options.isDev ? '[TEST] ' : ''

  const body = isMcpPlan
    ? buildMcpSections(licenseKey, seats, isPerMachine)
    : buildUiSections(licenseKey)

  const footerText = isPerpetual
    ? `Your ${planName || 'TinyPivot Pro'} license is perpetual for v1.x (no subscription). Add it once and you're set.`
    : `Your ${planName || 'TinyPivot MCP'} subscription is active. The key covers the year you paid for, and TinyPivot renews it automatically while the subscription stays active, so you never need to paste a new one. Manage billing or invoices anytime from your Stripe receipt link.`

  const html = [
    '<h1>Thank you for choosing TinyPivot!</h1>',
    `<p>Here is your license key for the <strong>${escapeHtml(planName)}</strong> plan:</p>`,
    `<pre style="${KEY_PRE_STYLE}">${escapeHtml(licenseKey)}</pre>`,
    body.html,
    `<p>${escapeHtml(footerText)}</p>`,
    '<p>If you have any questions, reply to this email.</p>',
    '<p>Happy analyzing!</p>',
  ].join('\n')

  const text = [
    'Thank you for choosing TinyPivot!',
    '',
    `Here is your license key for the ${planName} plan:`,
    '',
    licenseKey,
    '',
    body.text,
    '',
    footerText,
    '',
    'If you have any questions, reply to this email.',
    '',
    'Happy analyzing!',
  ].join('\n')

  return {
    subject: `${subjectPrefix}Your ${isMcpPlan ? 'TinyPivot MCP' : 'TinyPivot Pro'} License`,
    html,
    text,
  }
}
