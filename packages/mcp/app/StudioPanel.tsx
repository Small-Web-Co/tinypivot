import type { HistoryEntry, SessionSummary } from '../src/history'
import type { Claim, NoteAttachment, StepCheck, StudioFile, StudioSnapshot } from '../src/studio-protocol'
import type { StudioRun, StudioStep } from './runs'
import type { AgentDock, OuterAgentDock } from './workspaceLayout'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { groupRuns } from '../src/runs'
import { postToStudio, uploadToStudio } from './companionApi'
import { checkReport, claimSummary, lastStep, markClaims, runTitle } from './runs'

/**
 * The Agent History pane: clean Questions & Answers with clickable output chips, a Data Confidence
 * & Verification modal for inspecting hard numbers and reproducibility proofs, and flexible docking
 * (outer Left/Right/Top/Bottom or inline inside the 2D workspace grid).
 */

interface StudioPanelProps {
  snapshot: StudioSnapshot
  activeDatasetId: string
  activeStepId: string | null
  /** A row, pivot slice or view the user picked to send along. */
  attachment: NoteAttachment | null
  onAttachView?: () => void
  onClearAttachment: () => void
  notify: (message: string) => void
  /** A step's data is on its way: the buttons that open steps wait until it has arrived. */
  busy: boolean
  /** Jumps the workspace (SQL + Chart/Pivot + Data Frame) to a step. */
  onOpenStep: (step: StudioStep) => void
  /** Opens the inline SQL pane with a step's SQL loaded for editing. */
  onEditSql: (step: StudioStep) => void
  /** Expands the inline SQL pane with a fresh starter query. */
  onNewSql: () => void
  /** Reopens a saved pull from the History tab. */
  onOpenHistory: (id: string) => void
  /** Switches to another isolated saved session (zero bleed). */
  onSelectSession: (sessionId: string) => void
  /** Pins or unpins a session so it is exempt from 30-day automatic pruning. */
  onTogglePinSession: (sessionId: string, pinned: boolean) => void
  /** Legacy left/right side prop (still honored if agentDock is omitted). */
  agentSide: 'left' | 'right'
  /** Current dock position (`left` | `right` | `top` | `bottom` | `inline`). */
  agentDock?: AgentDock
  /** Flip the Agent History panel between left and right sides. */
  onToggleAgentSide: () => void
  /** Dock the Agent History panel on any outer edge (`left` | `right` | `top` | `bottom`). */
  onDockAgentOuter?: (side: OuterAgentDock) => void
  /** Drag props for grabbing the Agent Chat header and dropping it onto any pane edge. */
  draggableHeaderProps?: React.HTMLAttributes<HTMLElement>
  /** When docked inline inside the workspace grid, whether the Agent pane is collapsed. */
  collapsed?: boolean
  onToggleCollapse?: () => void
}

