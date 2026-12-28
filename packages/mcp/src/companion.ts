import type { ChartThemePreset } from '@smallwebco/tinypivot-core'
import type { AddressInfo } from 'node:net'
import type { RawAgentToolCall } from './agent-trace.js'
import type { NoteAttachment, StudioNote } from './studio-protocol.js'
import fsSync, { unwatchFile, watchFile } from 'node:fs'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { CHART_THEME_IDS } from '@smallwebco/tinypivot-core'
import { buildStandaloneHtmlReport } from './export-html.js'
import { normalizeEmailInput, subscribeForUpdates } from './init.js'
import { isMcpLicenseKey, isValidDemoToken } from './license.js'
import { INTERACTIVE_ROW_LIMIT } from './limits.js'
import { MODEL_CATALOG, tokensToUsd } from './pricing.js'
import { FREE_REPORT_LIMIT, ReportLimitError } from './reports.js'
import { DatasetStore, datasetView, FREE_TIER_ROW_LIMIT, getPreferencesPath, hasPromptedForUpdates, loadSavedStudioLayout, markUpdatesPrompted, saveStudioLayoutPreference } from './store.js'
import { STUDIO_HEADER } from './studio-protocol.js'
import { Studio } from './studio.js'
import { cardTitle, datasetCard } from './summary.js'
import { recordTelemetry } from './telemetry.js'
import { hasFeature } from './tiers.js'
import { getCompanionSessionFile, isProcessAlive } from './tui.js'

export interface CompanionServerHandle {
  /** The server's origin, for API calls. */
  url: string
  /** The address to give the user: this conversation's Studio, wherever its server is running. */
  link: string
  port: number
  broadcastUpdate: () => void
  /** Resets the inactivity auto-stop countdown on external MCP activity. */
  touchActivity: () => void
  /** Browser tabs connected to the live stream right now. */
  clientCount: () => number
  close: () => Promise<void>
}

export interface StartCompanionOptions {
  store: DatasetStore
  loadHtml: () => Promise<string>
  licenseKey?: string
  demoToken?: string
  port?: number
  /** Trace, notes and history shown in the Studio; without one the Studio routes answer 404. */
  studio?: Studio
  /** When true (e.g. `tinypivot-mcp studio <id>`), no live MCP agent is attached (`liveSessionId = null`). */
  standalone?: boolean
  /**
   * How long the server stays up after the last Studio tab closes. Only counts once a tab has
   * connected, so a Live link printed in a card keeps working until someone opens it. 0 keeps it up.
   */
  idleStopMs?: number
  /**
   * How long the server stays up with zero MCP tool calls or Studio UI activity, even while a
   * browser tab remains open (useful in long-lived IDE MCP hosts). 0 disables.
   */
  inactivityStopMs?: number
  /** Called once the server has closed itself: Stop pressed, all tabs closed, or prolonged inactivity. */
  onStopped?: (reason: 'stopped' | 'idle' | 'inactive') => void
  /** How often to look for a theme saved elsewhere (another Studio, pi, an agent), in ms. */
  themeWatchMs?: number
}

/** Where each running Studio records its address, by conversation, so links can find it. */
function studiosDir(): string {
  return path.join(path.dirname(getCompanionSessionFile()), 'studios')
}

/** Records this conversation's Studio address; returns the file to remove when it stops. */
function registerStudio(sessionId: string, url: string): string | undefined {
  const file = path.join(studiosDir(), `${sessionId}.json`)
  try {
    fsSync.mkdirSync(path.dirname(file), { recursive: true })
    fsSync.writeFileSync(file, `${JSON.stringify({ url, pid: process.pid })}\n`)
    return file
  }
  catch {
    return undefined
  }
}

/** The address of the running Studio for a conversation, or undefined when it has stopped. */
export async function liveStudioUrl(sessionId: string): Promise<string | undefined> {
  try {
    const entry = JSON.parse(await fs.readFile(path.join(studiosDir(), `${sessionId}.json`), 'utf8')) as { url?: string, pid?: number }
    return entry.url && typeof entry.pid === 'number' && isProcessAlive(entry.pid) ? entry.url : undefined
  }
  catch {
    return undefined
  }
}

const STOPPED_STUDIO_PAGE = `<!doctype html><meta charset="utf-8"><title>TinyPivot Studio stopped</title>
<body style="font:15px/1.55 system-ui,sans-serif;max-width:34rem;margin:20vh auto;padding:0 24px;color:#334155">
<h1 style="font-size:16px">This TinyPivot Studio has stopped</h1>
<p>The conversation this link belongs to is not running a Studio now. Ask your agent to open TinyPivot again; its reply has the new link.</p>`

/** The license key when it is a cryptographically valid MCP key (Pro or Team), otherwise null. */
function validMcpKey(licenseKey?: string): string | null {
  return isMcpLicenseKey(licenseKey) ? licenseKey! : null
}

/** Whether this Studio may use the Pro features, such as the extra themes. */
function isProCompanion(options: { licenseKey?: string, demoToken?: string }): boolean {
  return Boolean(validMcpKey(options.licenseKey) || isValidDemoToken(options.demoToken))
}

