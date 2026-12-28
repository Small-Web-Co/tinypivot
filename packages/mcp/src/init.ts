import type { ChartThemePreset } from '@smallwebco/tinypivot-core'
import type { McpLicenseInfo } from './license.js'
import type { DetectedWarehouse } from './warehouse-detect.js'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { CHART_THEME_IDS } from '@smallwebco/tinypivot-core'
import { EXTENSION_HEADER } from './agent-bridge.js'
import { askForChartFile } from './init-chart.js'
import { ensureMachineActivated } from './license-refresh.js'
import { inspectMcpLicenseKey } from './license.js'
import { buildOpenCodePluginSource } from './opencode-plugin.js'
import { buildPiExtensionSource, PI_ENTRY_EXTRAS } from './pi-extension.js'
import { hasPromptedForUpdates, markUpdatesPrompted, saveVisualThemePreference } from './store.js'
import { getPackageVersion, recordTelemetry } from './telemetry.js'
import { CONNECTABLE_WAREHOUSES, detectWarehouses } from './warehouse-detect.js'

export const VALID_INIT_TARGETS = [
  'claude',
  'claude-desktop',
  'cursor',
  'opencode',
  'antigravity',
  'antigravity-cli',
  'pi',
  'codex',
] as const

const VALID_INIT_TARGET_SET = new Set<string>(VALID_INIT_TARGETS)

interface InitOptions {
  local: boolean
  all: boolean
  dryRun: boolean
  noRules: boolean
  noEmail: boolean
  /** -y / --yes: no questions at all. */
  yes: boolean
  json: boolean
  targets: Set<string> | null
  licenseKey?: string
  licenseInfo?: McpLicenseInfo
  email?: string
  theme?: ChartThemePreset
  /** Warehouses to connect: `all` detected ones, a chosen set, or none. */
  connect: Set<string> | 'all' | null
  /** Settings for the warehouses being connected, written into each server entry. */
  connectEnv?: Record<string, string>
}

export interface UpdatesOptInResult {
  status: 'subscribed' | 'skipped' | 'failed'
  alreadySubscribed?: boolean
}

export interface InitDeps {
  isInteractive?: () => boolean
  promptLine?: (question: string) => Promise<string | null>
  subscribe?: (email: string, tier: 'free' | 'pro') => Promise<{ ok: boolean, alreadySubscribed?: boolean }>
  platform?: NodeJS.Platform
  fetchImpl?: typeof fetch
  /** Charts a file and serves it in Studio until the user stops it. Left out, init does not offer a chart. */
  chartFile?: (filePath: string, options: { licenseKey?: string, theme?: ChartThemePreset }) => Promise<void>
}

export interface TargetResult {
  id: string
  label: string
  configPath: string
  status: 'updated' | 'skipped' | 'unchanged' | 'error'
  detail: string
}

export interface InitSummary {
  warehouses?: { detected: Array<{ id: string, found: string }>, connected: string[] }
  ok: boolean
  exitCode: number
  dryRun: boolean
  mode: 'local' | 'npx'
  spec: string
  configuredCount: number
  errorCount: number
  results: TargetResult[]
  license?: { status: 'mcp', plan: 'pro' | 'team', expiry?: string }
  updates?: UpdatesOptInResult
  error?: string
  hint?: string
  validTargets?: readonly string[]
  availableThemes?: readonly string[]
}

/**
 * What generated configs hand to npx. The @latest tag makes npx check the registry on every
 * start, so a new release reaches users without re-running init. A bare name reuses npx's cache.
 */
export const MCP_NPX_SPEC = '@smallwebco/tinypivot-mcp@latest'

const RULE_START = '<!-- tinypivot:start -->'
const RULE_END = '<!-- tinypivot:end -->'
const RULE_TEST_RE = /<!-- tinypivot(?:-mcp)?:start -->[\s\S]*?<!-- tinypivot(?:-mcp)?:end -->/
const RULE_REPLACE_RE = /<!-- tinypivot(?:-mcp)?:start -->[\s\S]*?<!-- tinypivot(?:-mcp)?:end -->/g

// The rule blocks are read on every request in every session, charting or not: keep them to the
// one behaviour the server's own instructions cannot guarantee, using TinyPivot at all.
const RULE_HEADING = '## Charts & pivot tables (TinyPivot MCP)'
const RULE_USE = 'Whenever an answer shows figures (a ranking, a breakdown by category, a comparison, a trend, a chart or a pivot), present them with the `tinypivot` MCP server instead of a Markdown table or a chart you draw yourself.'

export const TINYPIVOT_CLAUDE_RULE_BLOCK = `${RULE_START}
${RULE_HEADING}
${RULE_USE} In a terminal, show its Markdown pivot table verbatim; for a chart, give the takeaway, the key numbers and the Studio link.
${RULE_END}`

export const TINYPIVOT_PI_RULE_BLOCK = `${RULE_START}
${RULE_HEADING}
${RULE_USE} The TinyPivot pi extension already shows each card, so reply with the takeaways and the Studio link. \`/tinypivot\` opens Studio and \`/tinypivot-theme\` switches themes.
${RULE_END}`

export function upsertTinyPivotRuleBlock(existing: string, block = TINYPIVOT_CLAUDE_RULE_BLOCK): string {
  if (RULE_TEST_RE.test(existing)) {
    // Replace first occurrence and strip any accidental duplicates cleanly
    let replaced = false
    return existing.replace(RULE_REPLACE_RE, () => {
      if (replaced)
        return ''
      replaced = true
      return block
    }).replace(/\n{3,}/g, '\n\n')
  }
  const sep = existing.trim().length > 0 ? '\n\n' : ''
  return `${existing.trimEnd()}${sep}${block}\n`
}

