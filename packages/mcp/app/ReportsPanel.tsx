import type { ReportChange, ReportFile, ReportRunView, ReportSummary, StudioSnapshot } from '../src/studio-protocol'
import React, { useEffect, useRef, useState } from 'react'
import { postToStudio, uploadToStudio } from './companionApi'

const DATA_FILES = '.csv,.tsv,.parquet,.json,.jsonl,.ndjson,.xlsx'

const errorText = (err: unknown) => err instanceof Error ? err.message : String(err)
const fileNames = (files: ReportFile[] = []) => files.map(file => file.name).join(', ')
const shortDate = (at: string) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

interface ReportsMenuProps {
  snapshot: StudioSnapshot
  tier: string
  onOpenSession: (sessionId: string) => void
  onUpgrade: () => void
  notify: (message: string) => void
}

/** The Reports button and its panel: save this analysis, or run a saved one on a new file. */
export function ReportsMenu({ snapshot, tier, onOpenSession, onUpgrade, notify }: ReportsMenuProps) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open)
      return
    const onPointer = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node))
        setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape')
        setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const { reports } = snapshot
  const openSession = (sessionId: string) => {
    setOpen(false)
    onOpenSession(sessionId)
  }
  return (
    <div className="tp-reports-wrap" ref={wrap}>
      <button
        type="button"
        className={`tp-mcp-btn ${open ? 'active' : ''}`}
        aria-expanded={open}
        title="Save this analysis and run it again on a new file"
        onClick={() => setOpen(prev => !prev)}
      >
        Reports
        {reports.length > 0 && ` ${reports.length}`}
      </button>
      {open && (
        <div className="tp-reports-panel" role="dialog" aria-label="Saved reports">
          {reports.map(report => (
            <ReportRow key={report.id} report={report} snapshot={snapshot} onOpenSession={openSession} notify={notify} />
          ))}
          {!snapshot.reportRun && snapshot.reportable.length > 0 && (
            <SaveReport key={snapshot.sessionId} snapshot={snapshot} tier={tier} onUpgrade={onUpgrade} notify={notify} />
          )}
          {reports.length === 0 && snapshot.reportable.length === 0 && (
            <p className="tp-reports-hint">Load a file or run a query first. Then save it here, and next month drop in the new file to see what changed.</p>
          )}
        </div>
      )}
    </div>
  )
}

function ReportRow({ report, snapshot, onOpenSession, notify }: { report: ReportSummary, snapshot: StudioSnapshot, onOpenSession: (sessionId: string) => void, notify: (message: string) => void }) {
  const [running, setRunning] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const readsFiles = report.files.length > 0

  const run = async (files: File[]) => {
    setRunning(true)
    setError('')
    try {
      const uploads = await Promise.all(files.map(uploadToStudio))
      const { sessionId } = await postToStudio<{ sessionId: string }>('/api/studio/report/run', {
        sessionId: snapshot.sessionId,
        reportId: report.id,
        fileIds: uploads.map(file => file.id),
      })
      onOpenSession(sessionId)
    }
    catch (err) {
      setError(errorText(err))
      setRunning(false)
    }
  }
  const remove = async () => {
    try {
      await postToStudio('/api/studio/report/delete', { sessionId: snapshot.sessionId, reportId: report.id })
      notify('Report deleted')
    }
    catch (err) {
      setError(errorText(err))
    }
  }
  const meta = [
    `${report.outputs} ${report.outputs === 1 ? 'result' : 'results'}`,
    `last run ${shortDate(report.lastRunAt)}`,
    ...(readsFiles ? [fileNames(report.files)] : []),
  ].join(' · ')

  return (
    <section
      className={`tp-report-row ${dragging ? 'is-dragging' : ''}`}
      onDragOver={(e) => {
        if (!readsFiles || !e.dataTransfer.types.includes('Files'))
          return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        if (!readsFiles)
          return
        e.preventDefault()
        // The page around this takes dropped files as attachments for the agent.
        e.stopPropagation()
        setDragging(false)
        if (!running && e.dataTransfer.files.length)
          void run(Array.from(e.dataTransfer.files))
      }}
    >
      <button type="button" className="tp-report-name" title="Open the last run" onClick={() => onOpenSession(report.lastSessionId)}>{report.name}</button>
      <div className="tp-report-meta">{meta}</div>
      <div className="tp-report-actions">
        {readsFiles && (
          <button type="button" className="tp-mcp-btn tp-mcp-btn-primary" disabled={running} onClick={() => picker.current?.click()}>
            {running ? 'Running…' : `Run with new ${report.files.length === 1 ? 'file' : 'files'}`}
          </button>
        )}
        <button type="button" className={`tp-mcp-btn ${readsFiles ? '' : 'tp-mcp-btn-primary'}`} disabled={running} onClick={() => void run([])}>
          {running && !readsFiles ? 'Running…' : 'Run again'}
        </button>
        <button
          type="button"
          className="tp-mcp-btn tp-report-delete"
          disabled={running}
          onBlur={() => setConfirming(false)}
          onClick={() => confirming ? void remove() : setConfirming(true)}
        >
          {confirming ? 'Delete for good?' : 'Delete'}
        </button>
        <input
          ref={picker}
          type="file"
          hidden
          accept={DATA_FILES}
          multiple={report.files.length > 1}
          aria-label={`New file for ${report.name}`}
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            if (files.length)
              void run(files)
          }}
        />
      </div>
      {error && <p className="tp-reports-error" role="alert">{error}</p>}
    </section>
  )
}

