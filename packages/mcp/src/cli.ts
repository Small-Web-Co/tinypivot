#!/usr/bin/env node
import type { ChartThemePreset } from '@smallwebco/tinypivot-core'
import type { CompanionServerHandle } from './companion.js'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CHART_THEME_IDS, TERMINAL_PALETTES } from '@smallwebco/tinypivot-core'
import { startCompanionServer, STUDIO_IDLE_STOP_MS, STUDIO_INACTIVITY_STOP_MS } from './companion.js'
import { computeGainReport, formatGainReport } from './gain.js'
import { formatSessionList, HistoryStore } from './history.js'
import { runInitCommand } from './init.js'
import { deactivateMachineLicense, ensureMachineActivated, refreshLicense } from './license-refresh.js'
import { isMcpLicenseKey, isValidDemoToken } from './license.js'
import { autoDetectWarehouses, createTinyPivotMcpServer, loadAppHtml, resolveLicenseKey } from './server.js'
import { DatasetStore, FREE_TIER_ROW_LIMIT, getPreferencesPath, loadSavedVisualTheme, parseDelimitedText, SAMPLE_DATASET_ID, saveVisualThemePreference } from './store.js'
import { Studio } from './studio.js'
import { formatDatasetSummary, formatPivotSummary } from './summary.js'
import { getAnonymousId } from './telemetry.js'
import { formatTerminalChart } from './terminal-chart.js'
import { hasFeature } from './tiers.js'
import { runTuiCommand } from './tui.js'

function openInBrowser(url: string) {
  const cmd = process.platform === 'darwin'
    ? 'open'
    : process.platform === 'win32'
      ? 'cmd'
      : 'xdg-open'
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url]
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true })
    // A missing opener (no xdg-open, say) arrives as an event, and unhandled it would end the process.
    child.on('error', () => {})
    child.unref()
  }
  catch {
    // Non-fatal if browser cannot be opened automatically
  }
}

/**
 * Default port `0` asks the OS for a fresh ephemeral localhost port per MCP process so concurrent
 * chats and terminals never collide or bleed across sessions. Users can still pin a port via
 * `--port=<n>` or `TINYPIVOT_PORT`, and a single process reuses its own `lastPort` on restart.
 */
const DEFAULT_STUDIO_PORT = 0
/** How long to wait for an open Studio tab from THIS process to reconnect before opening a new one. */
const STUDIO_RECONNECT_MS = 2500

function normalizeJsonRow(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    return { value: input ?? null }
  return input as Record<string, unknown>
}

function parsePipedStdinData(rawText: string): { rows: Record<string, unknown>[], format: 'json' | 'jsonl' | 'tsv' | 'csv' } {
  const cleaned = rawText.charCodeAt(0) === 0xFEFF ? rawText.slice(1) : rawText
  const trimmed = cleaned.trim()
  if (!trimmed)
    return { rows: [], format: 'csv' }

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed)
      if (Array.isArray(parsed)) {
        return { rows: parsed.map(normalizeJsonRow), format: 'json' }
      }
      if (parsed && typeof parsed === 'object') {
        const firstArray = Object.values(parsed as Record<string, unknown>).find(v => Array.isArray(v)) as unknown[] | undefined
        if (firstArray)
          return { rows: firstArray.map(normalizeJsonRow), format: 'json' }
        return { rows: [normalizeJsonRow(parsed)], format: 'json' }
      }
    }
    catch {
      // Fall through to try JSONL / NDJSON
    }

    const lines = trimmed.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    if (lines.length > 0) {
      try {
        const jsonlRows = lines.map(line => normalizeJsonRow(JSON.parse(line)))
        return { rows: jsonlRows, format: 'jsonl' }
      }
      catch {
        // Not valid JSONL — fall through to delimited parser
      }
    }
  }

  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? ''
  const tabCount = (firstLine.match(/\t/g) ?? []).length
  const commaCount = (firstLine.match(/,/g) ?? []).length
  if (tabCount > 0 && tabCount >= commaCount) {
    return { rows: parseDelimitedText(cleaned, '\t'), format: 'tsv' }
  }
  return { rows: parseDelimitedText(cleaned, ','), format: 'csv' }
}

function looksLikeMcpJsonRpc(chunkText: string): boolean {
  const trimmed = chunkText.trimStart()
  if (trimmed.startsWith('Content-Length:'))
    return true
  return trimmed.startsWith('{') && /"jsonrpc"\s*:\s*"2\.0"/.test(trimmed)
}

interface StdinProbeResult {
  mode: 'mcp' | 'pipe' | 'empty'
  buffered: Buffer
  ended: boolean
}

function probeNonTtyStdin(): Promise<StdinProbeResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    let settled = false

    const finish = (mode: StdinProbeResult['mode'], ended: boolean) => {
      if (settled)
        return
      settled = true
      process.stdin.off('data', onData)
      process.stdin.off('end', onEnd)
      process.stdin.off('error', onError)
      process.stdin.pause()
      resolve({ mode, buffered: Buffer.concat(chunks), ended })
    }

    const onData = (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      chunks.push(buf)
      totalBytes += buf.length
      const preview = Buffer.concat(chunks).toString('utf8')
      const trimmed = preview.trimStart()
      if (!trimmed)
        return
      if (looksLikeMcpJsonRpc(trimmed)) {
        finish('mcp', false)
        return
      }
      // Once we have a complete first line or >512 bytes without JSON-RPC markers, treat as piped data
      if (trimmed.includes('\n') || totalBytes >= 512 || (!trimmed.startsWith('{') && !trimmed.startsWith('C'))) {
        finish('pipe', false)
      }
    }

    const onEnd = () => {
      const combined = Buffer.concat(chunks)
      const text = combined.toString('utf8').trim()
      if (!text) {
        finish('empty', true)
        return
      }
      finish(looksLikeMcpJsonRpc(text) ? 'mcp' : 'pipe', true)
    }

    const onError = () => finish('empty', true)

    process.stdin.on('data', onData)
    process.stdin.on('end', onEnd)
    process.stdin.on('error', onError)
    process.stdin.resume()
  })
}