function printHelp() {
  console.log(`
TinyPivot MCP — Multi-Harness Installer

Usage:
  npx @smallwebco/tinypivot-mcp@latest init [options]

Options:
  --local                 Wire this local build (node <path>/dist/cli.js) instead of npx
  --targets=<list>        Comma-separated harnesses to configure:
                          claude, claude-desktop, cursor, opencode, antigravity, antigravity-cli, pi, codex
  --all                   Configure all supported harnesses even if not yet detected
  --license=<key>         Write TINYPIVOT_LICENSE_KEY into each configured server env
  --email=<addr>          Opt in to TinyPivot MCP release notes & product updates
  --no-email              Skip the interactive release-updates email prompt
  -y, --yes               Skip every prompt (release updates, and charting one of your files)
  --theme=<id>            Set default visual theme (${CHART_THEME_IDS.join(', ')})
  --connect[=<list>]      Let your agent query warehouses you are already signed in to (read-only):
                          ${CONNECTABLE_WAREHOUSES.join(', ')}. Bare --connect connects every one found.
                          Only a project, connection or profile name is written, never a secret.
  --no-rules              Skip adding auto-use TinyPivot rules to CLAUDE.md / AGENTS.md
  --dry-run               Preview planned changes without writing files
  --json                  Print machine-readable JSON to stdout (no prompts, real exit codes)
  -h, --help              Show this help message

Privacy:
  Anonymous, zero-PII telemetry (event, tool name, row bucket, client name, OS) is
  enabled by default. Disable anytime with TINYPIVOT_TELEMETRY=0 or DO_NOT_TRACK=1.
`.trim())
}

type ParseArgsResult
  = | { kind: 'help' }
    | { kind: 'ok', opts: InitOptions }
    | { kind: 'error', json: boolean, error: string, hint?: string, validTargets?: readonly string[], availableThemes?: readonly string[] }

function formatExpiryDate(expiry?: string): string {
  if (!expiry || expiry.length !== 8)
    return expiry ?? 'unknown date'
  return `${expiry.slice(0, 4)}-${expiry.slice(4, 6)}-${expiry.slice(6, 8)}`
}

function formatLicenseBanner(info: McpLicenseInfo): string {
  const plan = info.typeCode === 'MCPT' ? 'Team' : 'Pro'
  const term = info.expiry === '20991231'
    ? 'lifetime'
    : `valid through ${formatExpiryDate(info.expiry)}, auto-renews`
  return `TinyPivot MCP ${plan} (${term})`
}

function validateLicenseOption(
  rawKey: string,
): { ok: true, key: string, info: McpLicenseInfo } | { ok: false, error: string, hint: string } {
  const key = rawKey.trim()
  if (!key) {
    return {
      ok: false,
      error: 'No license key provided for --license.',
      hint: 'Pass your TP-MCPP-... or TP-MCPT-... key from your license email.',
    }
  }
  const info = inspectMcpLicenseKey(key)
  if (info.status === 'mcp')
    return { ok: true, key, info }
  if (info.status === 'ui') {
    return {
      ok: false,
      error: 'That looks like a TinyPivot UI Library key (TP-PRO*), which applies to @smallwebco/tinypivot-react/-vue.',
      hint: 'TinyPivot MCP requires an MCP license key (TP-MCPP-* or TP-MCPT-*) from https://tiny-pivot.com/pricing.',
    }
  }
  if (info.status === 'expired') {
    return {
      ok: false,
      error: `That TinyPivot MCP license key expired on ${formatExpiryDate(info.expiry)}.`,
      hint: 'Check your email for a newer key or renew at https://tiny-pivot.com/pricing.',
    }
  }
  return {
    ok: false,
    error: 'Invalid TinyPivot MCP license key (signature check failed).',
    hint: 'Copy the full TP-MCPP-... or TP-MCPT-... key from your license email without extra spaces or line breaks.',
  }
}

const DEFAULT_SUBSCRIBE_URL = 'https://tiny-pivot.com/api/subscribe'
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function normalizeEmailInput(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed || trimmed.length > 254 || /[\r\n]/.test(trimmed))
    return null
  return EMAIL_RE.test(trimmed) ? trimmed : null
}

export async function subscribeForUpdates(
  email: string,
  tier: 'free' | 'pro',
  source: 'mcp_init' | 'studio' = 'mcp_init',
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean, alreadySubscribed?: boolean }> {
  const endpoint = process.env.TINYPIVOT_SUBSCRIBE_URL?.trim() || DEFAULT_SUBSCRIBE_URL
  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        source,
        tier,
        version: getPackageVersion(),
      }),
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(4000) : undefined,
    })
    if (!res.ok)
      return { ok: false }
    const data = await res.json().catch(() => ({})) as { alreadySubscribed?: boolean }
    return { ok: true, alreadySubscribed: Boolean(data.alreadySubscribed) }
  }
  catch {
    return { ok: false }
  }
}

async function defaultPromptLine(question: string): Promise<string | null> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    return await rl.question(question)
  }
  catch {
    return null
  }
  finally {
    rl.close()
  }
}

function defaultIsInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI)
}