function SaveReport({ snapshot, tier, onUpgrade, notify }: { snapshot: StudioSnapshot, tier: string, onUpgrade: () => void, notify: (message: string) => void }) {
  const [name, setName] = useState('')
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const datasets = snapshot.reportable.map(output => output.datasetId).filter(id => !skipped.has(id))

  const toggle = (id: string) => setSkipped((prev) => {
    const next = new Set(prev)
    if (!next.delete(id))
      next.add(id)
    return next
  })
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError('')
    try {
      await postToStudio('/api/studio/report/save', { sessionId: snapshot.sessionId, name, datasets })
      setName('')
      notify('Report saved')
    }
    catch (err) {
      setError(errorText(err))
    }
    finally {
      setSaving(false)
    }
  }

  return (
    <form className="tp-report-save" onSubmit={e => void save(e)}>
      <strong>Save this analysis</strong>
      <p className="tp-reports-hint">Next time, drop in the new file. The same results rebuild and you see what changed.</p>
      <input className="tp-report-input" value={name} maxLength={120} placeholder="Monthly sales" aria-label="Report name" onChange={e => setName(e.target.value)} />
      {snapshot.reportable.length > 1 && snapshot.reportable.map(output => (
        <label key={output.datasetId} className="tp-report-pick">
          <input type="checkbox" checked={!skipped.has(output.datasetId)} onChange={() => toggle(output.datasetId)} />
          <span>{output.name}</span>
          <small>{output.view}</small>
        </label>
      ))}
      <div className="tp-report-actions">
        <button type="submit" className="tp-mcp-btn tp-mcp-btn-primary" disabled={saving || !name.trim() || datasets.length === 0}>
          {saving ? 'Saving…' : 'Save report'}
        </button>
        {error && tier === 'free' && snapshot.reports.length > 0 && (
          <button type="button" className="tp-mcp-btn tp-mcp-btn-pro" onClick={onUpgrade}>Upgrade to Pro</button>
        )}
      </div>
      {error && <p className="tp-reports-error" role="alert">{error}</p>}
    </form>
  )
}

const MARKS: Record<string, string> = { up: '▲', down: '▼' }

function Change({ change }: { change: ReportChange }) {
  return (
    <li className={`tp-change is-${change.status}`}>
      <span className={`tp-change-mark ${change.direction ? `is-${change.direction}` : ''}`} aria-hidden="true">{change.direction ? MARKS[change.direction] : '•'}</span>
      <div>
        <div className="tp-change-name">{change.name}</div>
        <div className="tp-change-headline">{change.headline}</div>
        {change.details.map(detail => <div key={detail} className="tp-change-detail">{detail}</div>)}
      </div>
    </li>
  )
}

/** The top of a report run: what moved since the run before it, and what to check. */
export function ReportRunStrip({ run, onClose }: { run: ReportRunView, onClose?: () => void }) {
  const against = fileNames(run.comparedFiles) || (run.comparedAt ? shortDate(run.comparedAt) : '')
  return (
    <section className="tp-run-strip" aria-label="What changed">
      <header className="tp-report-head">
        <div>
          <h2>{run.name}</h2>
          <div className="tp-report-meta">{[fileNames(run.files), against && `compared with ${against}`].filter(Boolean).join(' · ')}</div>
        </div>
        {onClose && <button type="button" className="tp-mcp-btn" onClick={onClose}>Back to live session</button>}
      </header>
      <ul className="tp-changes">
        {run.changes.map(change => <Change key={change.datasetId} change={change} />)}
      </ul>
      {run.warnings.length > 0 && (
        <details className="tp-run-warnings" open={run.warnings.length < 3}>
          <summary>{run.warnings.length === 1 ? '1 thing to check' : `${run.warnings.length} things to check`}</summary>
          <ul>{run.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
        </details>
      )}
    </section>
  )
}