async function readRemainingStdin(initial: Buffer, alreadyEnded: boolean): Promise<string> {
  if (alreadyEnded)
    return initial.toString('utf8')
  const chunks: Buffer[] = initial.length > 0 ? [initial] : []
  return new Promise((resolve, reject) => {
    process.stdin.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
    })
    process.stdin.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    process.stdin.once('error', reject)
    process.stdin.resume()
  })
}

function swatchBlock(rgb: [number, number, number]): string {
  return `\x1B[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m██\x1B[0m`
}

function formatThemeRow(id: ChartThemePreset, active: ChartThemePreset, selected: boolean, useColor: boolean): string {
  const pal = TERMINAL_PALETTES[id]
  const pointer = selected ? '›' : ' '
  const dot = id === active ? '●' : ' '
  const swatches = useColor
    ? `${swatchBlock(pal.series[0])} ${swatchBlock(pal.series[1])} ${swatchBlock(pal.series[2])}`
    : '■■■'
  const idCol = id.padEnd(11)
  const labelCol = pal.label.padEnd(11)
  const suffix = id === active ? ' (active)' : ''
  const line = `  ${pointer} ${dot} ${swatches}  ${idCol} ${labelCol}${suffix}`
  return useColor && selected ? `\x1B[1m${line}\x1B[0m` : line
}

async function runInteractiveThemePicker(active: ChartThemePreset): Promise<ChartThemePreset | null> {
  const themes = CHART_THEME_IDS
  let cursor = Math.max(0, themes.indexOf(active))
  const useColor = Boolean(process.stdout.isTTY && !process.env.NO_COLOR)
  const totalLines = themes.length + 4
  let rendered = false

  const draw = () => {
    if (rendered) {
      process.stdout.write(`\x1B[${totalLines}A`)
    }
    rendered = true
    const out = [
      '\x1B[2K\x1B[1mTinyPivot MCP — Choose Visual Theme\x1B[0m  (↑/↓ move, Enter select, q cancel)',
      '\x1B[2K',
      ...themes.map((id, idx) => `\x1B[2K${formatThemeRow(id, active, idx === cursor, useColor)}`),
      '\x1B[2K',
      `\x1B[2K  Saves to ${getPreferencesPath()} (applies across all MCP sessions, Studio & TUI)`,
    ]
    process.stdout.write(`${out.join('\n')}\n`)
  }

  return new Promise((resolve) => {
    process.stdout.write('\x1B[?25l')
    draw()
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')

    const finish = (choice: ChartThemePreset | null) => {
      process.stdin.off('data', onKey)
      process.stdin.setRawMode(false)
      process.stdin.pause()
      process.stdout.write('\x1B[?25h')
      resolve(choice)
    }

    const onKey = (key: string) => {
      if (key === 'q' || key === '\u0003' || key === '\x1B') {
        finish(null)
        return
      }
      if (key === '\r' || key === '\n') {
        finish(themes[cursor])
        return
      }
      if (key === '\x1B[A' || key === 'k') {
        cursor = (cursor - 1 + themes.length) % themes.length
        draw()
      }
      else if (key === '\x1B[B' || key === 'j') {
        cursor = (cursor + 1) % themes.length
        draw()
      }
    }

    process.stdin.on('data', onKey)
  })
}