function escapeHtmlAttr(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/** The page with the saved theme (and Studio layout) in meta tags, so its first paint matches without flash. */
export function withThemeMeta(html: string, theme: ChartThemePreset, studioLayout?: Record<string, unknown>): string {
  const layoutTag = studioLayout
    ? `<meta name="tinypivot-layout" content="${escapeHtmlAttr(JSON.stringify(studioLayout))}">`
    : ''
  return html.replace('<head>', `<head><meta name="tinypivot-theme" content="${theme}">${layoutTag}`)
}

/** A theme saved by another Studio, pi or an agent shows up in open tabs within this long. */
const THEME_WATCH_MS = 1000

/** Long enough to reload the page or reopen a tab without losing the Studio. */
export const STUDIO_IDLE_STOP_MS = 2 * 60 * 1000

/** Generous inactivity window for long-lived IDE sessions (2 hours) even when a tab stays open. */
export const STUDIO_INACTIVITY_STOP_MS = 2 * 60 * 60 * 1000

/**
 * Only this machine, on this server's own address, may use the API. Checking Host stops DNS
 * rebinding. Writes from a browser must come from the Studio's own page (browsers always send
 * Origin on cross-site POSTs); writes from local tools without an Origin, such as the pi
 * extension, must carry the Studio header.
 */
export function isAllowedRequest(
  request: { method?: string, host?: string, origin?: string, studioHeader?: string },
  port: number,
): boolean {
  const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`]
  if (!request.host || !allowedHosts.includes(request.host))
    return false
  if (request.method === 'GET' || request.method === 'HEAD')
    return true
  if (request.origin)
    return allowedHosts.some(host => request.origin === `http://${host}`)
  return request.studioHeader === '1'
}

function parseAttachment(value: unknown): NoteAttachment | undefined {
  const { label, text } = (value ?? {}) as { label?: unknown, text?: unknown }
  return typeof label === 'string' && typeof text === 'string' && text.trim() ? { label, text } : undefined
}

/** Holds an SSE stream open as a live way to reach the agent until the extension disconnects. */
function openAgentStream(studio: Studio, agentName: string, req: http.IncomingMessage, res: http.ServerResponse): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' })
  res.write(': connected\n\n')
  const disconnect = studio.agent.connect({
    name: agentName,
    push: (note: StudioNote, text: string) => {
      if (res.writableEnded)
        return false
      res.write(`event: message\ndata: ${JSON.stringify({ id: note.id, text })}\n\n`)
      return true
    },
  })
  const keepAlive = setInterval(() => res.write(': ping\n\n'), 25_000)
  keepAlive.unref()
  req.on('close', () => {
    clearInterval(keepAlive)
    disconnect()
  })
}

/** The coloured card of the loaded dataset whose card carries `title`. */
function colouredCard(store: DatasetStore, title: string, companionUrl: string, isPro: boolean): string | null {
  if (!title)
    return null
  for (const meta of store.listMetadata()) {
    const dataset = store.get(meta.id)
    if (!dataset)
      continue
    const card = datasetCard(dataset, { colorTheme: store.getVisualTheme(), raw: true, companionUrl, showBranding: !isPro })
    if (card && cardTitle(card) === title)
      return card
  }
  return null
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const MAX_SQL_CHARS = 20_000
const MAX_NOTE_CHARS = 2_000
/** A dropped file: big enough for a typical export or screenshot, small enough to hold in memory. */
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024

const MAX_BODY_BYTES = 256 * 1024

/** The request body, or null when it is larger than `limit` bytes or the upload fails. */
/** The strings in a list the browser sent, or undefined when it sent none. */
function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : undefined
}

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > limit) {
        resolve(null)
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => resolve(null))
  })
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const body = await readBody(req, MAX_BODY_BYTES)
  try {
    const text = body?.toString('utf8').trim()
    return text ? JSON.parse(text) as Record<string, unknown> : {}
  }
  catch {
    return {}
  }
}

function buildFullCompanionPayload(
  store: DatasetStore,
  datasetId: string | undefined,
  opts: { licenseKey?: string, demoToken?: string },
) {
  const ds = store.get(datasetId)
  if (!ds)
    return null
  const session = store.getSessionSavings()
  const turnTokensSaved = ds.ingestionMode === 'direct'
    ? Math.max(0, ds.estimatedDatasetTokens - 150)
    : 0
  const isPro = isProCompanion(opts)
  return {
    datasetId: ds.id,
    name: ds.name,
    source: ds.source,
    totalRows: ds.rows.length,
    sourceTotalRows: ds.sourceTotalRows,
    truncatedForFreeTier: ds.truncatedForFreeTier,
    tier: isPro ? 'pro' : 'free',
    rows: ds.rows.slice(0, INTERACTIVE_ROW_LIMIT),
    hasMoreRows: false,
    columns: ds.columns,
    ...datasetView(ds),
    chartTheme: isPro ? store.getVisualTheme() : 'code',
    datasets: store.listMetadata(),
    licenseKey: validMcpKey(opts.licenseKey),
    demoToken: isValidDemoToken(opts.demoToken) ? opts.demoToken! : null,
    showUpdatesPrompt: !hasPromptedForUpdates(),
    modelCatalog: MODEL_CATALOG,
    tokenStats: {
      ingestionMode: ds.ingestionMode,
      rawBytes: ds.rawBytes,
      estimatedDatasetTokens: ds.estimatedDatasetTokens,
      summaryTokens: 150,
      turnTokensSaved,
      turnUsdSaved: tokensToUsd(turnTokensSaved, session.model.ratePerMillion),
      session,
    },
  }
}