const INLINE_MARKDOWN = /(\*\*(?:[^*\n]|\*(?!\*))+\*\*|(?<!\*)\*[^*\n]+\*(?!\*)|`[^`\n]+`)/g
const ITALIC_MARKDOWN = /(?<!\*)\*([^*\n]+)\*(?!\*)/g
const FENCED_CODE_BLOCK = /```[\w-]*\n([\s\S]*?)```/g

/** Bold, italic, and inline code, the Markdown agents use most in replies; the rest stays as written. */
export function renderInline(text: string): React.ReactNode[] {
  return text.split(INLINE_MARKDOWN).map((part, index) => {
    if (index % 2 === 0)
      return part
    if (part.startsWith('**')) {
      const inner = part.slice(2, -2)
      return (
        <strong key={index}>
          {inner.split(ITALIC_MARKDOWN).map((sub, i) => (i % 2 === 1 ? <em key={i}>{sub}</em> : sub))}
        </strong>
      )
    }
    if (part.startsWith('*'))
      return <em key={index}>{part.slice(1, -1)}</em>
    return <code key={index}>{part.slice(1, -1)}</code>
  })
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function shortDate(iso: string): string {
  return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** A prompt the user can paste into any agent: the question, how it was answered so far, and what they want now. */
export function buildPrompt(note: string, run?: StudioRun, attachment?: NoteAttachment | null): string {
  const lines: string[] = []
  if (run) {
    lines.push(`About this TinyPivot question: "${runTitle(run)}".`)
    const sql = lastStep(run, step => Boolean(step.editableSql))?.editableSql
    if (sql)
      lines.push('', '```sql', sql, '```')
  }
  if (attachment)
    lines.push(...(lines.length ? [''] : []), `Attached from TinyPivot (${attachment.label}):`, attachment.text)
  if (note)
    lines.push(...(lines.length ? [''] : []), note)
  return lines.join('\n')
}

async function copyText(text: string, notify: (message: string) => void, done = 'Copied.') {
  try {
    await navigator.clipboard.writeText(text)
    notify(done)
  }
  catch {
    notify('Could not copy to the clipboard.')
  }
}

function ClaimMark({ claim }: { claim: Claim }) {
  if (claim.status !== 'found')
    return <span className="tp-claim-neutral">{claim.text}</span>
  const title = `Verified in data: ${claim.where}`
  return <mark className="tp-claim tp-claim-found" title={title}>{claim.text}</mark>
}

/**
 * Answer prose with bold, italic, and inline code, and each quoted number marked. The marks go
 * inside the Markdown, so a number in bold stays bold instead of breaking the markers apart.
 */
function answerProse(text: string, queue: Claim[]): React.ReactNode[] {
  const mark = (part: string, key: number): React.ReactNode[] => {
    const here: Claim[] = []
    let rest = part
    while (queue.length > 0 && rest.includes(queue[0].text)) {
      rest = rest.slice(rest.indexOf(queue[0].text) + queue[0].text.length)
      here.push(queue.shift()!)
    }
    return markClaims(part, here).map((piece, index) => (typeof piece === 'string' ? piece : <ClaimMark key={`${key}-${index}`} claim={piece} />))
  }
  return text.split(INLINE_MARKDOWN).map((segment, index) => {
    if (index % 2 === 0)
      return <React.Fragment key={index}>{mark(segment, index)}</React.Fragment>
    if (segment.startsWith('**')) {
      const inner = segment.slice(2, -2)
      return (
        <strong key={index}>
          {inner.split(ITALIC_MARKDOWN).map((sub, i) => (
            i % 2 === 1
              ? <em key={i}>{mark(sub, index * 100 + i)}</em>
              : <React.Fragment key={i}>{mark(sub, index * 100 + i)}</React.Fragment>
          ))}
        </strong>
      )
    }
    if (segment.startsWith('*'))
      return <em key={index}>{mark(segment.slice(1, -1), index)}</em>
    return <code key={index}>{segment.slice(1, -1)}</code>
  })
}

const TABLE_DIVIDER_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/
const HEADING_RE = /^(#{1,4})\s+(.+)$/
const BULLET_RE = /^\s*[-*•]\s+(.+)$/
const ORDERED_RE = /^\s*\d+\.\s+(.+)$/
const QUOTE_RE = /^\s*>\s?(.*)$/
const HR_RE = /^\s*(?:---+|\*\*\*+)\s*$/

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split('|').map(cell => cell.trim())
}

function tableAlignments(dividerLine: string): Array<'left' | 'center' | 'right'> {
  return splitTableRow(dividerLine).map((cell) => {
    const starts = cell.startsWith(':')
    const ends = cell.endsWith(':')
    if (starts && ends)
      return 'center'
    if (ends)
      return 'right'
    return 'left'
  })
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length)
    return false
  return lines[idx].includes('|') && TABLE_DIVIDER_RE.test(lines[idx + 1])
}

/** Parses one prose chunk (between fenced code blocks) into full Markdown blocks, preserving claim order. */
function renderMarkdownChunk(chunk: string, queue: Claim[], keyRef: { n: number }): React.ReactNode[] {
  const lines = chunk.split('\n')
  const out: React.ReactNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }

    // GFM pipe table
    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i])
      const aligns = tableAlignments(lines[i + 1])
      i += 2
      const bodyRows: string[][] = []
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        bodyRows.push(splitTableRow(lines[i]))
        i++
      }
      out.push(
        <div key={keyRef.n++} className="tp-run-table-wrap">
          <table className="tp-run-table">
            <thead>
              <tr>
                {headers.map((cell, ci) => (
                  <th key={ci} style={{ textAlign: aligns[ci] ?? 'left' }}>{answerProse(cell, queue)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci} style={{ textAlign: aligns[ci] ?? 'left' }}>{answerProse(row[ci] ?? '', queue)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      )
      continue
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      out.push(<hr key={keyRef.n++} className="tp-run-hr" />)
      i++
      continue
    }

    // Heading (# .. ####)
    const heading = HEADING_RE.exec(line.trim())
    if (heading) {
      out.push(<h4 key={keyRef.n++} className={`tp-run-h tp-run-h${heading[1].length}`}>{answerProse(heading[2], queue)}</h4>)
      i++
      continue
    }

    // Blockquote
    if (QUOTE_RE.test(line)) {
      const qLines: string[] = []
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        qLines.push(QUOTE_RE.exec(lines[i])?.[1] ?? '')
        i++
      }
      out.push(<blockquote key={keyRef.n++} className="tp-run-quote">{answerProse(qLines.join('\n'), queue)}</blockquote>)
      continue
    }

    // Unordered list
    if (BULLET_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length && BULLET_RE.test(lines[i])) {
        items.push(BULLET_RE.exec(lines[i])?.[1] ?? '')
        i++
      }
      out.push(
        <ul key={keyRef.n++} className="tp-run-list">
          {items.map((item, idx) => <li key={idx}>{answerProse(item, queue)}</li>)}
        </ul>,
      )
      continue
    }

    // Ordered list
    if (ORDERED_RE.test(line)) {
      const items: string[] = []
      while (i < lines.length && ORDERED_RE.test(lines[i])) {
        items.push(ORDERED_RE.exec(lines[i])?.[1] ?? '')
        i++
      }
      out.push(
        <ol key={keyRef.n++} className="tp-run-list tp-run-olist">
          {items.map((item, idx) => <li key={idx}>{answerProse(item, queue)}</li>)}
        </ol>,
      )
      continue
    }

    // Regular paragraph: gather consecutive plain lines until blank line or block starter.
    const paraLines: string[] = []
    while (
      i < lines.length
      && lines[i].trim() !== ''
      && !isTableStart(lines, i)
      && !HEADING_RE.test(lines[i].trim())
      && !BULLET_RE.test(lines[i])
      && !ORDERED_RE.test(lines[i])
      && !QUOTE_RE.test(lines[i])
      && !HR_RE.test(lines[i])
    ) {
      paraLines.push(lines[i])
      i++
    }
    if (paraLines.length > 0)
      out.push(<p key={keyRef.n++}>{answerProse(paraLines.join('\n'), queue)}</p>)
  }

  return out
}

/** Splits an answer into Markdown blocks (tables, lists, headings, quotes, paragraphs) and fenced code blocks while preserving claim order. */
function renderAnswerBlocks(text: string, claims: Claim[]): React.ReactNode[] {
  const queue = [...claims]
  const blocks: React.ReactNode[] = []
  let lastIndex = 0
  const keyRef = { n: 0 }
  for (const match of text.matchAll(FENCED_CODE_BLOCK)) {
    const start = match.index ?? 0
    const before = text.slice(lastIndex, start).trim()
    if (before)
      blocks.push(...renderMarkdownChunk(before, queue, keyRef))
    const code = (match[1] ?? '').trimEnd()
    blocks.push(<pre key={keyRef.n++} className="tp-run-code"><code>{code}</code></pre>)
    lastIndex = start + match[0].length
  }
  const tail = text.slice(lastIndex).trim()
  if (tail)
    blocks.push(...renderMarkdownChunk(tail, queue, keyRef))
  else if (blocks.length === 0)
    blocks.push(<p key={keyRef.n++}>{answerProse('', queue)}</p>)
  return blocks
}

/** The agent's answer, with matched data values subtly annotated (hard-number breakdown lives in the Data Check modal). */
export function AnswerText({ step }: { step: StudioStep }) {
  const claims = step.claims ?? []
  return (
    <div className="tp-run-answer">
      {renderAnswerBlocks(step.why ?? '', claims)}
    </div>
  )
}

interface ConfidenceMeta {
  tone: 'high' | 'medium' | 'neutral' | 'warn'
  shortLabel: string
  headline: string
  detail: string
}

function assessRunConfidence(
  run: StudioRun,
  claims: Claim[],
  checks: Record<string, StepCheck[]>,
): ConfidenceMeta {
  const results = run.steps.flatMap(s => checks[s.id] ?? [])
  const hasReproFailure = results.some(r => !r.ok)
  const hasReproPass = results.length > 0 && !hasReproFailure
  const fingerprints = run.steps.filter(s => Boolean(s.fingerprint))
  const found = claims.filter(c => c.status === 'found')
  const missing = claims.filter(c => c.status === 'not-found')
  const checkedCount = found.length + missing.length

  if (hasReproFailure) {
    return {
      tone: 'warn',
      shortLabel: 'Check mismatch',
      headline: 'Source or SQL check detected a difference',
      detail: 'One or more underlying files or query fingerprints changed since this answer was generated.',
    }
  }
  if (hasReproPass && (checkedCount === 0 || missing.length === 0)) {
    return {
      tone: 'high',
      shortLabel: 'Verified',
      headline: 'High confidence · sources, SQL & numbers verified',
      detail: 'Underlying data sources and SQL outputs reproduced identically, and all directly comparable figures match the session data.',
    }
  }
  if (hasReproPass) {
    return {
      tone: 'medium',
      shortLabel: 'Sources verified',
      headline: 'Sources & SQL reproduced · review derived figures below',
      detail: `${found.length} quoted figure${found.length === 1 ? '' : 's'} matched raw cells directly; remaining figures may be rounded, derived, or narrative context.`,
    }
  }
  if (checkedCount > 0 && missing.length === 0) {
    return {
      tone: 'high',
      shortLabel: 'Data grounded',
      headline: 'Grounded in session data',
      detail: `All ${found.length} directly comparable figure${found.length === 1 ? '' : 's'} matched the underlying query outputs${fingerprints.length ? ` (${fingerprints.length} fingerprinted step${fingerprints.length === 1 ? '' : 's'})` : ''}.`,
    }
  }
  if (found.length > 0) {
    return {
      tone: 'medium',
      shortLabel: 'Data check',
      headline: 'Grounded with derived or contextual figures',
      detail: `${found.length} quoted value${found.length === 1 ? '' : 's'} matched raw table cells directly. Other numbers in prose (ratios, rounded totals, dates, or comparisons) can be inspected below.`,
    }
  }
  if (fingerprints.length > 0) {
    return {
      tone: 'neutral',
      shortLabel: 'Data check',
      headline: 'Fingerprinted query outputs available',
      detail: `${fingerprints.length} step${fingerprints.length === 1 ? '' : 's'} carry deterministic SHA-256 row proofs. Run a live check to confirm sources and SQL still reproduce identically.`,
    }
  }
  return {
    tone: 'neutral',
    shortLabel: 'Data check',
    headline: 'Inspect answer provenance',
    detail: 'Review quoted values, query steps, and reproducibility checks for this answer.',
  }
}

interface VerificationModalProps {
  run: StudioRun
  checks: Record<string, StepCheck[]>
  checkTime?: string
  checking: boolean
  onRunCheck: () => void
  onEditSql: (step: StudioStep) => void
  onClose: () => void
}

function VerificationModal({
  run,
  checks,
  checkTime,
  checking,
  onRunCheck,
  onEditSql,
  onClose,
}: VerificationModalProps) {
  const answer = lastStep(run, step => step.tool === 'reply')
  const claims = answer?.claims ?? []
  const foundClaims = claims.filter(c => c.status === 'found')
  const uncheckedClaims = claims.filter(c => c.status === 'unchecked')
  const missingClaims = claims.filter(c => c.status === 'not-found')
  const confidence = assessRunConfidence(run, claims, checks)
  const verifiableSteps = run.steps.filter(s => s.fingerprint || s.source || s.editableSql || s.sql)
  const reportLines = checkTime ? checkReport(run, checks) : []

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape')
        onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div
      className="tp-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget)
          onClose()
      }}
    >
      <div
        className="tp-modal tp-verify-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tp-verify-modal-title"
      >
        <header className="tp-modal-head">
          <div className="tp-modal-head-copy">
            <h3 id="tp-verify-modal-title" className="tp-modal-title">Data Check &amp; Confidence</h3>
            <p className="tp-modal-sub">{runTitle(run)}</p>
          </div>
          <button type="button" className="tp-studio-icon-btn" aria-label="Close data check" onClick={onClose}>×</button>
        </header>

        <div className="tp-modal-body">
          <div className={`tp-verify-banner is-${confidence.tone}`}>
            <div className="tp-verify-banner-copy">
              <strong>{confidence.headline}</strong>
              <p>{confidence.detail}</p>
            </div>
            {verifiableSteps.some(s => s.fingerprint || s.source) && (
              <button
                type="button"
                className="tp-studio-btn tp-studio-btn-primary"
                disabled={checking}
                onClick={onRunCheck}
              >
                {checking ? 'Checking…' : checkTime ? 'Re-verify' : 'Verify sources & SQL'}
              </button>
            )}
          </div>

          {checkTime && (
            <section className="tp-verify-section" aria-label="Reproducibility check results">
              <div className="tp-verify-section-head">
                <h4>Reproducibility Check</h4>
                <span className="tp-verify-meta">{`Checked ${clockTime(checkTime)}`}</span>
              </div>
              {reportLines.length === 0
                ? <p className="tp-verify-empty">No source files or SQL fingerprints were recorded for this turn.</p>
                : (
                    <ul className="tp-verify-check-list">
                      {reportLines.map(line => (
                        <li key={line.text} className={line.ok ? 'is-ok' : 'is-warn'}>
                          <span aria-hidden="true">{line.ok ? '✓' : '!'}</span>
                          <span>{line.text}</span>
                        </li>
                      ))}
                    </ul>
                  )}
            </section>
          )}

          {claims.length > 0 && (
            <section className="tp-verify-section" aria-label="Quoted figures breakdown">
              <div className="tp-verify-section-head">
                <h4>Quoted Figures in Answer</h4>
                <div className="tp-verify-stats">
                  <span className="tp-verify-pill is-found">{`${foundClaims.length} matched`}</span>
                  {uncheckedClaims.length > 0 && (
                    <span className="tp-verify-pill is-derived">{`${uncheckedClaims.length} rate / change`}</span>
                  )}
                  {missingClaims.length > 0 && (
                    <span className="tp-verify-pill is-contextual">{`${missingClaims.length} computed / prose`}</span>
                  )}
                </div>
              </div>
              <p className="tp-verify-note">
                TinyPivot checks quoted numbers against exact cells, group totals, and grand totals in this turn&apos;s tables.
                Rounded summaries, ratios, deltas, and narrative numbers often do not appear verbatim in raw cells.
              </p>
              <div className="tp-verify-table-wrap">
                <table className="tp-verify-table">
                  <thead>
                    <tr>
                      <th>Value</th>
                      <th>Status</th>
                      <th>Evidence / Context</th>
                    </tr>
                  </thead>
                  <tbody>
                    {claims.map((claim, idx) => (
                      <tr key={`${claim.text}-${idx}`}>
                        <td><code>{claim.text}</code></td>
                        <td>
                          <span className={`tp-verify-status is-${claim.status}`}>
                            {claim.status === 'found'
                              ? 'Matched'
                              : claim.status === 'unchecked'
                                ? 'Rate / change'
                                : 'Computed / prose'}
                          </span>
                        </td>
                        <td>
                          {claim.status === 'found'
                            ? claim.where ?? 'Matched in query output'
                            : claim.status === 'unchecked'
                              ? 'Percentage, ratio, or relative change (not compared directly to raw cells)'
                              : 'Not matched verbatim in raw table cells — verify formula or rounding in SQL'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {verifiableSteps.length > 0 && (
            <section className="tp-verify-section" aria-label="Underlying query and data steps">
              <div className="tp-verify-section-head">
                <h4>Underlying Data &amp; SQL Steps</h4>
                <span className="tp-verify-meta">{`${verifiableSteps.length} step${verifiableSteps.length === 1 ? '' : 's'}`}</span>
              </div>
              <ul className="tp-verify-steps">
                {verifiableSteps.map(step => (
                  <li key={step.id} className="tp-verify-step-row">
                    <div className="tp-verify-step-info">
                      <span className="tp-studio-tag">{outputKind(step)}</span>
                      <strong>{step.datasetName ?? step.why ?? step.tool}</strong>
                      {typeof step.rows === 'number' && (
                        <span className="tp-verify-meta">{`${step.rows.toLocaleString()} rows`}</span>
                      )}
                      {step.fingerprint && (
                        <code className="tp-verify-hash" title={`Deterministic SHA-256 over ${step.fingerprint.rows.toLocaleString()} rows`}>
                          {`#${step.fingerprint.hash.slice(0, 8)}`}
                        </code>
                      )}
                    </div>
                    {(step.editableSql || step.sql || step.file) && (
                      <button
                        type="button"
                        className="tp-run-link"
                        onClick={() => {
                          onEditSql(step)
                          onClose()
                        }}
                      >
                        Inspect SQL ↗
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

interface RunCardProps {
  run: StudioRun
  open: boolean
  activeDatasetId: string
  activeStepId: string | null
  loaded: Set<string>
  checks: Record<string, StepCheck[]>
  checkTimes: Record<string, string>
  checking: boolean
  busy: boolean
  onSelect: () => void
  onOpenStep: (step: StudioStep) => void
  onEditSql: (step: StudioStep) => void
  onOpenVerify: () => void
  onCopy: () => void
}

function runBadges(run: StudioRun, checks: Record<string, StepCheck[]>) {
  const answer = lastStep(run, step => step.tool === 'reply')
  const claims = answer?.claims ?? []
  const summary = claims.length ? claimSummary(claims) : undefined
  const results = run.steps.flatMap(step => checks[step.id] ?? [])
  return { answer, summary, checked: results.length > 0, allOk: results.every(check => check.ok) }
}

function outputKind(step: StudioStep): string {
  if (step.viewMode === 'pivot')
    return 'pivot'
  if (step.view && step.view !== 'table')
    return step.view.split(/\s+/)[0]
  return 'table'
}

/** The result of checking a question, at the top of what the user reads after pressing Check. */
export function CheckReport({ lines, at }: { lines: Array<{ ok: boolean, text: string }>, at: string }) {
  const allOk = lines.every(line => line.ok)
  const box = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [at])
  return (
    <div ref={box} className={`tp-run-report ${allOk ? 'is-ok' : 'is-warn'}`} role="status">
      <p className="tp-run-report-head">{`${allOk ? 'Checked' : 'Check found problems'} · ${clockTime(at)}`}</p>
      {lines.length === 0
        ? <p>Nothing in this question could be checked: it has no source file, SQL or numbers to compare.</p>
        : (
            <ul>
              {lines.map(line => (
                <li key={line.text} className={line.ok ? 'is-ok' : 'is-warn'}>
                  <span aria-hidden="true">{line.ok ? '✓' : '!'}</span>
                  {line.text}
                </li>
              ))}
            </ul>
          )}
    </div>
  )
}

/** A clean Q&A card: question prompt, clickable output chips, verified answer, and confidence check trigger. */
function RunCard({ run, open, activeDatasetId, activeStepId, loaded, checks, checkTimes, checking, busy, onSelect, onOpenStep, onEditSql, onOpenVerify, onCopy }: RunCardProps) {
  const { answer, checked, allOk } = runBadges(run, checks)
  const claims = answer?.claims ?? []
  const confidence = assessRunConfidence(run, claims, checks)
  const outputSteps = run.steps.filter(step =>
    step.tool !== 'reply'
    && step.tool !== 'note'
    && step.tool !== 'profile'
    && Boolean(step.datasetId && (loaded.has(step.datasetId) || step.historyId)),
  )
  const sqlStep = lastStep(run, step => Boolean(step.editableSql || step.sql || step.file))
  const fallbackNote = !answer ? lastStep(run, step => step.tool !== 'note' && Boolean(step.why))?.why : undefined
  const hasInspectableCheck = Boolean(claims.length > 0 || run.steps.some(step => step.fingerprint || step.source || step.sql || step.editableSql))
  const checkedAt = checked ? checkTimes[run.id] : undefined

  return (
    <li className={`tp-run ${open ? 'is-open' : ''}`}>
      <button type="button" className="tp-run-head" aria-expanded={open} onClick={onSelect}>
        <span className={`tp-run-prompt ${run.prompt ? '' : 'is-missing'}`}>{renderInline(runTitle(run))}</span>
        <span className="tp-studio-step-meta">
          <span>{clockTime(run.at)}</span>
          <span>{run.askedIn === 'studio' ? 'asked here' : run.askedIn === 'terminal' ? 'asked in terminal' : 'session step'}</span>
          {outputSteps.length > 0 && <span>{`${outputSteps.length} view${outputSteps.length === 1 ? '' : 's'}`}</span>}
          {checked && <span className={allOk ? 'tp-run-ok' : 'tp-run-warn'}>{allOk ? 'verified' : 'check failed'}</span>}
        </span>
      </button>

      {open && (
        <div className="tp-run-body">
          {answer
            ? <AnswerText step={answer} />
            : fallbackNote && <p className="tp-run-why">{renderInline(fallbackNote)}</p>}

          {outputSteps.length > 0 && (
            <div className="tp-run-outputs" aria-label="Outputs for this question">
              {outputSteps.map((step) => {
                const isActive = activeStepId
                  ? step.id === activeStepId
                  : Boolean(step.datasetId && step.datasetId === activeDatasetId)
                return (
                  <button
                    key={step.id}
                    type="button"
                    disabled={busy}
                    className={`tp-run-output-chip ${isActive ? 'is-active' : ''}`}
                    title={`Show ${step.datasetName ?? 'output'} in SQL, Chart and Data Frame`}
                    onClick={() => onOpenStep(step)}
                  >
                    <span className="tp-studio-tag">{outputKind(step)}</span>
                    <span className="tp-run-output-name">{step.datasetName ?? step.why ?? 'View'}</span>
                    {typeof step.rows === 'number' && (
                      <span className="tp-run-output-rows">{step.rows.toLocaleString()}</span>
                    )}
                    {step.editedAt && <span className="tp-run-badge-mini is-edited">edited</span>}
                    {step.actor === 'user' && <span className="tp-run-by">you</span>}
                  </button>
                )
              })}
            </div>
          )}

          <div className="tp-studio-actions">
            {sqlStep && (
              <button type="button" className="tp-studio-btn tp-studio-btn-ghost" onClick={() => onEditSql(sqlStep)}>
                Edit SQL
              </button>
            )}
            {hasInspectableCheck && (
              <button
                type="button"
                className={`tp-studio-btn tp-verify-trigger is-${confidence.tone}`}
                disabled={checking}
                onClick={onOpenVerify}
                title="Open Data Check & Confidence modal to inspect hard numbers, SQL fingerprints, and source verification"
              >
                {checking ? 'Checking…' : checkedAt ? (allOk ? '✓ Verified' : '! Check details') : confidence.shortLabel}
              </button>
            )}
            <button type="button" className="tp-studio-btn tp-studio-btn-ghost" onClick={onCopy}>Copy</button>
          </div>
        </div>
      )}
    </li>
  )
}

/** How to make the agent take messages live, with the command to copy when there is one. */
function AgentHintLine({ hint, notify }: { hint: NonNullable<StudioSnapshot['agent']['hint']>, notify: (message: string) => void }) {
  return (
    <span className="tp-studio-agent-tip">
      {hint.text}
      {hint.command && (
        <span className="tp-studio-agent-command">
          <code>{hint.command}</code>
          <button type="button" className="tp-studio-btn tp-studio-btn-ghost" onClick={() => void copyText(hint.command!, notify, 'Copied. Run it in your terminal.')}>Copy</button>
        </span>
      )}
    </span>
  )
}

function AgentStatus({ agent }: { agent: StudioSnapshot['agent'] }) {
  const name = agent.name ?? 'Your agent'
  const live = agent.live.length > 0
  return (
    <div className={`tp-studio-agent ${live ? 'is-live' : ''} ${agent.busy ? 'is-busy' : ''}`} title={live ? `Connected through ${agent.live.join(', ')}` : undefined}>
      <span className="tp-studio-agent-dot" aria-hidden="true" />
      <span>
        <strong>{name}</strong>
        {agent.busy ? ' is working…' : live ? ' · live: messages start a turn now' : ' · cannot take messages from the Studio'}
      </span>
    </div>
  )
}

interface NoteComposerProps {
  agent: StudioSnapshot['agent']
  aboutRun?: StudioRun
  attachment: NoteAttachment | null
  onAttachView?: () => void
  onClearAttachment: () => void
  onDetach: () => void
  notify: (message: string) => void
  focusKey: number
}

export function OfflineAgent({ agent, notify }: { agent: StudioSnapshot['agent'], notify: (message: string) => void }) {
  return (
    <div className="tp-studio-composer">
      <AgentStatus agent={agent} />
      <p className="tp-studio-offline">Ask follow-ups in your terminal. Copy on any question gives your agent its SQL and context.</p>
      {agent.hint && <AgentHintLine hint={agent.hint} notify={notify} />}
    </div>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024)
    return `${bytes} B`
  return bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function useDroppedFiles(notify: (message: string) => void) {
  const [files, setFiles] = useState<StudioFile[]>([])
  const [dragging, setDragging] = useState(false)
  const add = useCallback(async (list: FileList | File[]) => {
    for (const file of Array.from(list)) {
      try {
        const saved = await uploadToStudio(file)
        setFiles(prev => [...prev, saved])
      }
      catch (err) {
        notify(err instanceof Error ? err.message : String(err))
      }
    }
  }, [notify])
  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('Files'))
        return
      e.preventDefault()
      setDragging(true)
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: React.DragEvent) => {
      if (!e.dataTransfer.files.length)
        return
      e.preventDefault()
      setDragging(false)
      void add(e.dataTransfer.files)
    },
  }
  const remove = (id: string) => setFiles(prev => prev.filter(file => file.id !== id))
  return { files, dragging, dropProps, add, remove, clear: () => setFiles([]) }
}