async function runThemeCommand(args: string[]): Promise<number> {
  const validSet = new Set<string>(CHART_THEME_IDS)
  const jsonMode = args.includes('--json')
  const requested = args.find(arg => arg !== '--json')?.trim().toLowerCase()
  const envTheme = process.env.TINYPIVOT_THEME?.trim().toLowerCase()
  const envOverride = envTheme && validSet.has(envTheme) ? envTheme as ChartThemePreset : null
  const active: ChartThemePreset = envOverride ?? (loadSavedVisualTheme() ?? 'code')
  const useColor = Boolean(process.stdout.isTTY && !process.env.NO_COLOR)
  const preferencesPath = getPreferencesPath()

  if (!jsonMode && !requested && process.stdin.isTTY && process.stdout.isTTY) {
    console.log('')
    const picked = await runInteractiveThemePicker(active)
    console.log('')
    if (!picked) {
      console.log('Theme unchanged.')
      return 0
    }
    saveVisualThemePreference(picked)
    console.log(`✓ Default TinyPivot theme set to "${picked}" (${TERMINAL_PALETTES[picked].label})`)
    if (process.env.TINYPIVOT_THEME) {
      console.log(`  Note: TINYPIVOT_THEME=${process.env.TINYPIVOT_THEME} in your shell/harness env overrides preferences.json.`)
    }
    return 0
  }

  if (!requested || requested === '-h' || requested === '--help' || requested === 'list') {
    if (jsonMode) {
      console.log(JSON.stringify({
        ok: true,
        active,
        envOverride,
        preferencesPath,
        themes: CHART_THEME_IDS.map(id => ({
          id,
          label: TERMINAL_PALETTES[id].label,
          active: id === active,
        })),
      }, null, 2))
      return 0
    }
    console.log('\nTinyPivot MCP — Visual Themes\n')
    for (const id of CHART_THEME_IDS) {
      console.log(formatThemeRow(id, active, false, useColor))
    }
    console.log(`\nPreferences file: ${preferencesPath}`)
    if (process.env.TINYPIVOT_THEME) {
      console.log(`Note: TINYPIVOT_THEME=${process.env.TINYPIVOT_THEME} is set in env and overrides preferences.json.`)
    }
    console.log('\nUsage: npx @smallwebco/tinypivot-mcp theme [theme-id] [--json]\n')
    return 0
  }

  if (!validSet.has(requested)) {
    const error = `Unknown theme "${requested}".`
    if (jsonMode) {
      console.log(JSON.stringify({
        ok: false,
        error,
        hint: `Choose one of: ${CHART_THEME_IDS.join(', ')}.`,
        availableThemes: CHART_THEME_IDS,
      }, null, 2))
    }
    else {
      console.error(`${error} Available themes: ${CHART_THEME_IDS.join(', ')}`)
    }
    return 1
  }

  const chosen = requested as ChartThemePreset
  saveVisualThemePreference(chosen)
  if (jsonMode) {
    console.log(JSON.stringify({
      ok: true,
      theme: chosen,
      label: TERMINAL_PALETTES[chosen].label,
      preferencesPath,
      envOverride,
    }, null, 2))
    return 0
  }
  console.log(`✓ Default TinyPivot theme set to "${chosen}" (${TERMINAL_PALETTES[chosen].label}) — saved to ${preferencesPath}`)
  console.log('  Applies immediately on next TinyPivot MCP turn, Studio load, or TUI launch.')
  return 0
}