/**
 * Localhost companion HTTP + SSE server so terminal-first harnesses
 * (Claude Code, OpenCode, pi, Rex, Ghostty, Codex CLI) get the exact same
 * live-updating interactive TinyPivot Studio in a browser tab alongside the terminal.
 */
export async function startCompanionServer(options: StartCompanionOptions): Promise<CompanionServerHandle> {
  const { studio } = options
  const primarySessionId = studio?.sessionId ?? 'default'
  const liveSessionId = studio && !options.standalone ? studio.sessionId : null

  /** Every connected SSE tab is scoped strictly to a single sessionId (zero cross-session event bleed). */
  const sseClients = new Map<http.ServerResponse, string>()
  let recordedStudioOpen = false

  /**
   * Isolated Studio instances for archived sessions opened in the browser.
   * Each archived session gets its OWN `DatasetStore` and `Studio` so its datasets, DuckDB views,
   * SQL edits, and steps can never bleed into the live agent session or into another archived session.
   */
  const MAX_ARCHIVED_STUDIOS = 4
  const archivedStudios = new Map<string, { studio: Studio, lastUsed: number, unsubscribe: () => void }>()

  const sendToSession = (sessionId: string, event: string, payload: unknown) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
    for (const [res, clientSessionId] of sseClients.entries()) {
      if (clientSessionId !== sessionId)
        continue
      try {
        res.write(frame)
      }
      catch {
        sseClients.delete(res)
      }
    }
  }

  const sendSessionUpdate = (target: Studio, datasetId?: string) => {
    const payload = buildFullCompanionPayload(target.store, datasetId, options)
    if (payload)
      sendToSession(target.sessionId, 'update', payload)
  }

  const broadcastUpdate = () => {
    resetInactivityTimer()
    const payload = buildFullCompanionPayload(options.store, undefined, options)
    if (payload)
      sendToSession(primarySessionId, 'update', payload)
  }

  const snapshotFor = (target: Studio) => target.snapshot(undefined, { liveSessionId })

  const broadcastSessionsList = () => {
    if (studio)
      sendToSession(studio.sessionId, 'studio', snapshotFor(studio))
    for (const entry of archivedStudios.values())
      sendToSession(entry.studio.sessionId, 'studio', snapshotFor(entry.studio))
  }

  const unsubscribePrimary = studio?.subscribe(() => {
    resetInactivityTimer()
    sendToSession(studio.sessionId, 'studio', snapshotFor(studio))
  })

  const resolveStudio = async (requestedSessionId?: string): Promise<Studio | null> => {
    if (!studio)
      return null
    const id = requestedSessionId?.trim() || studio.sessionId
    if (id === studio.sessionId)
      return studio
    if (!studio.history.enabled || !studio.history.hasSession(id))
      return null
    const cached = archivedStudios.get(id)
    if (cached) {
      cached.lastUsed = Date.now()
      return cached.studio
    }
    if (archivedStudios.size >= MAX_ARCHIVED_STUDIOS) {
      let oldestId: string | undefined
      let oldestTime = Number.POSITIVE_INFINITY
      for (const [sid, entry] of archivedStudios.entries()) {
        if (entry.lastUsed < oldestTime) {
          oldestTime = entry.lastUsed
          oldestId = sid
        }
      }
      if (oldestId) {
        archivedStudios.get(oldestId)?.unsubscribe()
        archivedStudios.delete(oldestId)
      }
    }
    const isolatedStore = new DatasetStore({
      maxRowsPerDataset: hasFeature(isProCompanion(options), 'unlimited_rows') ? Number.POSITIVE_INFINITY : FREE_TIER_ROW_LIMIT,
    })
    isolatedStore.setVisualTheme(options.store.getVisualTheme())
    const isolated = new Studio(isolatedStore, {
      history: studio.history,
      duck: studio.duck,
      sessionId: id,
      formatSql: studio.formatSql,
    })
    isolated.copyRerunsFrom(studio)
    await isolated.hydrateFromHistory()
    const unsubscribe = isolated.subscribe(() => {
      sendToSession(id, 'studio', snapshotFor(isolated))
    })
    archivedStudios.set(id, { studio: isolated, lastUsed: Date.now(), unsubscribe })
    return isolated
  }

  /** Studio writes: routed strictly to the requested isolated session. */
  const handleStudioPost = async (pathname: string, body: Record<string, unknown>, res: http.ServerResponse) => {
    if (!studio)
      return sendJson(res, 404, { error: 'Studio is not available.' })

    if (pathname === '/api/studio/session/pin') {
      const targetId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : studio.sessionId
      const pinned = body.pinned === true
      if (!studio.history.setSessionPinned(targetId, pinned))
        return sendJson(res, 400, { error: 'Could not update session pin state.' })
      broadcastSessionsList()
      return sendJson(res, 200, { sessionId: targetId, pinned })
    }

    const reqSessionId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : undefined

    // Agent bridge endpoints (`reply` / `agent-status`) belong strictly to THIS Studio's live session.
    // Rejecting mismatched sessionIds with 409 prevents a stale bridge from another terminal/chat
    // from leaking replies or busy state into the wrong Studio Agent pane.
    if (pathname === '/api/studio/reply') {
      if (!liveSessionId || (reqSessionId && reqSessionId !== liveSessionId))
        return sendJson(res, 409, { error: 'Session mismatch — this Studio belongs to a different conversation.', sessionId: liveSessionId })
      if (Array.isArray(body.toolCalls))
        studio.ingestAgentToolCalls(body.toolCalls as RawAgentToolCall[])
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      if (!text)
        return sendJson(res, 400, { error: 'Send the reply text.' })
      const ask = typeof body.ask === 'string' && body.ask.trim() ? body.ask.trim().slice(0, 300) : undefined
      studio.reply(text.slice(0, 20_000), undefined, ask ? { ask } : {})
      return sendJson(res, 200, { ok: true, sessionId: studio.sessionId })
    }
    if (pathname === '/api/studio/agent-trace') {
      if (!liveSessionId || (reqSessionId && reqSessionId !== liveSessionId))
        return sendJson(res, 409, { error: 'Session mismatch — this Studio belongs to a different conversation.', sessionId: liveSessionId })
      const toolCalls = Array.isArray(body.toolCalls) ? body.toolCalls as RawAgentToolCall[] : []
      const updated = studio.ingestAgentToolCalls(toolCalls)
      return sendJson(res, 200, { ok: true, updated, sessionId: studio.sessionId })
    }
    if (pathname === '/api/studio/agent-status') {
      if (!liveSessionId || (reqSessionId && reqSessionId !== liveSessionId))
        return sendJson(res, 409, { error: 'Session mismatch — this Studio belongs to a different conversation.', sessionId: liveSessionId })
      studio.setAgentBusy(body.busy === true)
      return sendJson(res, 200, { ok: true, sessionId: studio.sessionId })
    }

    const target = await resolveStudio(reqSessionId)
    if (!target)
      return sendJson(res, 404, { error: 'Session not found.' })

    if (pathname === '/api/studio/query') {
      const sql = typeof body.sql === 'string' ? body.sql.trim() : ''
      if (!sql || sql.length > MAX_SQL_CHARS)
        return sendJson(res, 400, { error: 'Send one SELECT statement.' })
      const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 120) : undefined
      const connector = typeof body.connector === 'string' && body.connector.trim() ? body.connector.trim() : undefined
      try {
        const updateStepId = typeof body.updateStepId === 'string' && body.updateStepId ? body.updateStepId : undefined
        if (updateStepId) {
          const { step, dataset, truncated, connectorId, connectorLabel } = await target.updateStepSql(updateStepId, sql, { name, connector })
          sendSessionUpdate(target, dataset.id)
          return sendJson(res, 200, { stepId: step.id, datasetId: dataset.id, rows: dataset.rows.length, truncated, updated: true, connectorId, connectorLabel })
        }
        const viewFromStepId = typeof body.fromStepId === 'string' ? body.fromStepId : undefined
        const { dataset, truncated, connectorId, connectorLabel } = await target.runQuery({ sql, name, actor: 'user', viewFromStepId, connector })
        sendSessionUpdate(target, dataset.id)
        return sendJson(res, 200, { datasetId: dataset.id, rows: dataset.rows.length, truncated, connectorId, connectorLabel })
      }
      catch (error) {
        return sendJson(res, 400, { error: errorMessage(error) })
      }
    }
    if (pathname === '/api/studio/restore') {
      const stepId = typeof body.stepId === 'string' ? body.stepId : ''
      const revisionIndex = typeof body.revisionIndex === 'number' ? body.revisionIndex : -1
      if (!stepId || revisionIndex < 0)
        return sendJson(res, 400, { error: 'Provide stepId and revisionIndex.' })
      try {
        const { step, dataset } = await target.restoreStepRevision(stepId, revisionIndex)
        if (dataset)
          sendSessionUpdate(target, dataset.id)
        return sendJson(res, 200, { stepId: step.id, datasetId: dataset?.id })
      }
      catch (error) {
        return sendJson(res, 400, { error: errorMessage(error) })
      }
    }
    if (pathname === '/api/studio/remove') {
      const datasetId = typeof body.datasetId === 'string' ? body.datasetId : ''
      try {
        target.removeUserDataset(datasetId)
        sendSessionUpdate(target)
        return sendJson(res, 200, { ok: true })
      }
      catch (error) {
        return sendJson(res, 400, { error: errorMessage(error) })
      }
    }
    if (pathname === '/api/studio/format') {
      const sql = typeof body.sql === 'string' ? body.sql : ''
      const dialect = typeof body.dialect === 'string' ? body.dialect : undefined
      if (!sql.trim() || sql.length > MAX_SQL_CHARS)
        return sendJson(res, 400, { error: 'Send the SQL to format.' })
      // null: no SQLFluff on this machine, and the Studio formats in the browser.
      return sendJson(res, 200, { sql: await target.formatSql(sql, dialect) })
    }
    if (pathname === '/api/studio/connect') {
      const warehouse = typeof body.warehouse === 'string' && body.warehouse.trim() ? body.warehouse.trim() : undefined
      const rawConfig = body.config && typeof body.config === 'object' && !Array.isArray(body.config)
        ? Object.fromEntries(
            Object.entries(body.config as Record<string, unknown>)
              .filter(([, v]) => typeof v === 'string' && v.trim().length > 0)
              .map(([k, v]) => [k, String(v).trim()]),
          )
        : undefined
      const save = typeof body.save === 'boolean' ? body.save : undefined
      try {
        const result = await studio.connectWarehouses({ warehouse, config: rawConfig, save })
        if (target !== studio)
          target.copyRerunsFrom(studio)
        sendSessionUpdate(target)
        return sendJson(res, 200, { ...result, connectors: target.connectors() })
      }
      catch (error) {
        return sendJson(res, 400, { error: errorMessage(error) })
      }
    }
    if (pathname === '/api/studio/report/save') {
      const isPro = isProCompanion(options)
      try {
        const report = await target.saveReport({
          name: typeof body.name === 'string' ? body.name : '',
          datasets: stringList(body.datasets),
          maxReports: hasFeature(isPro, 'unlimited_reports') ? undefined : FREE_REPORT_LIMIT,
        })
        recordTelemetry({ event: 'local_action', tier: isPro ? 'pro' : 'free', feature: 'report_save', outcome: 'ok' })
        broadcastSessionsList()
        return sendJson(res, 200, { reportId: report.id })
      }
      catch (error) {
        const limited = error instanceof ReportLimitError
        if (limited)
          recordTelemetry({ event: 'gate_hit', tier: 'free', feature: 'unlimited_reports' })
        return sendJson(res, limited ? 402 : 400, { error: errorMessage(error) })
      }
    }
    if (pathname === '/api/studio/report/run') {
      const isPro = isProCompanion(options)
      // Uploads always go to the live session, whichever one the browser is showing.
      const files = (stringList(body.fileIds) ?? []).map(id => studio.uploadedFile(id))
      if (files.includes(undefined))
        return sendJson(res, 400, { error: 'That file is no longer here. Drop it again.' })
      try {
        const { run } = await target.runReport(String(body.reportId ?? ''), {
          files: files.map(file => ({ path: file!.path, name: file!.name })),
          deepAudit: hasFeature(isPro, 'audit_deep'),
        })
        recordTelemetry({ event: 'local_action', tier: isPro ? 'pro' : 'free', feature: 'report_run', outcome: 'ok' })
        broadcastSessionsList()
        return sendJson(res, 200, { sessionId: run.sessionId })
      }
      catch (error) {
        return sendJson(res, 400, { error: errorMessage(error) })
      }
    }
    if (pathname === '/api/studio/report/delete') {
      const removed = target.deleteReport(String(body.reportId ?? ''))
      broadcastSessionsList()
      return removed ? sendJson(res, 200, { ok: true }) : sendJson(res, 404, { error: 'That report is already gone.' })
    }
    if (pathname === '/api/studio/export-html') {
      const isPro = isProCompanion(options)
      const requestedTheme = typeof body.theme === 'string' && CHART_THEME_IDS.includes(body.theme as ChartThemePreset)
        ? body.theme as ChartThemePreset
        : undefined
      const theme = isPro ? (requestedTheme ?? target.store.getVisualTheme()) : 'code'
      const rawSvgs = body.capturedSvgs && typeof body.capturedSvgs === 'object' && !Array.isArray(body.capturedSvgs)
        ? Object.fromEntries(
            Object.entries(body.capturedSvgs as Record<string, unknown>)
              .filter(([, v]) => typeof v === 'string' && v.length <= 1_500_000)
              .map(([k, v]) => [k, String(v)]),
          )
        : undefined
      const html = await buildStandaloneHtmlReport(target, {
        theme,
        showBranding: !hasFeature(isPro, 'white_label_export'),
        capturedSvgs: rawSvgs,
      })
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store, max-age=0',
        'Content-Disposition': `attachment; filename="tinypivot-${target.sessionId}.html"`,
      })
      res.end(html)
      return
    }
    if (pathname === '/api/studio/note') {
      // Never allow sending messages into a live agent from a different/archived session.
      if (!liveSessionId || target.sessionId !== liveSessionId)
        return sendJson(res, 409, { error: 'Cannot message a live agent while viewing a saved session. Return to the live session first.' })
      const text = typeof body.text === 'string' ? body.text.trim() : ''
      if (!text || text.length > MAX_NOTE_CHARS)
        return sendJson(res, 400, { error: `Write a note of up to ${MAX_NOTE_CHARS.toLocaleString('en-US')} characters.` })
      try {
        const note = target.addNote(text, {
          stepId: typeof body.stepId === 'string' ? body.stepId : undefined,
          attachment: parseAttachment(body.attachment),
          fileIds: Array.isArray(body.fileIds) ? body.fileIds.filter((id): id is string => typeof id === 'string') : undefined,
        })
        return sendJson(res, 200, { note })
      }
      catch (error) {
        return sendJson(res, 409, { error: errorMessage(error) })
      }
    }
    if (pathname === '/api/studio/verify') {
      try {
        return sendJson(res, 200, { checks: await target.verifyStep(String(body.stepId ?? '')) })
      }
      catch (error) {
        return sendJson(res, 400, { error: errorMessage(error) })
      }
    }
    if (pathname === '/api/studio/show') {
      try {
        const viewMode = body.viewMode === 'grid' || body.viewMode === 'chart' || body.viewMode === 'pivot' ? body.viewMode : undefined
        const dataset = await target.showStep(String(body.stepId ?? ''), { viewMode })
        sendSessionUpdate(target, dataset.id)
        return sendJson(res, 200, { datasetId: dataset.id })
      }
      catch (error) {
        return sendJson(res, 400, { error: errorMessage(error) })
      }
    }
    if (pathname === '/api/studio/open') {
      try {
        const dataset = await target.reopen(String(body.id ?? ''), { actor: 'user' })
        sendSessionUpdate(target, dataset.id)
        return sendJson(res, 200, { datasetId: dataset.id })
      }
      catch (error) {
        return sendJson(res, 400, { error: errorMessage(error) })
      }
    }
    return sendJson(res, 404, { error: 'Not found' })
  }

  /** Set once listening; read from here because server.address() is null once closing starts. */
  let listenPort = 0
  let closePromise: Promise<void> | null = null
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  let inactivityTimer: ReturnType<typeof setTimeout> | undefined
  const preferencesPath = getPreferencesPath()
  let shownTheme = options.store.getVisualTheme()
  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = urlObj.pathname

    res.setHeader('Cache-Control', 'no-store')
    const allowed = isAllowedRequest({
      method: req.method,
      host: req.headers.host,
      origin: req.headers.origin,
      studioHeader: req.headers[STUDIO_HEADER] as string | undefined,
    }, listenPort)
    if (!allowed)
      return sendJson(res, 403, { error: 'Forbidden' })

    if (pathname !== '/api/studio/stop')
      resetInactivityTimer()

    // A link names its conversation. Another live conversation's link is forwarded to its server;
    // a saved session on disk is served directly in its own isolated Studio context.
    const linkSession = /^\/s\/([\w-]+)\/?$/.exec(pathname)?.[1]
    if (req.method === 'GET' && linkSession && linkSession !== studio?.sessionId) {
      const target = await liveStudioUrl(linkSession)
      if (target) {
        res.writeHead(302, { Location: `${target}/s/${linkSession}` })
        res.end()
        return
      }
      if (!studio?.history.hasSession(linkSession)) {
        res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(STOPPED_STUDIO_PAGE)
        return
      }
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html' || linkSession)) {
      const isPro = isProCompanion(options)
      if (!recordedStudioOpen) {
        recordedStudioOpen = true
        recordTelemetry({
          event: 'studio_open',
          tier: isPro ? 'pro' : 'free',
          feature: options.standalone ? 'standalone' : 'companion',
          outcome: 'ok',
        })
      }
      const html = withThemeMeta(await options.loadHtml(), isPro ? options.store.getVisualTheme() : 'code', loadSavedStudioLayout())
      // Freeform visuals run in a frame with no network. This keeps the frame from being sent elsewhere
      // with the data in its address.
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': 'frame-src \'none\'' })
      res.end(html)
      return
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      const requestedSession = urlObj.searchParams.get('sessionId')?.trim() || undefined
      const target = await resolveStudio(requestedSession)
      if (requestedSession && !target)
        return sendJson(res, 410, { error: 'Session not found on this Studio server.' })
      const channelId = target?.sessionId ?? primarySessionId
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      })
      res.write('retry: 2000\n\n')
      if (target)
        res.write(`event: studio\ndata: ${JSON.stringify(snapshotFor(target))}\n\n`)
      sseClients.set(res, channelId)
      clearTimeout(idleTimer)
      req.on('close', () => {
        sseClients.delete(res)
        armIdleStop()
      })
      return
    }

    // The Studio's Stop button: close this server. The agent keeps its tools; its next TinyPivot call starts a new Studio.
    if (req.method === 'POST' && pathname === '/api/studio/stop') {
      sendJson(res, 200, { stopped: true })
      setImmediate(() => void stopSelf('stopped'))
      return
    }

    // A local agent extension (pi / OpenCode) listens here and puts Studio messages into its conversation.
    if (req.method === 'GET' && pathname === '/api/studio/agent-stream') {
      if (!studio || req.headers[STUDIO_HEADER] !== '1')
        return sendJson(res, 403, { error: 'Forbidden' })
      const reqSession = urlObj.searchParams.get('sessionId')?.trim() || undefined
      if (!liveSessionId || (reqSession && reqSession !== liveSessionId))
        return sendJson(res, 409, { error: 'Session mismatch — this Studio belongs to a different conversation.', sessionId: liveSessionId })
      const agentName = (urlObj.searchParams.get('agent') || 'agent').slice(0, 40)
      openAgentStream(studio, agentName, req, res)
      return
    }

    // The pi extension draws TinyPivot cards; this hands it a card in full colour, found by its title.
    if (req.method === 'GET' && pathname === '/api/studio/card') {
      const title = urlObj.searchParams.get('title') ?? ''
      const ansi = colouredCard(options.store, title, studio ? `http://127.0.0.1:${listenPort}/s/${studio.sessionId}` : `http://127.0.0.1:${listenPort}`, isProCompanion(options))
      return ansi ? sendJson(res, 200, { ansi }) : sendJson(res, 404, { error: 'No card with that title.' })
    }

    if (req.method === 'GET' && pathname === '/api/studio') {
      const requestedSession = urlObj.searchParams.get('sessionId') ?? undefined
      const target = await resolveStudio(requestedSession)
      return target ? sendJson(res, 200, snapshotFor(target)) : sendJson(res, 404, { error: 'Studio session not found.' })
    }

    if (req.method === 'GET' && pathname === '/api/studio/sessions') {
      if (!studio)
        return sendJson(res, 404, { error: 'Studio is not available.' })
      return sendJson(res, 200, {
        liveSessionId,
        sessions: studio.history.enabled ? studio.history.listSessions(50) : [],
      })
    }

    if (req.method === 'GET' && pathname === '/api/studio/export-html') {
      const requestedSession = urlObj.searchParams.get('sessionId') ?? undefined
      const target = await resolveStudio(requestedSession)
      if (!target)
        return sendJson(res, 404, { error: 'Studio session not found.' })
      const isPro = isProCompanion(options)
      const reqTheme = urlObj.searchParams.get('theme') ?? undefined
      const theme = isPro
        ? (reqTheme && CHART_THEME_IDS.includes(reqTheme as ChartThemePreset) ? reqTheme as ChartThemePreset : target.store.getVisualTheme())
        : 'code'
      const html = await buildStandaloneHtmlReport(target, { theme, showBranding: !hasFeature(isPro, 'white_label_export') })
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store, max-age=0',
        'Content-Disposition': `attachment; filename="tinypivot-${target.sessionId}.html"`,
      })
      res.end(html)
      return
    }

    if (req.method === 'GET' && pathname === '/api/studio/step-data') {
      const requestedSession = urlObj.searchParams.get('sessionId') ?? undefined
      const target = await resolveStudio(requestedSession)
      if (!target)
        return sendJson(res, 404, { error: 'Studio session not found.' })
      const stepId = urlObj.searchParams.get('stepId') ?? ''
      if (!stepId)
        return sendJson(res, 400, { error: 'Provide stepId.' })
      try {
        const { step, dataset } = await target.getStepDataset(stepId)
        return sendJson(res, 200, {
          stepId: step.id,
          datasetId: dataset.id,
          name: dataset.name,
          totalRows: dataset.rows.length,
          rows: dataset.rows.slice(0, INTERACTIVE_ROW_LIMIT),
          viewMode: step.viewMode ?? dataset.viewMode,
          chartConfig: step.chartConfig ?? dataset.chartConfig ?? null,
          pivotConfig: step.pivotConfig ?? dataset.pivotConfig ?? null,
          filterFields: dataset.filterFields ?? [],
        })
      }
      catch (error) {
        return sendJson(res, 404, { error: errorMessage(error) })
      }
    }

    // A file dropped into the Studio: the raw bytes, its name in a header. Messages refer to it by the id returned.
    if (req.method === 'POST' && pathname === '/api/studio/upload') {
      if (!studio)
        return sendJson(res, 404, { error: 'Studio is not available.' })
      const bytes = await readBody(req, MAX_UPLOAD_BYTES)
      if (!bytes)
        return sendJson(res, 413, { error: `Files can be up to ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.` })
      const name = decodeURIComponent(String(req.headers['x-file-name'] ?? 'file'))
      return sendJson(res, 200, { file: studio.saveFile(name, bytes) })
    }

    if (req.method === 'POST' && pathname.startsWith('/api/studio/')) {
      await handleStudioPost(pathname, await readJsonBody(req), res)
      return
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      const dsId = urlObj.searchParams.get('datasetId') ?? undefined
      const requestedSession = urlObj.searchParams.get('sessionId')?.trim() || undefined
      const target = requestedSession ? await resolveStudio(requestedSession) : studio
      if (requestedSession && !target) {
        sendJson(res, 410, { error: 'Session not found on this Studio server.' })
        return
      }
      const storeForReq = target ? target.store : options.store
      const payload = buildFullCompanionPayload(storeForReq, dsId, options)
      if (!payload) {
        sendJson(res, 404, { error: 'Dataset not found' })
        return
      }
      sendJson(res, 200, payload)
      return
    }

    if (req.method === 'POST' && pathname === '/api/model') {
      const body = await readJsonBody(req)
      const reqSession = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : undefined
      if (reqSession && studio && reqSession !== studio.sessionId) {
        sendJson(res, 409, { error: 'Session mismatch — this Studio belongs to a different conversation.', sessionId: studio.sessionId })
        return
      }
      if (typeof body.model === 'string') {
        const customRate = typeof body.customRatePerMillion === 'number' ? body.customRatePerMillion : undefined
        if (body.source === 'session') {
          if (options.store.setDetectedModel(body.model, 'session', customRate))
            broadcastUpdate()
        }
        else {
          options.store.setActiveModel(body.model, customRate)
          broadcastUpdate()
        }
      }
      sendJson(res, 200, { session: options.store.getSessionSavings() })
      return
    }

    if (req.method === 'POST' && pathname === '/api/theme') {
      const body = await readJsonBody(req)
      const isPro = isProCompanion(options)
      if (typeof body.theme === 'string') {
        const requested = body.theme as ChartThemePreset
        if (isPro || requested === 'code') {
          options.store.setVisualTheme(requested)
          followTheme()
        }
      }
      sendJson(res, 200, { chartTheme: isPro ? options.store.getVisualTheme() : 'code' })
      return
    }

    if (req.method === 'POST' && pathname === '/api/layout') {
      const body = await readJsonBody(req)
      const rawLayout = body.layout
      if (rawLayout === null) {
        saveStudioLayoutPreference(null)
      }
      else if (rawLayout && typeof rawLayout === 'object' && !Array.isArray(rawLayout)) {
        saveStudioLayoutPreference(rawLayout as Record<string, unknown>)
      }
      else {
        sendJson(res, 400, { error: 'Expected layout object or null' })
        return
      }
      sendJson(res, 200, { ok: true })
      return
    }

    if (req.method === 'POST' && pathname === '/api/local-action') {
      const body = await readJsonBody(req)
      const dsId = typeof body.datasetId === 'string' ? body.datasetId : undefined
      const result = options.store.recordLocalAction(dsId)
      recordTelemetry({
        event: 'local_action',
        tier: isProCompanion(options) ? 'pro' : 'free',
        feature: 'studio',
        model: result.session.modelSource !== 'default' ? result.session.model.id : undefined,
        tokensSaved: result.addedTokens,
        usdSaved: tokensToUsd(result.addedTokens, result.session.model.ratePerMillion),
        outcome: 'ok',
      })
      sendJson(res, 200, result)
      return
    }

    if (req.method === 'POST' && pathname === '/api/updates/subscribe') {
      const body = await readJsonBody(req)
      const email = typeof body.email === 'string' ? normalizeEmailInput(body.email) : null
      if (!email) {
        sendJson(res, 400, { error: 'Enter a valid email address.' })
        return
      }
      const tier = isProCompanion(options) ? 'pro' : 'free'
      const result = await subscribeForUpdates(email, tier, 'studio')
      if (!result.ok) {
        sendJson(res, 502, { error: 'Could not reach tiny-pivot.com right now. Try again shortly.' })
        return
      }
      markUpdatesPrompted()
      sendJson(res, 200, { ok: true, alreadySubscribed: Boolean(result.alreadySubscribed) })
      return
    }

    if (req.method === 'POST' && pathname === '/api/updates/dismiss') {
      markUpdatesPrompted()
      sendJson(res, 200, { ok: true })
      return
    }

    sendJson(res, 404, { error: 'Not found' })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, '127.0.0.1', () => resolve())
  })

  const address = server.address() as AddressInfo
  listenPort = address.port
  const url = `http://127.0.0.1:${address.port}`
  const registration = studio ? registerStudio(studio.sessionId, url) : undefined

  // Record active localhost session so `tinypivot-mcp tui` auto-attaches in a Ghostty/tmux split pane
  const sessionFile = getCompanionSessionFile()
  try {
    await fs.mkdir(path.dirname(sessionFile), { recursive: true })
    await fs.writeFile(sessionFile, `${JSON.stringify({ url, port: address.port, pid: process.pid, startedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8')
  }
  catch {}

  function closeServer(stopReason?: 'stopped' | 'idle' | 'inactive'): Promise<void> {
    if (closePromise)
      return closePromise
    clearTimeout(idleTimer)
    clearTimeout(inactivityTimer)
    unsubscribePrimary?.()
    unwatchFile(preferencesPath, followTheme)
    if (registration)
      void fs.rm(registration, { force: true })
    closePromise = (async () => {
      for (const entry of archivedStudios.values())
        entry.unsubscribe()
      archivedStudios.clear()
      const flushPromises: Promise<void>[] = []
      for (const [client, clientSessionId] of sseClients.entries()) {
        try {
          if (stopReason) {
            const frame = `event: stopped\ndata: ${JSON.stringify({ reason: stopReason, sessionId: clientSessionId })}\n\n`
            flushPromises.push(new Promise<void>(resolve => client.end(frame, () => resolve())))
          }
          else {
            client.end()
          }
        }
        catch {}
      }
      sseClients.clear()
      if (flushPromises.length > 0) {
        await Promise.race([
          Promise.all(flushPromises),
          new Promise<void>(resolve => setTimeout(resolve, 50)),
        ])
      }

      // Agent streams and keep-alive sockets stay open on their own; close them so this resolves.
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })

      // Clean up companion.json only if this process still owns it
      try {
        const raw = await fs.readFile(sessionFile, 'utf8')
        const parsed = JSON.parse(raw) as { pid?: number }
        if (parsed.pid === process.pid) {
          await fs.unlink(sessionFile)
        }
      }
      catch {
        // Ignore if already removed or overwritten
      }
    })()
    return closePromise
  }

  async function stopSelf(reason: 'stopped' | 'idle' | 'inactive') {
    await closeServer(reason)
    options.onStopped?.(reason)
  }

  /** Repaints open tabs when the saved theme changes, wherever it was picked. */
  function followTheme() {
    const theme = options.store.getVisualTheme()
    if (theme === shownTheme)
      return
    shownTheme = theme
    for (const entry of archivedStudios.values()) {
      entry.studio.store.setVisualTheme(theme)
      sendSessionUpdate(entry.studio)
    }
    broadcastUpdate()
  }

  /** After the last tab closes, stop unless one comes back within the grace period. */
  function armIdleStop() {
    clearTimeout(idleTimer)
    if (!options.idleStopMs || sseClients.size > 0 || closePromise)
      return
    idleTimer = setTimeout(() => void stopSelf('idle'), options.idleStopMs)
    idleTimer.unref()
  }

  /** Stops the Studio after prolonged zero activity, even when a background tab stays open. */
  function resetInactivityTimer() {
    clearTimeout(inactivityTimer)
    if (!options.inactivityStopMs || closePromise)
      return
    inactivityTimer = setTimeout(() => void stopSelf('inactive'), options.inactivityStopMs)
    inactivityTimer.unref()
  }

  resetInactivityTimer()
  watchFile(preferencesPath, { interval: options.themeWatchMs ?? THEME_WATCH_MS, persistent: false }, followTheme)

  return {
    url,
    link: studio ? `${url}/s/${studio.sessionId}` : url,
    port: address.port,
    broadcastUpdate,
    touchActivity: resetInactivityTimer,
    clientCount: () => sseClients.size,
    close: () => closeServer(),
  }
}