export function NoteComposer({ agent, aboutRun, attachment, onAttachView, onClearAttachment, onDetach, notify, focusKey }: NoteComposerProps) {
  const [text, setText] = useState('')
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const dropped = useDroppedFiles(notify)

  useEffect(() => {
    if (focusKey > 0)
      inputRef.current?.focus()
  }, [focusKey])

  const aboutStep = aboutRun && lastStep(aboutRun, step => Boolean(step.datasetId))
  const send = async () => {
    if (!text.trim())
      return
    try {
      await postToStudio('/api/studio/note', { text, stepId: aboutStep?.id, attachment: attachment ?? undefined, fileIds: dropped.files.map(file => file.id) })
      setText('')
      dropped.clear()
      onDetach()
      onClearAttachment()
      notify(`Sent to ${agent.name ?? 'your agent'}`)
    }
    catch (err) {
      notify(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <div className={`tp-studio-composer ${dropped.dragging ? 'is-dropping' : ''}`} {...dropped.dropProps}>
      <AgentStatus agent={agent} />
      {aboutRun && (
        <div className="tp-studio-about">
          <span className="tp-studio-label">about</span>
          <span className="tp-studio-about-text">{runTitle(aboutRun)}</span>
          <button type="button" className="tp-studio-icon-btn" aria-label="Detach from question" onClick={onDetach}>×</button>
        </div>
      )}
      {attachment
        ? (
            <div className="tp-studio-about tp-studio-attachment">
              <span className="tp-studio-label">data</span>
              <span className="tp-studio-about-text" title={attachment.text}>{attachment.label}</span>
              <button type="button" className="tp-studio-icon-btn" aria-label="Remove attached data" onClick={onClearAttachment}>×</button>
            </div>
          )
        : onAttachView && (
          <button type="button" className="tp-studio-attach-btn" onClick={onAttachView}>
            + Attach the current view (or click a row or pivot cell)
          </button>
        )}
      {dropped.files.length > 0 && (
        <ul className="tp-studio-files" aria-label="Files to send">
          {dropped.files.map(file => (
            <li key={file.id} title={file.path}>
              <span className="tp-studio-label">{file.kind}</span>
              <span className="tp-studio-about-text">{file.name}</span>
              <span className="tp-studio-file-size">{formatBytes(file.bytes)}</span>
              <button type="button" className="tp-studio-icon-btn" aria-label={`Remove ${file.name}`} onClick={() => dropped.remove(file.id)}>×</button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={inputRef}
        className="tp-studio-note-input"
        placeholder="Ask the agent what to check, slice or try next. Drop files or paste images. Enter sends."
        value={text}
        rows={2}
        aria-label="Message for the agent"
        onChange={e => setText(e.target.value)}
        onPaste={(e) => {
          if (e.clipboardData.files.length === 0)
            return
          e.preventDefault()
          void dropped.add(e.clipboardData.files)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send()
          }
        }}
      />
      <div className="tp-studio-actions">
        <button type="button" className="tp-studio-btn tp-studio-btn-primary" disabled={!text.trim()} onClick={() => void send()}>
          {`Send to ${agent.name ?? 'agent'}`}
        </button>
      </div>
    </div>
  )
}

export function SessionsList({
  sessions,
  activeSessionId,
  liveSessionId,
  onSelect,
  onTogglePin,
}: {
  sessions: SessionSummary[]
  activeSessionId: string
  liveSessionId: string | null
  onSelect: (sessionId: string) => void
  onTogglePin: (sessionId: string, pinned: boolean) => void
}) {
  if (sessions.length === 0)
    return <p className="tp-studio-empty">Each conversation is saved locally in isolation. Pin important sessions to keep them forever.</p>
  return (
    <ul className="tp-studio-history">
      {sessions.map((session) => {
        const isCurrent = session.id === activeSessionId
        const isLive = session.id === liveSessionId
        return (
          <li key={session.id} className={`tp-session-row ${isCurrent ? 'is-current' : ''}`}>
            <button
              type="button"
              className="tp-studio-history-btn tp-session-btn"
              onClick={() => onSelect(session.id)}
              title={`Open isolated session ${session.id}`}
            >
              <span className="tp-studio-step-why">{session.title}</span>
              <span className="tp-studio-step-meta">
                {isLive && <span className="tp-studio-tag">LIVE</span>}
                {isCurrent && !isLive && <span className="tp-studio-tag">VIEWING</span>}
                <span>{`${session.turns} turn${session.turns === 1 ? '' : 's'}`}</span>
                <span>{`${session.outputs} view${session.outputs === 1 ? '' : 's'}`}</span>
                <span>{shortDate(session.updatedAt)}</span>
              </span>
            </button>
            <button
              type="button"
              className={`tp-session-pin-btn ${session.pinned ? 'is-pinned' : ''}`}
              aria-label={session.pinned ? `Unpin ${session.title}` : `Pin ${session.title} to keep forever`}
              title={session.pinned ? 'Pinned (kept forever) — click to unpin' : 'Pin session to keep forever (exempt from 30-day cleanup)'}
              onClick={() => onTogglePin(session.id, !session.pinned)}
            >
              {session.pinned ? '★' : '☆'}
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function HistoryList({ entries, enabled, onOpen }: { entries: HistoryEntry[], enabled: boolean, onOpen: (id: string) => void }) {
  if (!enabled)
    return <p className="tp-studio-empty">History is off (TINYPIVOT_HISTORY=0).</p>
  if (entries.length === 0)
    return <p className="tp-studio-empty">Every table the agent pulls is saved here for 30 days.</p>
  return (
    <ul className="tp-studio-history">
      {entries.map(entry => (
        <li key={entry.id}>
          <button type="button" className="tp-studio-history-btn" onClick={() => onOpen(entry.id)} title={entry.source}>
            <span className="tp-studio-step-why">{entry.name}</span>
            <span className="tp-studio-step-meta">
              <span className="tp-studio-tag">{entry.kind}</span>
              <span>{`${entry.rows.toLocaleString()} rows`}</span>
              <span>{shortDate(entry.createdAt)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function useFollowLatest(count: number) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const el = listRef.current
    if (el && pinned.current)
      el.scrollTop = el.scrollHeight
  }, [count])
  const onScroll = () => {
    const el = listRef.current
    if (el)
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }
  return { listRef, onScroll }
}

export function useChecks(notify: (message: string) => void, sessionId?: string) {
  const [checks, setChecks] = useState<Record<string, StepCheck[]>>({})
  const [checkTimes, setCheckTimes] = useState<Record<string, string>>({})
  const [checking, setChecking] = useState<string | null>(null)
  const check = useCallback(async (run: StudioRun) => {
    setChecking(run.id)
    try {
      for (const step of run.steps.filter(s => s.fingerprint || s.source)) {
        const result = await postToStudio<{ checks: StepCheck[] }>('/api/studio/verify', { stepId: step.id, sessionId })
        setChecks(prev => ({ ...prev, [step.id]: result.checks }))
      }
      setCheckTimes(prev => ({ ...prev, [run.id]: new Date().toISOString() }))
    }
    catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      notify(/not found/i.test(message) ? 'This Studio\'s server is from an older TinyPivot. Restart your agent to check answers.' : message)
    }
    finally {
      setChecking(null)
    }
  }, [notify, sessionId])
  return { checks, checkTimes, checking, check }
}

const DOCK_OPTIONS: Array<{ id: OuterAgentDock, label: string, icon: string }> = [
  { id: 'left', label: 'Dock Left', icon: '◧' },
  { id: 'right', label: 'Dock Right', icon: '◨' },
  { id: 'top', label: 'Dock Top', icon: '⬒' },
  { id: 'bottom', label: 'Dock Bottom', icon: '⬓' },
]

export function StudioPanel({
  snapshot,
  activeDatasetId,
  activeStepId,
  attachment,
  onAttachView,
  onClearAttachment,
  notify,
  busy,
  onOpenStep,
  onEditSql,
  onNewSql,
  onOpenHistory,
  onSelectSession,
  onTogglePinSession,
  agentSide,
  agentDock,
  onToggleAgentSide,
  onDockAgentOuter,
  draggableHeaderProps,
  collapsed = false,
  onToggleCollapse,
}: StudioPanelProps) {
  const [tab, setTab] = useState<'questions' | 'sessions' | 'history'>('questions')
  const runs = useMemo(() => groupRuns(snapshot.steps), [snapshot.steps])
  const [openId, setOpenId] = useState<string | null>(null)
  const [aboutId, setAboutId] = useState<string | null>(null)
  const [verifyRunId, setVerifyRunId] = useState<string | null>(null)
  const [dockMenuOpen, setDockMenuOpen] = useState(false)
  const [focusKey, setFocusKey] = useState(0)
  const { listRef, onScroll } = useFollowLatest(snapshot.steps.length)
  const { checks, checkTimes, checking, check } = useChecks(notify, snapshot.sessionId)

  const latestRunId = runs.at(-1)?.id ?? null
  const prevLatestRunIdRef = useRef<string | null>(latestRunId)
  const prevSessionIdRef = useRef<string>(snapshot.sessionId)

  // Always auto-open the newest/last question when a new run arrives or session changes.
  useEffect(() => {
    const sessionChanged = prevSessionIdRef.current !== snapshot.sessionId
    const latestChanged = prevLatestRunIdRef.current !== latestRunId
    if (sessionChanged || latestChanged) {
      prevSessionIdRef.current = snapshot.sessionId
      prevLatestRunIdRef.current = latestRunId
      setOpenId(null)
    }
  }, [latestRunId, snapshot.sessionId])

  const loaded = useMemo(() => new Set(snapshot.loadedIds), [snapshot.loadedIds])
  const isLiveSession = Boolean(snapshot.liveSessionId && snapshot.sessionId === snapshot.liveSessionId)
  const live = isLiveSession && snapshot.agent.live.length > 0
  const effectiveDock: AgentDock = agentDock ?? agentSide
  // Default to the last question in the chat unless the user explicitly opened or collapsed another card.
  const shownId = openId === null ? latestRunId ?? undefined : openId
  const aboutRun = runs.find(run => run.id === aboutId)
  const verifyRun = verifyRunId ? runs.find(run => run.id === verifyRunId) : undefined

  const dockIcon = effectiveDock === 'right'
    ? '◨'
    : effectiveDock === 'top'
      ? '⬒'
      : effectiveDock === 'bottom'
        ? '⬓'
        : effectiveDock === 'inline'
          ? '⊞'
          : '◧'

  return (
    <aside
      className={`tp-studio ${effectiveDock === 'inline' ? 'is-inline' : ''} ${collapsed ? 'is-collapsed' : ''}`}
      aria-label="Agent history"
    >
      <div className="tp-studio-head" {...draggableHeaderProps}>
        <div className="tp-studio-head-left">
          {draggableHeaderProps && (
            <span
              className="tp-ws-grip"
              title="Drag onto any pane edge (top, bottom, left, right) or outer window rail to rearrange Agent Chat"
              aria-hidden="true"
            >
              ⋮⋮
            </span>
          )}
          {effectiveDock === 'inline' && onToggleCollapse && (
            <button
              type="button"
              className="tp-ws-collapse-btn"
              aria-expanded={!collapsed}
              onClick={onToggleCollapse}
              title={collapsed ? 'Expand Agent pane' : 'Collapse Agent pane'}
            >
              <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
            </button>
          )}
          <div className="tp-studio-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'questions'}
              className={tab === 'questions' ? 'active' : ''}
              onClick={() => {
                setTab('questions')
                if (collapsed && onToggleCollapse)
                  onToggleCollapse()
              }}
            >
              Agent
              <span className="tp-studio-count">{runs.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'sessions'}
              className={tab === 'sessions' ? 'active' : ''}
              onClick={() => {
                setTab('sessions')
                if (collapsed && onToggleCollapse)
                  onToggleCollapse()
              }}
            >
              Sessions
              <span className="tp-studio-count">{snapshot.sessions.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'history'}
              className={tab === 'history' ? 'active' : ''}
              onClick={() => {
                setTab('history')
                if (collapsed && onToggleCollapse)
                  onToggleCollapse()
              }}
            >
              Pulls
              <span className="tp-studio-count">{snapshot.history.length}</span>
            </button>
          </div>
        </div>
        <div className="tp-studio-head-actions">
          {onDockAgentOuter
            ? (
                <div className="tp-mcp-theme-wrap">
                  <button
                    type="button"
                    className={`tp-ws-move-btn ${dockMenuOpen ? 'active' : ''}`}
                    aria-haspopup="menu"
                    aria-expanded={dockMenuOpen}
                    title="Arrange Agent Chat (Left, Right, Top, Bottom — or drag ⋮⋮ onto any pane)"
                    aria-label="Arrange Agent Chat position"
                    onClick={() => setDockMenuOpen(o => !o)}
                  >
                    {dockIcon}
                  </button>
                  {dockMenuOpen && (
                    <div className="tp-mcp-theme-popover tp-agent-dock-popover" role="menu" aria-label="Agent Chat dock position">
                      {DOCK_OPTIONS.map(opt => (
                        <button
                          key={opt.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={effectiveDock === opt.id}
                          className={`tp-mcp-theme-option ${effectiveDock === opt.id ? 'active' : ''}`}
                          onClick={() => {
                            setDockMenuOpen(false)
                            onDockAgentOuter(opt.id)
                          }}
                        >
                          <span className="tp-agent-dock-opt-icon" aria-hidden="true">{opt.icon}</span>
                          <span className="tp-mcp-theme-opt-label">{opt.label}</span>
                        </button>
                      ))}
                      <div className="tp-agent-dock-tip">Drag ⋮⋮ onto SQL, Chart, or Data to dock inline</div>
                    </div>
                  )}
                </div>
              )
            : (
                <button
                  type="button"
                  className="tp-ws-move-btn"
                  title={agentSide === 'left' ? 'Dock Agent pane on the right' : 'Dock Agent pane on the left'}
                  aria-label={agentSide === 'left' ? 'Dock Agent pane on the right' : 'Dock Agent pane on the left'}
                  onClick={onToggleAgentSide}
                >
                  ⇄
                </button>
              )}
          <button type="button" className="tp-studio-btn" onClick={onNewSql}>New SQL</button>
        </div>
      </div>

      {!collapsed && (
        <>
          <div className="tp-studio-body" ref={listRef} onScroll={onScroll}>
            {tab === 'sessions'
              ? (
                  <SessionsList
                    sessions={snapshot.sessions}
                    activeSessionId={snapshot.sessionId}
                    liveSessionId={snapshot.liveSessionId}
                    onSelect={(sid) => {
                      onSelectSession(sid)
                      setTab('questions')
                    }}
                    onTogglePin={onTogglePinSession}
                  />
                )
              : tab === 'history'
                ? (
                    <HistoryList
                      entries={snapshot.history}
                      enabled={snapshot.historyEnabled}
                      onOpen={onOpenHistory}
                    />
                  )
                : runs.length === 0
                  ? <p className="tp-studio-empty">Each question you ask your agent and its verified answer appear here. SQL, charts and data frames stay synced alongside.</p>
                  : (
                      <ol className="tp-runs">
                        {runs.map(run => (
                          <RunCard
                            key={run.id}
                            run={run}
                            open={run.id === shownId}
                            activeDatasetId={activeDatasetId}
                            activeStepId={activeStepId}
                            loaded={loaded}
                            checks={checks}
                            checkTimes={checkTimes}
                            checking={checking === run.id}
                            busy={busy}
                            onSelect={() => {
                              const willOpen = run.id !== shownId
                              setOpenId(willOpen ? run.id : '')
                              if (willOpen) {
                                const latestView = lastStep(run, s => Boolean(s.datasetId && (loaded.has(s.datasetId) || s.historyId) && s.tool !== 'reply' && s.tool !== 'note' && s.tool !== 'profile'))
                                if (latestView)
                                  onOpenStep(latestView)
                              }
                            }}
                            onOpenStep={onOpenStep}
                            onEditSql={onEditSql}
                            onOpenVerify={() => setVerifyRunId(run.id)}
                            onCopy={() => {
                              if (live) {
                                setAboutId(run.id)
                                setFocusKey(k => k + 1)
                              }
                              void copyText(buildPrompt('', run), notify, 'Copied. Paste it into your agent.')
                            }}
                          />
                        ))}
                      </ol>
                    )}
          </div>

          {!isLiveSession
            ? (
                <div className="tp-studio-composer">
                  <p className="tp-studio-offline">
                    Viewing isolated saved session
                    {' '}
                    <code>{snapshot.sessionId}</code>
                    . SQL edits stay inside this session and never bleed into other sessions.
                  </p>
                  {snapshot.liveSessionId && (
                    <div className="tp-studio-actions">
                      <button type="button" className="tp-studio-btn tp-studio-btn-primary" onClick={() => onSelectSession(snapshot.liveSessionId!)}>
                        Return to live session
                      </button>
                    </div>
                  )}
                </div>
              )
            : live
              ? (
                  <NoteComposer
                    agent={snapshot.agent}
                    aboutRun={aboutRun}
                    attachment={attachment}
                    onAttachView={onAttachView}
                    onClearAttachment={onClearAttachment}
                    onDetach={() => setAboutId(null)}
                    notify={notify}
                    focusKey={focusKey}
                  />
                )
              : <OfflineAgent agent={snapshot.agent} notify={notify} />}
        </>
      )}

      {verifyRun && (
        <VerificationModal
          run={verifyRun}
          checks={checks}
          checkTime={checkTimes[verifyRun.id]}
          checking={checking === verifyRun.id}
          onRunCheck={() => void check(verifyRun)}
          onEditSql={onEditSql}
          onClose={() => setVerifyRunId(null)}
        />
      )}
    </aside>
  )
}