function parseArgs(args: string[]): ParseArgsResult {
  const opts: InitOptions = {
    local: false,
    all: false,
    dryRun: false,
    noRules: false,
    noEmail: false,
    yes: false,
    json: args.includes('--json'),
    targets: null,
    connect: null,
  }

  for (const arg of args) {
    if (arg === '-h' || arg === '--help') {
      printHelp()
      return { kind: 'help' }
    }
    else if (arg === '--local') {
      opts.local = true
    }
    else if (arg === '--all') {
      opts.all = true
    }
    else if (arg === '--dry-run') {
      opts.dryRun = true
    }
    else if (arg === '--no-rules') {
      opts.noRules = true
    }
    else if (arg === '--no-email' || arg === '-y' || arg === '--yes') {
      opts.noEmail = true
      if (arg !== '--no-email')
        opts.yes = true
    }
    else if (arg === '--json') {
      opts.json = true
    }
    else if (arg.startsWith('--targets=')) {
      const list = arg.slice('--targets='.length).split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
      const unknown = list.filter(t => !VALID_INIT_TARGET_SET.has(t))
      if (unknown.length > 0) {
        return {
          kind: 'error',
          json: opts.json,
          error: `Unknown target(s): ${unknown.join(', ')}.`,
          hint: `Use one or more of: ${VALID_INIT_TARGETS.join(', ')}.`,
          validTargets: VALID_INIT_TARGETS,
        }
      }
      if (list.length === 0) {
        return {
          kind: 'error',
          json: opts.json,
          error: 'No targets provided for --targets.',
          hint: `Pass a comma-separated list from: ${VALID_INIT_TARGETS.join(', ')}.`,
          validTargets: VALID_INIT_TARGETS,
        }
      }
      opts.targets = new Set(list)
    }
    else if (arg === '--connect') {
      opts.connect = 'all'
    }
    else if (arg.startsWith('--connect=')) {
      const list = arg.slice('--connect='.length).split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
      const unknown = list.filter(w => !(CONNECTABLE_WAREHOUSES as readonly string[]).includes(w))
      if (unknown.length > 0 || list.length === 0) {
        return {
          kind: 'error',
          json: opts.json,
          error: unknown.length > 0 ? `Unknown warehouse(s): ${unknown.join(', ')}.` : 'No warehouses provided for --connect.',
          hint: `Use one or more of: ${CONNECTABLE_WAREHOUSES.join(', ')}.`,
        }
      }
      opts.connect = new Set(list)
    }
    else if (arg.startsWith('--license=')) {
      const checked = validateLicenseOption(arg.slice('--license='.length))
      if (!checked.ok) {
        return {
          kind: 'error',
          json: opts.json,
          error: checked.error,
          hint: checked.hint,
        }
      }
      opts.licenseKey = checked.key
      opts.licenseInfo = checked.info
    }
    else if (arg.startsWith('--email=')) {
      const email = normalizeEmailInput(arg.slice('--email='.length))
      if (!email) {
        return {
          kind: 'error',
          json: opts.json,
          error: 'Invalid email address provided for --email.',
          hint: 'Pass a valid email like --email=you@example.com, or omit it to skip.',
        }
      }
      opts.email = email
    }
    else if (arg.startsWith('--theme=')) {
      const candidate = arg.slice('--theme='.length).trim().toLowerCase()
      if ((CHART_THEME_IDS as readonly string[]).includes(candidate)) {
        opts.theme = candidate as ChartThemePreset
      }
      else {
        return {
          kind: 'error',
          json: opts.json,
          error: `Unknown theme "${candidate}".`,
          hint: `Available themes: ${CHART_THEME_IDS.join(', ')}.`,
          availableThemes: CHART_THEME_IDS,
        }
      }
    }
    else if (arg.startsWith('-')) {
      return {
        kind: 'error',
        json: opts.json,
        error: `Unknown option "${arg}".`,
        hint: 'Run "tinypivot-mcp init --help" to see supported options.',
      }
    }
  }

  return { kind: 'ok', opts }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  }
  catch {
    return false
  }
}

async function readJsonSafe(filePath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await fs.readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      return parsed as Record<string, unknown>
  }
  catch {
    // File missing or empty — start from fresh object
  }
  return {}
}