async function runStudioCommand(args: string[]): Promise<number> {
  const jsonMode = args.includes('--json')
  const listMode = args.includes('--list') || args.includes('-l') || args[0] === 'list'
  const noOpen = args.includes('--no-open')
  const pinIdx = args.indexOf('--pin')
  const unpinIdx = args.indexOf('--unpin')
  const portArg = args.find(a => a.startsWith('--port='))
  const port = portArg ? (Number(portArg.slice('--port='.length)) || 0) : 0
  const history = new HistoryStore()

  if (args.includes('-h') || args.includes('--help')) {
    console.log(`
TinyPivot Studio — Reopen & Manage Saved Sessions (Isolated)

Usage:
  tinypivot-mcp studio [--list] [--json]        List saved sessions on disk
  tinypivot-mcp studio [sessionId]              Reopen a saved session (or newest) in your browser
  tinypivot-mcp studio --pin <sessionId>        Pin a session so it is never pruned after 30 days
  tinypivot-mcp studio --unpin <sessionId>      Unpin a session

Options:
  --port=<n>    Listen on a specific localhost port
  --no-open     Print URL without launching the browser
  --json        Machine-readable JSON output for --list / --pin / --unpin
`.trim())
    return 0
  }

  if (pinIdx >= 0 || unpinIdx >= 0) {
    const pinning = pinIdx >= 0
    const targetId = args[(pinning ? pinIdx : unpinIdx) + 1]?.trim()
    if (!targetId) {
      console.error(`Usage: tinypivot-mcp studio ${pinning ? '--pin' : '--unpin'} <sessionId>`)
      return 1
    }
    const ok = history.setSessionPinned(targetId, pinning)
    if (jsonMode)
      console.log(JSON.stringify({ ok, sessionId: targetId, pinned: pinning }, null, 2))
    else
      console.log(ok ? `${pinning ? '★ Pinned' : 'Unpinned'} session ${targetId}` : `Invalid session id "${targetId}"`)
    return ok ? 0 : 1
  }

  const sessions = history.listSessions(50)
  if (listMode) {
    if (jsonMode) {
      console.log(JSON.stringify({ ok: true, dir: history.dir, sessions }, null, 2))
      return 0
    }
    console.log(formatSessionList(sessions))
    return 0
  }

  const positional = args.find(a => !a.startsWith('-'))
  const targetId = positional ?? sessions[0]?.id
  if (!targetId || !history.hasSession(targetId)) {
    const msg = positional
      ? `Saved session "${positional}" was not found.`
      : 'No saved Studio sessions found yet. Start an analysis with your AI agent first.'
    if (jsonMode)
      console.log(JSON.stringify({ ok: false, error: msg, sessions }, null, 2))
    else
      console.error(msg)
    return 1
  }

  const rawLicenseKey = resolveLicenseKey()
  const licenseKey = isMcpLicenseKey(rawLicenseKey) ? rawLicenseKey : undefined
  const rawDemoToken = process.env.TINYPIVOT_DEMO_TOKEN
  const demoToken = isValidDemoToken(rawDemoToken) ? rawDemoToken : undefined
  const isPro = Boolean(licenseKey || demoToken)
  const store = new DatasetStore({
    maxRowsPerDataset: hasFeature(isPro, 'unlimited_rows') ? Number.POSITIVE_INFINITY : FREE_TIER_ROW_LIMIT,
  })
  const studio = new Studio(store, { history, sessionId: targetId })
  if (hasFeature(isPro, 'direct_warehouses')) {
    for (const wh of autoDetectWarehouses()) {
      studio.registerRerun(wh.toolName, async sql => (await wh.query(sql)).rows, { label: wh.label, dialect: wh.id })
    }
    studio.setWarehouseConnectHandler(async ({ warehouse }) => {
      const requested = warehouse?.trim().toLowerCase()
      const found = autoDetectWarehouses(process.env, { silent: true })
        .filter(wh => !requested || wh.id === requested)
      for (const wh of found)
        studio.registerRerun(wh.toolName, async sql => (await wh.query(sql)).rows, { label: wh.label, dialect: wh.id })
      const connected = found.map(wh => ({ id: wh.id, label: wh.label, source: 'auto-detected' }))
      return {
        connected,
        message: connected.length > 0
          ? `Connected live: ${connected.map(c => c.label).join(', ')}.`
          : `No local configuration found for ${requested ?? 'any supported warehouse'}.`,
      }
    })
  }
  const hydratedCount = await studio.hydrateFromHistory()

  const handle = await startCompanionServer({
    store,
    studio,
    standalone: true,
    loadHtml: () => loadAppHtml(),
    licenseKey,
    demoToken,
    port,
    idleStopMs: 0,
    inactivityStopMs: 0,
  })

  console.error(`[tinypivot-mcp] Reopened isolated session ${targetId} (${hydratedCount} table${hydratedCount === 1 ? '' : 's'} hydrated)`)
  console.log(handle.link)
  if (!noOpen)
    openInBrowser(handle.link)

  await new Promise<void>((resolve) => {
    const stop = () => {
      void handle.close().finally(resolve)
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
  return 0
}

function runGainCommand(args: string[]): number {
  const jsonMode = args.includes('--json')
  if (args.includes('-h') || args.includes('--help')) {
    console.log(`
TinyPivot Gain — Counted Local Savings & Trust-Layer Summary

Usage:
  tinypivot-mcp gain [--days=<n>] [--json]

Options:
  --days=<n>    Only include pulls and sessions from the last N days
  --json        Machine-readable JSON output
`.trim())
    return 0
  }
  const daysArg = args.find(a => a.startsWith('--days='))
  const days = daysArg ? Number(daysArg.slice('--days='.length)) : undefined
  const report = computeGainReport({ days })
  if (jsonMode)
    console.log(JSON.stringify({ ok: true, ...report }, null, 2))
  else
    console.log(formatGainReport(report))
  return 0
}

interface PreviewOptions {
  /** The file to chart. Left out, the built-in sample is shown. */
  filePath?: string
  /** Falls back to the license in the environment. */
  licenseKey?: string
  theme?: ChartThemePreset
  port?: number
  open?: boolean
}

/** Charts one dataset in the terminal and serves it in the Studio, with no agent involved, until Ctrl+C. */
async function servePreview(options: PreviewOptions): Promise<void> {
  const rawLicenseKey = options.licenseKey ?? resolveLicenseKey()
  const licenseKey = isMcpLicenseKey(rawLicenseKey) ? rawLicenseKey : undefined
  const rawDemoToken = process.env.TINYPIVOT_DEMO_TOKEN
  const demoToken = isValidDemoToken(rawDemoToken) ? rawDemoToken : undefined
  const isPro = Boolean(licenseKey || demoToken)
  const store = new DatasetStore({
    maxRowsPerDataset: hasFeature(isPro, 'unlimited_rows') ? Number.POSITIVE_INFINITY : FREE_TIER_ROW_LIMIT,
  })
  if (options.theme && (isPro || options.theme === 'code'))
    store.setVisualTheme(options.theme)

  const studio = new Studio(store)
  const dataset = options.filePath ? await store.loadFromFile(options.filePath) : store.get(SAMPLE_DATASET_ID)
  if (dataset && dataset.rows.length === 0)
    throw new Error('the file has no rows.')
  if (dataset) {
    studio.recordDatasetStep(dataset, options.filePath
      ? loadedFileStep(options.filePath, dataset)
      : {
          actor: 'agent',
          tool: 'open_tinypivot',
          why: 'Preview built-in 2026 SaaS revenue sample dataset in TinyPivot Studio',
          sql: 'SELECT quarter, region, category, product, channel, rep, units, revenue, profit, margin_pct\nFROM sample_sales',
        })
  }

  const handle = await startCompanionServer({
    store,
    studio,
    standalone: true,
    loadHtml: () => loadAppHtml(),
    licenseKey,
    demoToken,
    port: options.port ?? 0,
    idleStopMs: 0,
    inactivityStopMs: 0,
  })

  if (dataset) {
    const useTtyColor = Boolean(process.stdout.isTTY && !process.env.NO_COLOR)
    const card = formatTerminalChart(dataset, dataset.chartConfig, {
      showBranding: !isPro,
      companionUrl: handle.link,
      colorTheme: useTtyColor ? store.getVisualTheme() : undefined,
      raw: useTtyColor,
    })
    if (card)
      console.log(card)
  }
  console.error(`[tinypivot-mcp] Live ${options.filePath ? '' : 'demo '}Studio ready at ${handle.link} (press Ctrl+C to stop)`)
  console.log(handle.link)
  if (options.open !== false)
    openInBrowser(handle.link)

  await new Promise<void>((resolve) => {
    const stop = () => {
      void handle.close().finally(resolve)
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}

/** The Studio step for a file someone opened from the command line, so its chart arrives with a question and a source. */
function loadedFileStep(filePath: string, dataset: { name: string, chartConfig?: { options?: { title?: string } } }) {
  return {
    actor: 'user' as const,
    tool: 'load_file',
    why: dataset.chartConfig?.options?.title ?? dataset.name,
    file: path.resolve(filePath),
  }
}

function browserOpenSuppressed(): boolean {
  return process.env.TINYPIVOT_OPEN_STUDIO === '0' || process.env.TINYPIVOT_NO_OPEN === '1'
}

async function runDemoCommand(args: string[]): Promise<number> {
  if (args.includes('-h') || args.includes('--help')) {
    console.log(`
TinyPivot Demo — Instant Browser Studio & Terminal Chart Preview

Usage:
  tinypivot-mcp demo [--port=<n>] [--theme=<id>] [--no-open]

Options:
  --port=<n>      Listen on a specific localhost port
  --theme=<id>    Visual theme (${CHART_THEME_IDS.join(', ')})
  --no-open       Print the live Studio URL without opening a browser tab
`.trim())
    return 0
  }

  const noOpen = args.includes('--no-open') || browserOpenSuppressed()
  const portArg = args.find(a => a.startsWith('--port='))
  const port = portArg ? (Number(portArg.slice('--port='.length)) || 0) : 0
  const themeArg = args.find(a => a.startsWith('--theme='))?.slice('--theme='.length).trim().toLowerCase()
  const validThemeSet = new Set<string>(CHART_THEME_IDS)
  if (themeArg && !validThemeSet.has(themeArg)) {
    console.error(`Unknown theme "${themeArg}". Available themes: ${CHART_THEME_IDS.join(', ')}`)
    return 1
  }

  await servePreview({ theme: themeArg as ChartThemePreset | undefined, port, open: !noOpen })
  return 0
}

function printRootHelp(): void {
  console.log(`
TinyPivot MCP — Data Analysis Studio & Terminal Charts for AI Agents

Commands:
  tinypivot-mcp init [options]       Configure Claude Code, Claude Desktop, pi, Cursor, OpenCode, Codex & Antigravity
  tinypivot-mcp demo [options]       Launch an instant live Studio + terminal chart preview on sample SaaS data
  tinypivot-mcp gain [--days=N]      Show counted tokens saved, rows analyzed, and data traps caught from local history
  tinypivot-mcp studio [id|--list]   Reopen, list, or pin saved Studio sessions in full isolation
  tinypivot-mcp theme [id] [--json]  Interactive arrow-key theme picker (or set/list themes directly)
  tinypivot-mcp tui                  Attach a live truecolor split-pane TUI (Ghostty/tmux)
  <cmd> | tinypivot-mcp [options]    Pipe CSV/TSV/JSON/JSONL directly from psql, duckdb, bq, etc.

Options:
  --json                             Print machine-readable JSON to stdout (init, theme, or piped stdin)
  --theme=<id>                       Visual theme (${CHART_THEME_IDS.join(', ')})
  --pivot                            Also print a framed sparkline pivot table on stdin pipe
  --open                             Open TinyPivot Studio in your browser now
  --no-open                          Keep Studio server available without auto-opening a browser tab (env: TINYPIVOT_OPEN_STUDIO=0)
  --no-studio                        Disable the localhost Studio server completely — zero ports, zero popups (env: TINYPIVOT_NO_STUDIO=1)
  --port=<n>                         Serve the Studio on a fixed localhost port (default: ephemeral per session)
  --name=<title>                     Dataset title for piped stdin / loaded files
`.trim())
}

/** TINYPIVOT_STUDIO_IDLE_MINUTES: how long the Studio stays up with no tab open (0 keeps it up). */
function studioIdleStopMs(): number {
  const raw = process.env.TINYPIVOT_STUDIO_IDLE_MINUTES?.trim()
  const minutes = raw ? Number(raw) : Number.NaN
  return Number.isFinite(minutes) && minutes >= 0 ? minutes * 60_000 : STUDIO_IDLE_STOP_MS
}

/** TINYPIVOT_STUDIO_INACTIVITY_MINUTES: how long Studio stays up with zero activity even if a tab stays open (default 120; 0 disables). */
function studioInactivityStopMs(): number {
  const raw = process.env.TINYPIVOT_STUDIO_INACTIVITY_MINUTES?.trim()
  const minutes = raw ? Number(raw) : Number.NaN
  return Number.isFinite(minutes) && minutes >= 0 ? minutes * 60_000 : STUDIO_INACTIVITY_STOP_MS
}

async function main() {
  const args = process.argv.slice(2)
  if (args[0] === '-h' || args[0] === '--help') {
    printRootHelp()
    return
  }
  if (args[0] === 'init') {
    const summary = await runInitCommand(args.slice(1), {
      chartFile: async (filePath, { licenseKey, theme }) => {
        console.log(`\nOnce your agent has restarted, ask it: "Chart ${filePath} with TinyPivot"\n`)
        await servePreview({ filePath, licenseKey, theme, open: !browserOpenSuppressed() })
      },
    })
    if (summary && summary.exitCode !== 0)
      process.exitCode = summary.exitCode
    return
  }
  if (args[0] === 'demo') {
    const exitCode = await runDemoCommand(args.slice(1))
    if (exitCode !== 0)
      process.exitCode = exitCode
    return
  }
  if (args[0] === 'gain' || args[0] === 'stats') {
    const exitCode = runGainCommand(args.slice(1))
    if (exitCode !== 0)
      process.exitCode = exitCode
    return
  }
  if (args[0] === 'tui' || args[0] === 'attach') {
    await runTuiCommand(args.slice(1))
    return
  }
  if (args[0] === 'studio' || args[0] === 'sessions') {
    const exitCode = await runStudioCommand(args.slice(1))
    if (exitCode !== 0)
      process.exitCode = exitCode
    return
  }
  if (args[0] === 'deactivate') {
    const jsonMode = args.includes('--json')
    const licenseArg = args.find(a => a.startsWith('--license='))?.slice('--license='.length).trim()
    const key = licenseArg || resolveLicenseKey()
    const result = await deactivateMachineLicense(key)
    if (jsonMode) {
      console.log(JSON.stringify(result, null, 2))
    }
    else if (result.ok) {
      const seatInfo = result.seats ? ` (${result.activeSeats ?? 0} of ${result.seats} seats active)` : ''
      console.log(`✓ Deactivated TinyPivot Pro on this machine${seatInfo}. You can now activate it on another machine.`)
    }
    else {
      console.error(result.message || 'Could not deactivate this machine.')
    }
    if (!result.ok)
      process.exitCode = 1
    return
  }
  if (args[0] === 'theme' || args[0] === 'themes') {
    const exitCode = await runThemeCommand(args.slice(1))
    if (exitCode !== 0)
      process.exitCode = exitCode
    return
  }

  const rawLicenseKey = resolveLicenseKey()
  let licenseKey = isMcpLicenseKey(rawLicenseKey) ? rawLicenseKey : undefined
  if (licenseKey) {
    const activation = await ensureMachineActivated(licenseKey)
    if (!activation.ok && activation.blocked) {
      console.error(`[tinypivot-mcp] ${activation.message || 'Machine seat limit reached — running on Free tier.'}`)
      licenseKey = undefined
    }
  }
  const rawDemoToken = process.env.TINYPIVOT_DEMO_TOKEN
  const demoToken = isValidDemoToken(rawDemoToken) ? rawDemoToken : undefined
  const isPro = Boolean(licenseKey || demoToken)
  const store = new DatasetStore({
    maxRowsPerDataset: hasFeature(isPro, 'unlimited_rows') ? Number.POSITIVE_INFINITY : FREE_TIER_ROW_LIMIT,
  })

  let appHtmlPath: string | undefined
  let explicitPort = Boolean(process.env.TINYPIVOT_PORT)
  let port = process.env.TINYPIVOT_PORT ? (Number(process.env.TINYPIVOT_PORT) || 0) : DEFAULT_STUDIO_PORT
  let disableCompanion = process.env.TINYPIVOT_NO_COMPANION === '1' || process.env.TINYPIVOT_NO_STUDIO === '1'
  let suppressBrowserOpen = process.env.TINYPIVOT_OPEN_STUDIO === '0' || process.env.TINYPIVOT_NO_OPEN === '1'
  let autoOpen = false
  let forceStdinPipe = false
  let showPivotOutput = false
  let jsonOutput = false
  let datasetName: string | undefined
  const filesToLoad: string[] = []
  const validThemeSet = new Set<string>(CHART_THEME_IDS)

  for (const arg of args) {
    if (arg.startsWith('--app-html=')) {
      appHtmlPath = arg.slice('--app-html='.length)
    }
    else if (arg.startsWith('--port=')) {
      port = Number(arg.slice('--port='.length)) || 0
      explicitPort = true
    }
    else if (arg.startsWith('--theme=')) {
      const requestedTheme = arg.slice('--theme='.length).trim().toLowerCase()
      if (!validThemeSet.has(requestedTheme)) {
        console.error(`Unknown theme "${requestedTheme}". Available themes: ${CHART_THEME_IDS.join(', ')}`)
        process.exit(1)
      }
      if (isPro || requestedTheme === 'code') {
        store.setVisualTheme(requestedTheme)
      }
    }
    else if (arg.startsWith('--name=')) {
      datasetName = arg.slice('--name='.length).trim() || undefined
    }
    else if (arg === '--no-companion' || arg === '--no-studio') {
      disableCompanion = true
    }
    else if (arg === '--no-open') {
      suppressBrowserOpen = true
    }
    else if (arg === '--open') {
      autoOpen = true
    }
    else if (arg === '--stdin' || arg === '-') {
      forceStdinPipe = true
    }
    else if (arg === '--pivot') {
      showPivotOutput = true
    }
    else if (arg === '--json') {
      jsonOutput = true
    }
    else if (!arg.startsWith('--')) {
      filesToLoad.push(arg)
    }
  }

  // Lazy / idempotent Companion server manager so we never bind unused ports
  let companion: CompanionServerHandle | undefined
  let companionPromise: Promise<CompanionServerHandle | undefined> | null = null

  const studio = new Studio(store)
  /** Once the user has stopped the Studio (or closed its tabs), later restarts do not open a tab. */
  let studioWasStopped = false
  /** The port this process's Studio last had. */
  let lastPort: number | undefined
  const startCompanion = (onPort: number) => startCompanionServer({
    store,
    studio,
    loadHtml: () => loadAppHtml(appHtmlPath),
    licenseKey,
    demoToken,
    port: onPort,
    idleStopMs: studioIdleStopMs(),
    inactivityStopMs: studioInactivityStopMs(),
    onStopped: (reason) => {
      const detail = reason === 'idle'
        ? 'no tab open'
        : reason === 'inactive'
          ? 'inactive — session saved'
          : 'Stop pressed'
      console.error(`[tinypivot-mcp] TinyPivot Studio stopped (${detail}); the next TinyPivot call starts it again.`)
      companion = undefined
      companionPromise = null
      if (reason === 'inactive') {
        const hasLoadedData = store.listMetadata().some(d => d.id !== 'sample_sales')
        if (studio.stepCount() > 0 || hasLoadedData)
          studio.rotateSession()
      }
      else {
        studioWasStopped = true
      }
    },
  })

  /** Opens the Studio unless a tab from an earlier session reconnects first. */
  const openStudioIfNoTab = (handle: CompanionServerHandle) => {
    setTimeout(() => {
      if (handle.clientCount() === 0)
        openInBrowser(handle.link)
    }, STUDIO_RECONNECT_MS).unref()
  }

  const ensureCompanionStarted = (openStudio = autoOpen): Promise<CompanionServerHandle | undefined> => {
    if (disableCompanion)
      return Promise.resolve(undefined)
    if (companion) {
      companion.touchActivity()
      return Promise.resolve(companion)
    }
    if (companionPromise)
      return companionPromise
    // A restart of THIS process asks for its own previous port so its open tab keeps working.
    // A brand-new process with ephemeral port 0 gets its own isolated port immediately.
    const reusingSamePort = lastPort !== undefined || (explicitPort && port > 0)
    const wanted = lastPort ?? port
    companionPromise = startCompanion(wanted)
      .catch((err) => {
        // Another session (or anything else) holds the port: a Studio elsewhere beats none.
        console.error(`[tinypivot-mcp] Port ${wanted} is taken (${err instanceof Error ? err.message : err}); using a free port for the Studio.`)
        return startCompanion(0)
      })
      .then((handle) => {
        companion = handle
        lastPort = handle.port
        console.error(`[tinypivot-mcp] TinyPivot Studio ready at ${handle.link}`)
        if (studioWasStopped)
          return handle
        if (autoOpen)
          openInBrowser(handle.link)
        else if (openStudio)
          reusingSamePort ? openStudioIfNoTab(handle) : openInBrowser(handle.link)
        return handle
      })
      .catch((err) => {
        console.error('[tinypivot-mcp] Studio disabled (could not bind localhost):', err instanceof Error ? err.message : err)
        return undefined
      })
    return companionPromise
  }

  let shuttingDown = false
  const cleanup = () => {
    if (shuttingDown)
      return
    shuttingDown = true
    void (companion?.close() ?? Promise.resolve()).finally(() => process.exit(0))
  }
  process.on('SIGINT', cleanup)
  process.on('SIGTERM', cleanup)

  // Detect piped CSV/TSV/JSON/JSONL on stdin without breaking MCP JSON-RPC stdio hosts
  let probe: StdinProbeResult | null = null
  if (forceStdinPipe) {
    const raw = await readRemainingStdin(Buffer.alloc(0), false)
    probe = { mode: raw.trim() ? 'pipe' : 'empty', buffered: Buffer.from(raw, 'utf8'), ended: true }
  }
  else if (!process.stdin.isTTY && filesToLoad.length === 0) {
    probe = await probeNonTtyStdin()
  }

  if (probe?.mode === 'pipe') {
    const rawText = await readRemainingStdin(probe.buffered, probe.ended)
    const { rows, format } = parsePipedStdinData(rawText)
    if (rows.length === 0) {
      if (jsonOutput) {
        console.log(JSON.stringify({
          ok: false,
          error: 'No tabular rows detected on stdin.',
          hint: 'Pipe CSV, TSV, JSON array, or JSONL data with at least one row.',
        }, null, 2))
      }
      else {
        console.error('[tinypivot-mcp] No tabular rows detected on stdin. Pipe CSV, TSV, JSON array, or JSONL data with at least one row.')
      }
      process.exit(1)
    }

    const ds = store.register({
      name: datasetName || `stdin (${format.toUpperCase()})`,
      source: `stdin:${format}`,
      ingestionMode: 'direct',
      rows,
    })

    const truncSuffix = ds.truncatedForFreeTier
      ? ` (truncated from ${ds.sourceTotalRows.toLocaleString()} — Free tier limit: ${FREE_TIER_ROW_LIMIT.toLocaleString()} rows)`
      : ''
    console.error(`[tinypivot-mcp] Loaded ${ds.name} (${ds.rows.length.toLocaleString()} rows)${truncSuffix}`)

    const useTtyColor = Boolean(!jsonOutput && process.stdout.isTTY && !process.env.NO_COLOR)
    let liveCompanionUrl: string | undefined
    if ((autoOpen || explicitPort) && !disableCompanion) {
      const handle = await ensureCompanionStarted()
      liveCompanionUrl = handle?.link
    }

    const fmtOpts = {
      showBranding: !isPro,
      companionUrl: liveCompanionUrl,
      colorTheme: useTtyColor ? store.getVisualTheme() : undefined,
      raw: useTtyColor,
    }
    const chartCard = formatTerminalChart(ds, ds.chartConfig, fmtOpts)
    const pivotConfig = showPivotOutput && ds.pivotConfig?.valueFields?.length
      ? {
          rowFields: ds.pivotConfig.rowFields ?? [],
          columnFields: ds.pivotConfig.columnFields ?? [],
          valueFields: ds.pivotConfig.valueFields,
          showRowTotals: ds.pivotConfig.showRowTotals ?? true,
          showColumnTotals: ds.pivotConfig.showColumnTotals ?? true,
        }
      : null
    const pivotCard = pivotConfig
      ? formatPivotSummary(ds, pivotConfig, liveCompanionUrl, fmtOpts)
      : null

    if (jsonOutput) {
      console.log(JSON.stringify({
        ok: true,
        tier: isPro ? 'pro' : 'free',
        dataset: {
          id: ds.id,
          name: ds.name,
          source: ds.source,
          format,
          rowCount: ds.rows.length,
          sourceTotalRows: ds.sourceTotalRows,
          truncatedForFreeTier: ds.truncatedForFreeTier,
          columns: ds.columns,
        },
        chart: {
          config: ds.chartConfig ?? null,
          card: chartCard || null,
        },
        pivot: pivotConfig ? { config: pivotConfig, card: pivotCard } : null,
        studioUrl: liveCompanionUrl ?? null,
      }, null, 2))
    }
    else {
      if (chartCard) {
        console.log(chartCard)
      }
      else {
        console.log(formatDatasetSummary(ds, liveCompanionUrl, fmtOpts))
      }

      if (pivotCard) {
        console.log(`\n${pivotCard}`)
      }
    }

    if (liveCompanionUrl) {
      console.error(`[tinypivot-mcp] Serving live Studio at ${liveCompanionUrl} (press Ctrl+C to stop)`)
      await new Promise<void>(() => {})
    }
    return
  }

  if (probe?.mode === 'empty') {
    if (jsonOutput) {
      console.log(JSON.stringify({
        ok: false,
        error: 'Empty stdin.',
        hint: 'Pipe CSV, TSV, JSON array, or JSONL data, or pass a subcommand such as init or theme.',
      }, null, 2))
      process.exit(1)
    }
    return
  }

  for (const filePath of filesToLoad) {
    try {
      const ds = await store.loadFromFile(filePath, datasetName)
      if (process.stdin.isTTY && process.stdout.isTTY && ds.rows.length > 0)
        studio.recordDatasetStep(ds, loadedFileStep(filePath, ds))
      const truncSuffix = ds.truncatedForFreeTier
        ? ` (truncated from ${ds.sourceTotalRows.toLocaleString()} — Free tier limit: ${FREE_TIER_ROW_LIMIT.toLocaleString()} rows)`
        : ''
      console.error(`[tinypivot-mcp] Loaded ${ds.name} (${ds.rows.length} rows)${truncSuffix}`)
    }
    catch (err) {
      console.error(`[tinypivot-mcp] Warning: failed to load "${filePath}":`, err instanceof Error ? err.message : err)
    }
  }

  // Start Companion eagerly only when user explicitly asks (--open, --port=, or CLI files passed).
  // Otherwise bind lazily on-demand only when a data tool runs in a terminal-only MCP host.
  const eagerCompanion = autoOpen || explicitPort || filesToLoad.length > 0
  if (eagerCompanion && !disableCompanion) {
    await ensureCompanionStarted()
  }

  // If a human runs `tinypivot-mcp --open` (or passes local files) in an interactive TTY, print the chart
  // card and keep the browser Studio up cleanly rather than hanging silently on MCP JSON-RPC stdin.
  if (process.stdin.isTTY && process.stdout.isTTY && (autoOpen || filesToLoad.length > 0) && !disableCompanion) {
    const activeDs = store.get(store.getActiveId() ?? SAMPLE_DATASET_ID)
    if (activeDs) {
      const card = formatTerminalChart(activeDs, activeDs.chartConfig, {
        showBranding: !isPro,
        companionUrl: companion?.link,
        colorTheme: !process.env.NO_COLOR ? store.getVisualTheme() : undefined,
        raw: !process.env.NO_COLOR,
      })
      if (card)
        console.log(card)
    }
    if (companion?.link)
      console.error(`[tinypivot-mcp] Serving live Studio at ${companion.link} (press Ctrl+C to stop)`)
    await new Promise<void>(() => {})
    return
  }

  void refreshLicense(rawLicenseKey, { anonId: getAnonymousId() }).then(notices => notices.forEach(n => console.error(n)))

  const { server } = createTinyPivotMcpServer({
    store,
    studio,
    appHtmlPath,
    licenseKey,
    demoToken,
    companionUrl: companion?.link,
    ensureCompanion: disableCompanion
      ? undefined
      // A terminal agent's first data step opens the Studio, unless TINYPIVOT_OPEN_STUDIO=0 / TINYPIVOT_NO_OPEN=1 / TINYPIVOT_NO_STUDIO=1.
      : async ({ open = true } = {}) => (await ensureCompanionStarted(open && !suppressBrowserOpen))?.link,
    onStateChanged: () => {
      companion?.touchActivity()
      companion?.broadcastUpdate()
    },
  })

  let transport: StdioServerTransport
  if (probe?.mode === 'mcp') {
    const passthrough = new PassThrough()
    if (probe.buffered.length > 0)
      passthrough.write(probe.buffered)
    if (probe.ended)
      passthrough.end()
    else
      process.stdin.pipe(passthrough)
    transport = new StdioServerTransport(passthrough, process.stdout)
  }
  else {
    transport = new StdioServerTransport()
  }

  transport.onclose = cleanup
  await server.connect(transport)
  console.error('[tinypivot-mcp] Ready on stdio (TinyPivot MCP App + Lazy Companion)')

  // Shut down Companion and exit cleanly whenever the MCP host drops stdio
  if (probe?.ended) {
    setTimeout(cleanup, 100)
  }
  else {
    process.stdin.once('end', cleanup)
    process.stdin.once('close', cleanup)
  }
}

main().catch((err) => {
  console.error('[tinypivot-mcp] Fatal startup error:', err)
  process.exit(1)
})