async function writeJsonPretty(filePath: string, data: Record<string, unknown>, dryRun: boolean) {
  if (dryRun)
    return
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

function getClaudeDesktopConfigPath(platform: NodeJS.Platform = process.platform): string {
  const home = os.homedir()
  if (platform === 'darwin')
    return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  if (platform === 'win32')
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude', 'claude_desktop_config.json')
}

/**
 * On Windows, Node ships `npx` as `npx.cmd` rather than an `.exe`, so non-shell `spawn("npx", ...)`
 * in MCP hosts fails with `ENOENT` unless wrapped with `cmd /c npx`.
 */
export function buildNpxLauncher(platform: NodeJS.Platform = process.platform): { command: string, args: string[] } {
  if (platform === 'win32')
    return { command: 'cmd', args: ['/c', 'npx', '-y', MCP_NPX_SPEC] }
  return { command: 'npx', args: ['-y', MCP_NPX_SPEC] }
}

function buildStdioServerEntry(opts: InitOptions, cliPath: string, platform: NodeJS.Platform = process.platform) {
  const npx = buildNpxLauncher(platform)
  const command = opts.local ? process.execPath : npx.command
  const args = opts.local ? [cliPath] : npx.args
  const entry: Record<string, unknown> = { command, args }
  const env: Record<string, string> = {}
  if (opts.licenseKey)
    env.TINYPIVOT_LICENSE_KEY = opts.licenseKey
  if (opts.theme)
    env.TINYPIVOT_THEME = opts.theme
  Object.assign(env, opts.connectEnv)
  if (Object.keys(env).length > 0)
    entry.env = env
  return entry
}

async function upsertStandardMcpJson(
  id: string,
  label: string,
  configPath: string,
  detectDir: string,
  opts: InitOptions,
  cliPath: string,
  extras: { description?: string, toolExposure?: Record<string, string> } = {},
  platform: NodeJS.Platform = process.platform,
): Promise<TargetResult> {
  const explicit = opts.targets?.has(id) ?? false
  const shouldInclude = opts.targets ? explicit : (opts.all || await exists(configPath) || await exists(detectDir))
  if (!shouldInclude) {
    return { id, label, configPath, status: 'skipped', detail: 'not detected' }
  }

  try {
    const json = await readJsonSafe(configPath)
    const mcpServers = (json.mcpServers && typeof json.mcpServers === 'object' && !Array.isArray(json.mcpServers))
      ? { ...(json.mcpServers as Record<string, unknown>) }
      : {}
    const nextEntry: Record<string, unknown> = { ...buildStdioServerEntry(opts, cliPath, platform) }
    // Preserve existing env vars (such as DATABASE_URL or TINYPIVOT_LICENSE_KEY) if already set
    const existing = mcpServers.tinypivot as Record<string, unknown> | undefined
    if (extras.description)
      nextEntry.description = extras.description
    if (extras.toolExposure) {
      // Exposure the user chose for a tool stays.
      const chosen = existing?.toolExposure && typeof existing.toolExposure === 'object' ? existing.toolExposure as Record<string, string> : {}
      nextEntry.toolExposure = { ...extras.toolExposure, ...chosen }
    }
    if (existing?.env && typeof existing.env === 'object' && !Array.isArray(existing.env)) {
      nextEntry.env = {
        ...(existing.env as Record<string, unknown>),
        ...((nextEntry.env as Record<string, unknown> | undefined) ?? {}),
      }
    }

    const before = JSON.stringify(mcpServers.tinypivot)
    const after = JSON.stringify(nextEntry)
    if (before === after) {
      return { id, label, configPath, status: 'unchanged', detail: 'already up to date' }
    }

    mcpServers.tinypivot = nextEntry
    json.mcpServers = mcpServers
    await writeJsonPretty(configPath, json, opts.dryRun)
    return {
      id,
      label,
      configPath,
      status: 'updated',
      detail: opts.dryRun ? 'would register tinypivot' : 'registered tinypivot',
    }
  }
  catch (err) {
    return {
      id,
      label,
      configPath,
      status: 'error',
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}

async function upsertOpenCodeJson(opts: InitOptions, cliPath: string, platform: NodeJS.Platform = process.platform): Promise<TargetResult> {
  const id = 'opencode'
  const label = 'OpenCode'
  const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
  const configDir = path.join(xdg, 'opencode')
  const configPath = path.join(configDir, 'opencode.json')
  const explicit = opts.targets?.has(id) ?? false
  const shouldInclude = opts.targets ? explicit : (opts.all || await exists(configPath) || await exists(configDir))
  if (!shouldInclude) {
    return { id, label, configPath, status: 'skipped', detail: 'not detected' }
  }

  try {
    const json = await readJsonSafe(configPath)
    const mcp = (json.mcp && typeof json.mcp === 'object' && !Array.isArray(json.mcp))
      ? { ...(json.mcp as Record<string, unknown>) }
      : {}
    const npx = buildNpxLauncher(platform)
    const command = opts.local ? [process.execPath, cliPath] : [npx.command, ...npx.args]
    const nextEntry: Record<string, unknown> = {
      type: 'local',
      command,
      enabled: true,
    }
    const existing = mcp.tinypivot as Record<string, unknown> | undefined
    const mergedEnv: Record<string, unknown> = {
      ...(existing?.environment && typeof existing.environment === 'object' && !Array.isArray(existing.environment)
        ? (existing.environment as Record<string, unknown>)
        : {}),
      ...(opts.connectEnv ?? {}),
      ...(opts.licenseKey ? { TINYPIVOT_LICENSE_KEY: opts.licenseKey } : {}),
      ...(opts.theme ? { TINYPIVOT_THEME: opts.theme } : {}),
    }
    if (Object.keys(mergedEnv).length > 0) {
      nextEntry.environment = mergedEnv
    }

    if (JSON.stringify(mcp.tinypivot) === JSON.stringify(nextEntry)) {
      return { id, label, configPath, status: 'unchanged', detail: 'already up to date' }
    }

    mcp.tinypivot = nextEntry
    json.mcp = mcp
    await writeJsonPretty(configPath, json, opts.dryRun)
    return {
      id,
      label,
      configPath,
      status: 'updated',
      detail: opts.dryRun ? 'would register tinypivot' : 'registered tinypivot',
    }
  }
  catch (err) {
    return {
      id,
      label,
      configPath,
      status: 'error',
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}

/** Parse `KEY = "value"` entries under `[mcp_servers.tinypivot.env]` inside our managed Codex block. */
function extractCodexEnv(block: string): Record<string, string> {
  const envHeader = block.indexOf('[mcp_servers.tinypivot.env]')
  if (envHeader === -1)
    return {}
  const env: Record<string, string> = {}
  const lines = block.slice(envHeader).split('\n').slice(1)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#'))
      continue
    if (trimmed.startsWith('['))
      break
    const match = /^([A-Z0-9_]+)\s*=\s*("(?:[^"\\]|\\.)*")$/.exec(trimmed)
    if (!match)
      continue
    try {
      const value = JSON.parse(match[2])
      if (typeof value === 'string')
        env[match[1]] = value
    }
    catch {
      // Ignore malformed TOML string literal
    }
  }
  return env
}

async function upsertCodexToml(opts: InitOptions, cliPath: string, platform: NodeJS.Platform = process.platform): Promise<TargetResult> {
  const id = 'codex'
  const label = 'Codex CLI'
  const codexDir = path.join(os.homedir(), '.codex')
  const configPath = path.join(codexDir, 'config.toml')
  const explicit = opts.targets?.has(id) ?? false
  const shouldInclude = opts.targets ? explicit : (opts.all || await exists(configPath) || await exists(codexDir))
  if (!shouldInclude) {
    return { id, label, configPath, status: 'skipped', detail: 'not detected' }
  }

  try {
    const existing = await exists(configPath) ? await fs.readFile(configPath, 'utf8') : ''
    const markerRe = /# tinypivot-mcp:start[\s\S]*?# tinypivot-mcp:end\n?/
    const existingManagedBlock = markerRe.exec(existing)?.[0] ?? ''
    const mergedEnv: Record<string, string> = {
      ...extractCodexEnv(existingManagedBlock),
      ...(opts.connectEnv ?? {}),
      ...(opts.licenseKey ? { TINYPIVOT_LICENSE_KEY: opts.licenseKey } : {}),
      ...(opts.theme ? { TINYPIVOT_THEME: opts.theme } : {}),
    }

    const npx = buildNpxLauncher(platform)
    const command = opts.local ? process.execPath : npx.command
    const args = opts.local ? [cliPath] : npx.args
    const argsToml = args.map(a => JSON.stringify(a)).join(', ')
    const codexEnvEntries = Object.entries(mergedEnv).map(([k, v]) => `${k} = ${JSON.stringify(v)}`)
    const envLines = codexEnvEntries.length > 0
      ? `\n[mcp_servers.tinypivot.env]\n${codexEnvEntries.join('\n')}\n`
      : ''
    const block = `# tinypivot-mcp:start\n[mcp_servers.tinypivot]\ncommand = ${JSON.stringify(command)}\nargs = [${argsToml}]\n${envLines}# tinypivot-mcp:end\n`

    let next: string
    if (existingManagedBlock) {
      next = existing.replace(markerRe, block)
    }
    else if (/\[mcp_servers\.tinypivot\]/.test(existing)) {
      const detail = opts.licenseKey
        ? 'existing [mcp_servers.tinypivot] section kept — add TINYPIVOT_LICENSE_KEY to [mcp_servers.tinypivot.env] manually'
        : 'existing [mcp_servers.tinypivot] section kept'
      return { id, label, configPath, status: 'unchanged', detail }
    }
    else {
      const sep = existing.length > 0 && !existing.endsWith('\n') ? '\n\n' : (existing.length > 0 ? '\n' : '')
      next = `${existing}${sep}${block}`
    }

    if (next === existing) {
      return { id, label, configPath, status: 'unchanged', detail: 'already up to date' }
    }

    if (!opts.dryRun) {
      await fs.mkdir(codexDir, { recursive: true })
      await fs.writeFile(configPath, next, 'utf8')
    }
    return {
      id,
      label,
      configPath,
      status: 'updated',
      detail: opts.dryRun ? 'would register [mcp_servers.tinypivot]' : 'registered [mcp_servers.tinypivot]',
    }
  }
  catch (err) {
    return {
      id,
      label,
      configPath,
      status: 'error',
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}

async function upsertRuleFile(
  targetId: string,
  ruleId: string,
  label: string,
  detectDir: string,
  ruleFilePath: string,
  opts: InitOptions,
  ruleBlock = TINYPIVOT_CLAUDE_RULE_BLOCK,
): Promise<TargetResult | null> {
  if (opts.noRules)
    return null
  const targeting = opts.targets ? opts.targets.has(targetId) : true
  if (!targeting)
    return null
  const explicit = opts.targets?.has(targetId) ?? false
  if (!opts.all && !explicit && !await exists(detectDir))
    return null

  try {
    const existing = await exists(ruleFilePath) ? await fs.readFile(ruleFilePath, 'utf8') : ''
    const next = upsertTinyPivotRuleBlock(existing, ruleBlock)

    if (next === existing) {
      return { id: ruleId, label, configPath: ruleFilePath, status: 'unchanged', detail: 'default-chart rule already present' }
    }
    if (!opts.dryRun) {
      await fs.mkdir(path.dirname(ruleFilePath), { recursive: true })
      await fs.writeFile(ruleFilePath, next, 'utf8')
    }
    return {
      id: ruleId,
      label,
      configPath: ruleFilePath,
      status: 'updated',
      detail: opts.dryRun ? 'would add default-chart TinyPivot rule' : 'added default-chart TinyPivot rule',
    }
  }
  catch (err) {
    return {
      id: ruleId,
      label,
      configPath: ruleFilePath,
      status: 'error',
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}

/** The agent extensions init writes: each connects its agent to TinyPivot Studio. */
export const AGENT_EXTENSIONS = {
  pi: {
    label: 'pi Studio & UI',
    path: (home = os.homedir()) => path.join(home, '.pi', 'agent', 'extensions', 'tinypivot.ts'),
    detectDir: (home = os.homedir()) => path.join(home, '.pi'),
    build: buildPiExtensionSource,
    installs: 'Studio messages, 24-bit cards, /tinypivot & /tinypivot-theme',
  },
  opencode: {
    label: 'OpenCode Studio',
    path: (home = os.homedir()) => path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode', 'plugins', 'tinypivot.js'),
    detectDir: (home = os.homedir()) => path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode'),
    build: buildOpenCodePluginSource,
    installs: 'live Studio messages plugin',
  },
} as const

export type AgentExtension = keyof typeof AGENT_EXTENSIONS

/**
 * Brings an installed TinyPivot agent extension up to this version, so the Studio can reach the
 * agent without the user re-running init. Only TinyPivot's own file is touched, and only when it
 * carries the header init writes; a missing file is left missing. Agents load extensions when a
 * session starts, so an update takes effect in the next one.
 */
export async function refreshAgentExtension(
  agent: AgentExtension,
  filePath: string = AGENT_EXTENSIONS[agent].path(),
): Promise<'current' | 'updated' | 'absent' | 'custom'> {
  const existing = await exists(filePath) ? await fs.readFile(filePath, 'utf8') : null
  if (existing === null)
    return 'absent'
  if (!existing.startsWith(EXTENSION_HEADER))
    return 'custom'
  const next = AGENT_EXTENSIONS[agent].build()
  if (existing === next)
    return 'current'
  await fs.writeFile(filePath, next, 'utf8')
  return 'updated'
}

async function upsertAgentExtension(agent: AgentExtension, opts: InitOptions): Promise<TargetResult | null> {
  const spec = AGENT_EXTENSIONS[agent]
  const explicit = opts.targets?.has(agent) ?? false
  if (opts.targets && !explicit)
    return null
  const home = os.homedir()
  const filePath = spec.path(home)
  if (!opts.all && !explicit && !await exists(spec.detectDir(home)))
    return null

  const result = (status: TargetResult['status'], detail: string): TargetResult =>
    ({ id: `${agent}-extension`, label: spec.label, configPath: filePath, status, detail })
  try {
    const next = spec.build()
    const existing = await exists(filePath) ? await fs.readFile(filePath, 'utf8') : ''
    if (existing === next)
      return result('unchanged', `${spec.installs} already installed`)
    if (!opts.dryRun) {
      await fs.mkdir(path.dirname(filePath), { recursive: true })
      await fs.writeFile(filePath, next, 'utf8')
    }
    return result('updated', `${opts.dryRun ? 'would install' : 'installed'} ${spec.installs}`)
  }
  catch (err) {
    return result('error', err instanceof Error ? err.message : String(err))
  }
}

async function upsertAllAgentRules(opts: InitOptions): Promise<TargetResult[]> {
  const home = os.homedir()
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config')
  const candidates = await Promise.all([
    upsertRuleFile('claude', 'claude-rules', 'Claude Code Rules', path.join(home, '.claude'), path.join(home, '.claude', 'CLAUDE.md'), opts),
    upsertRuleFile('pi', 'pi-rules', 'pi Rules', path.join(home, '.pi'), path.join(home, '.pi', 'agent', 'AGENTS.md'), opts, TINYPIVOT_PI_RULE_BLOCK),
    upsertAgentExtension('pi', opts),
    upsertRuleFile('codex', 'codex-rules', 'Codex Rules', path.join(home, '.codex'), path.join(home, '.codex', 'AGENTS.md'), opts),
    upsertRuleFile('opencode', 'opencode-rules', 'OpenCode Rules', path.join(xdg, 'opencode'), path.join(xdg, 'opencode', 'AGENTS.md'), opts),
    upsertAgentExtension('opencode', opts),
  ])
  return candidates.filter((r): r is TargetResult => r !== null)
}

/** The detected warehouses that `--connect` asked for. */
export function chooseWarehouses(detected: DetectedWarehouse[], connect: InitOptions['connect']): DetectedWarehouse[] {
  if (!connect)
    return []
  return connect === 'all' ? detected : detected.filter(w => connect.has(w.id))
}

function printWarehouses(detected: DetectedWarehouse[], connected: DetectedWarehouse[], connect: InitOptions['connect']): void {
  if (connected.length > 0) {
    console.log('\nConnected warehouses (queried directly, read-only):')
    for (const w of connected)
      console.log(`  ✓ ${w.label.padEnd(18)} ${w.found}`)
  }
  const missing = connect instanceof Set ? [...connect].filter(id => !connected.some(w => w.id === id)) : []
  if (missing.length > 0)
    console.log(`\n  No existing sign-in found for: ${missing.join(', ')}. See https://tiny-pivot.com/docs for setting one up.`)
  const offered = detected.filter(w => !connected.includes(w))
  if (offered.length > 0) {
    console.log('\nWarehouses you are already signed in to:')
    for (const w of offered)
      console.log(`  · ${w.label.padEnd(18)} ${w.found}`)
    console.log(`  Let your agent query them directly with: init --connect=${offered.map(w => w.id).join(',')}`)
  }
}

async function promptForUpdatesEmail(
  promptLine: (question: string) => Promise<string | null>,
): Promise<string | null> {
  console.log('\nStay in the loop on TinyPivot MCP updates (optional):')
  console.log('  TinyPivot ships fast — new warehouse connectors, AI harness fixes (Claude, Pi,')
  console.log('  Cursor, OpenCode), and major free & Pro features land weekly. Drop your email')
  console.log('  so we can send concise release notes and early-access updates.')
  console.log('  Zero spam · kept separate from anonymous telemetry · one-click unsubscribe.')

  const first = await promptLine('  Email (press Enter to skip): ')
  if (!first || !first.trim())
    return null

  const validFirst = normalizeEmailInput(first)
  if (validFirst)
    return validFirst

  console.log('  That does not look like a valid email address.')
  const second = await promptLine('  Email (or press Enter to skip): ')
  if (!second || !second.trim())
    return null

  const validSecond = normalizeEmailInput(second)
  if (!validSecond)
    console.log('  Skipping — invalid email format.')
  return validSecond
}

async function submitUpdatesOptIn(
  email: string,
  tier: 'free' | 'pro',
  deps: InitDeps,
  quiet: boolean,
): Promise<UpdatesOptInResult> {
  const subscribeFn = deps.subscribe ?? ((addr, plan) => subscribeForUpdates(addr, plan))
  const result = await subscribeFn(email, tier)
  markUpdatesPrompted()

  if (!result.ok) {
    if (!quiet)
      console.log('  · Could not reach tiny-pivot.com right now — retry anytime with: init --email=you@example.com')
    return { status: 'failed' }
  }

  if (!quiet) {
    const note = result.alreadySubscribed
      ? 'You are already subscribed to TinyPivot MCP release updates.'
      : 'Subscribed — we will only email you for meaningful TinyPivot updates (one-click unsubscribe anytime).'
    console.log(`  ✓ ${note}`)
  }
  return { status: 'subscribed', alreadySubscribed: result.alreadySubscribed }
}

async function handleInteractiveUpdatesOptIn(
  opts: InitOptions,
  ok: boolean,
  deps: InitDeps,
): Promise<UpdatesOptInResult | undefined> {
  if (!ok || opts.dryRun || opts.json || opts.noEmail || opts.email)
    return undefined

  const isInteractive = deps.isInteractive ?? defaultIsInteractive
  if (!isInteractive() || hasPromptedForUpdates())
    return undefined

  const promptLine = deps.promptLine ?? defaultPromptLine
  const email = await promptForUpdatesEmail(promptLine)
  if (!email) {
    markUpdatesPrompted()
    console.log('  · Skipped — opt in anytime with: npx @smallwebco/tinypivot-mcp@latest init --email=you@example.com')
    return { status: 'skipped' }
  }

  return await submitUpdatesOptIn(email, opts.licenseKey ? 'pro' : 'free', deps, false)
}

/** Last step of an interactive init: chart a file the user already has. */
async function offerOwnFileChart(opts: InitOptions, ok: boolean, deps: InitDeps): Promise<void> {
  if (!deps.chartFile || !ok || opts.dryRun || opts.json || opts.yes || !(deps.isInteractive ?? defaultIsInteractive)())
    return
  const filePath = await askForChartFile(deps.promptLine ?? defaultPromptLine)
  if (!filePath)
    return
  try {
    await deps.chartFile(filePath, { licenseKey: opts.licenseKey, theme: opts.theme })
  }
  catch (err) {
    // The install itself worked, so an unreadable file is a note rather than a failed init.
    console.log(`  Could not chart ${path.basename(filePath)}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

export async function runInitCommand(args: string[], deps: InitDeps = {}): Promise<InitSummary | null> {
  const parsed = parseArgs(args)
  if (parsed.kind === 'help')
    return null

  const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'cli.js')

  if (parsed.kind === 'error') {
    const summary: InitSummary = {
      ok: false,
      exitCode: 1,
      dryRun: false,
      mode: 'npx',
      spec: MCP_NPX_SPEC,
      configuredCount: 0,
      errorCount: 1,
      results: [],
      error: parsed.error,
      hint: parsed.hint,
      ...(parsed.validTargets ? { validTargets: parsed.validTargets } : {}),
      ...(parsed.availableThemes ? { availableThemes: parsed.availableThemes } : {}),
    }
    if (parsed.json) {
      console.log(JSON.stringify(summary, null, 2))
    }
    else {
      console.error(`${parsed.error}${parsed.hint ? ` ${parsed.hint}` : ''}`)
    }
    return summary
  }

  const opts = parsed.opts
  const home = os.homedir()
  const detected = detectWarehouses(process.env, home)
  const connected = chooseWarehouses(detected, opts.connect)
  opts.connectEnv = Object.assign({}, ...connected.map(w => w.env))
  const mode = opts.local ? 'local' as const : 'npx' as const
  const spec = opts.local ? cliPath : MCP_NPX_SPEC

  let activationSummary: { seats?: number, activeSeats?: number, cached?: boolean } | undefined
  if (opts.licenseKey && !opts.dryRun) {
    const activation = await ensureMachineActivated(opts.licenseKey, { fetchFn: deps.fetchImpl })
    if (!activation.ok && activation.blocked) {
      const msg = activation.message || 'Machine seat limit reached for this license.'
      const summary: InitSummary = {
        ok: false,
        exitCode: 1,
        dryRun: false,
        mode,
        spec,
        configuredCount: 0,
        errorCount: 1,
        results: [],
        error: msg,
        hint: 'Run "npx @smallwebco/tinypivot-mcp@latest deactivate" on an old machine to free a slot, or add seats at https://tiny-pivot.com/pricing.',
      }
      if (opts.json)
        console.log(JSON.stringify(summary, null, 2))
      else
        console.error(msg)
      return summary
    }
    if (activation.seats)
      activationSummary = { seats: activation.seats, activeSeats: activation.activeSeats, cached: activation.cached }
  }

  if (!opts.json) {
    console.log(`\nTinyPivot MCP Installer (${opts.local ? `local: ${cliPath}` : `npx ${MCP_NPX_SPEC}`})${opts.dryRun ? ' [DRY RUN]' : ''}\n`)
    if (activationSummary?.seats) {
      const seatLabel = activationSummary.activeSeats
        ? `seat ${activationSummary.activeSeats} of ${activationSummary.seats}`
        : `${activationSummary.seats} ${activationSummary.seats === 1 ? 'machine' : 'machines'}`
      console.log(`  ✓ Machine activated (${seatLabel})\n`)
    }
  }

  const platform = deps.platform ?? process.platform
  const claudeDesktopPath = getClaudeDesktopConfigPath(platform)
  const results: TargetResult[] = [
    await upsertStandardMcpJson(
      'claude',
      'Claude Code',
      path.join(home, '.claude.json'),
      path.join(home, '.claude'),
      opts,
      cliPath,
      {},
      platform,
    ),
    await upsertStandardMcpJson(
      'claude-desktop',
      'Claude Desktop',
      claudeDesktopPath,
      path.dirname(claudeDesktopPath),
      opts,
      cliPath,
      {},
      platform,
    ),
    await upsertStandardMcpJson(
      'cursor',
      'Cursor',
      path.join(home, '.cursor', 'mcp.json'),
      path.join(home, '.cursor'),
      opts,
      cliPath,
      {},
      platform,
    ),
    await upsertStandardMcpJson(
      'antigravity',
      'Antigravity',
      path.join(home, '.gemini', 'antigravity', 'mcp_config.json'),
      path.join(home, '.gemini', 'antigravity'),
      opts,
      cliPath,
      {},
      platform,
    ),
    // The Antigravity CLI (`agy`) keeps its own MCP list, separate from the IDE's.
    await upsertStandardMcpJson(
      'antigravity-cli',
      'Antigravity CLI',
      path.join(home, '.gemini', 'config', 'mcp_config.json'),
      path.join(home, '.gemini', 'antigravity-cli'),
      opts,
      cliPath,
      {},
      platform,
    ),
    await upsertStandardMcpJson(
      'pi',
      'pi',
      path.join(home, '.pi', 'agent', 'mcp.json'),
      path.join(home, '.pi'),
      opts,
      cliPath,
      PI_ENTRY_EXTRAS,
      platform,
    ),
    await upsertOpenCodeJson(opts, cliPath, platform),
    await upsertCodexToml(opts, cliPath, platform),
  ]

  if (opts.theme && !opts.dryRun) {
    saveVisualThemePreference(opts.theme)
  }

  const ruleResults = await upsertAllAgentRules(opts)
  results.push(...ruleResults)

  const configuredCount = results.filter(r => r.status === 'updated' || r.status === 'unchanged').length
  const errorCount = results.filter(r => r.status === 'error').length
  const ok = errorCount === 0 && configuredCount > 0

  if (!opts.dryRun) {
    const configuredTargets = results
      .filter(r => (r.status === 'updated' || r.status === 'unchanged') && VALID_INIT_TARGET_SET.has(r.id))
      .map(r => r.id)
    recordTelemetry({
      event: 'init',
      tier: opts.licenseKey ? 'pro' : 'free',
      outcome: ok ? 'ok' : 'error',
      client: configuredTargets.length > 0 ? configuredTargets.join(',').slice(0, 48) : undefined,
      feature: connected.length > 0 ? connected.map(w => w.id).join(',').slice(0, 40) : undefined,
    })
  }
  const hint = configuredCount === 0
    ? 'No supported AI harness configs were detected. Re-run with --all or --targets=claude,cursor,opencode.'
    : undefined

  const licenseSummary = opts.licenseInfo
    ? {
        status: 'mcp' as const,
        plan: (opts.licenseInfo.typeCode === 'MCPT' ? 'team' : 'pro') as 'pro' | 'team',
        ...(opts.licenseInfo.expiry ? { expiry: opts.licenseInfo.expiry } : {}),
      }
    : undefined

  let updatesResult: UpdatesOptInResult | undefined
  if (opts.email && ok && !opts.dryRun) {
    updatesResult = await submitUpdatesOptIn(opts.email, opts.licenseKey ? 'pro' : 'free', deps, true)
  }

  const summary: InitSummary = {
    ok,
    exitCode: ok ? 0 : 1,
    dryRun: opts.dryRun,
    mode,
    spec,
    configuredCount,
    errorCount,
    results,
    ...(licenseSummary ? { license: licenseSummary } : {}),
    ...(updatesResult ? { updates: updatesResult } : {}),
    warehouses: {
      detected: detected.map(({ id, found }) => ({ id, found })),
      connected: connected.map(w => w.id),
    },
    ...(hint ? { hint } : {}),
  }

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2))
    return summary
  }

  const iconFor: Record<TargetResult['status'], string> = {
    updated: '✓',
    unchanged: '·',
    skipped: '-',
    error: '✗',
  }

  for (const r of results) {
    if (r.status === 'skipped' && !opts.targets)
      continue
    console.log(`  ${iconFor[r.status]} ${r.label.padEnd(18)} ${r.detail} (${r.configPath})`)
  }

  if (opts.licenseInfo) {
    console.log(`\n  ✓ License verified: ${formatLicenseBanner(opts.licenseInfo)}`)
  }

  if (updatesResult?.status === 'subscribed') {
    const note = updatesResult.alreadySubscribed
      ? 'You are already subscribed to TinyPivot MCP release updates.'
      : 'Subscribed — we will only email you for meaningful TinyPivot updates (one-click unsubscribe anytime).'
    console.log(`\n  ✓ ${note}`)
  }
  else if (updatesResult?.status === 'failed') {
    console.log('\n  · Could not reach tiny-pivot.com right now — retry anytime with: init --email=you@example.com')
  }

  printWarehouses(detected, connected, opts.connect)

  if (configuredCount === 0) {
    console.log(`\n  ${hint}`)
  }
  else if (opts.licenseInfo) {
    console.log('\nNext steps:')
    console.log('  1. Restart your AI client(s) so the tinypivot MCP server loads with your license.')
    console.log('  2. Confirm it worked: ask your agent "Open TinyPivot" — the watermark is gone and all 62 visual themes are unlocked.')
  }
  else {
    console.log('\nNext steps:')
    console.log('  1. Chart one of your own files: npx @smallwebco/tinypivot-mcp@latest ./your-data.csv (no file handy? Use "demo" instead of a path)')
    console.log('  2. Restart your AI client(s), then ask: "Open TinyPivot and chart sample SaaS revenue by region" (or run /tinypivot in pi).')
    console.log('  3. Free tier includes unlimited local files (CSV, Excel, Parquet, JSON), charts, SQL, Studio + lineage, basic stats, and 3 free deep-audit previews.')
    console.log('     Upgrade to Pro ($49 once, no subscription) for direct warehouses (BigQuery, Snowflake, Databricks, ClickHouse, Postgres, MySQL), unlimited deep SQL trap guards, full Data Science shelf, Recursive Data Memory, white-label HTML/.xlsx, and all 62 themes: https://tiny-pivot.com/pricing')
  }

  if (!updatesResult) {
    const interactiveResult = await handleInteractiveUpdatesOptIn(opts, ok, deps)
    if (interactiveResult)
      summary.updates = interactiveResult
  }

  await offerOwnFileChart(opts, ok, deps)

  console.log('')
  return summary
}
