import type {
  SocialAspectPreset,
  SocialBackdropId,
  SocialCardOptions,
  SocialCardSource,
  SocialCardSurface,
  SocialChromeStyle,
  SocialPaddingPreset,
} from './socialCard'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  buildLinkedInShareUrl,
  buildThreadsShareUrl,
  buildXShareUrl,
  canUseNativeFileShare,
  copySocialCardToClipboard,
  downloadSocialCardPng,
  renderSocialCardToCanvas,
  shareSocialCardNative,
  SOCIAL_BACKDROPS,
} from './socialCard'

const SOCIAL_LINKS_STORAGE_KEY = 'tinypivot.share.socialLinks'

function loadSocialLinksPref(): boolean {
  try {
    return window.localStorage.getItem(SOCIAL_LINKS_STORAGE_KEY) === '1'
  }
  catch {
    return false
  }
}

export interface ShareCardModalProps {
  source: SocialCardSource
  isPro: boolean
  onClose: () => void
  onNotify: (message: string) => void
}

const CHROME_OPTIONS: Array<{ id: SocialChromeStyle, label: string }> = [
  { id: 'macos', label: 'Window' },
  { id: 'editorial', label: 'Editorial' },
  { id: 'none', label: 'Minimal' },
]

const ASPECT_OPTIONS: Array<{ id: SocialAspectPreset, label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'wide', label: '16:9 X / LinkedIn' },
  { id: 'portrait', label: '4:5 Mobile' },
  { id: 'square', label: '1:1 Square' },
]

const PADDING_OPTIONS: Array<{ id: SocialPaddingPreset, label: string }> = [
  { id: 'compact', label: 'S' },
  { id: 'balanced', label: 'M' },
  { id: 'generous', label: 'L' },
]

const SURFACE_OPTIONS: Array<{ id: SocialCardSurface, label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'light', label: 'Light' },
  { id: 'paper', label: 'Paper' },
  { id: 'dark', label: 'Dark' },
]

export function ShareCardModal({ source, isPro, onClose, onNotify }: ShareCardModalProps) {
  const [options, setOptions] = useState<SocialCardOptions>(() => ({
    backdrop: source.kind === 'table' ? 'linen' : 'slate',
    chrome: 'macos',
    aspect: 'auto',
    padding: 'balanced',
    surface: 'auto',
    title: source.defaultTitle,
    subtitle: source.defaultSubtitle,
    kicker: source.defaultKicker,
    footer: source.defaultFooter,
    windowLabel: source.windowLabel,
    showBadge: true,
    highlightPeaks: true,
  }))

  const [previewUrl, setPreviewUrl] = useState<string>('')
  const [dimensions, setDimensions] = useState<{ w: number, h: number } | null>(null)
  const [rendering, setRendering] = useState<boolean>(true)
  const [copyState, setCopyState] = useState<'idle' | 'copied'>('idle')
  const [showSocialLinks, setShowSocialLinks] = useState<boolean>(loadSocialLinksPref)
  const [nativeShareAvailable] = useState<boolean>(() => canUseNativeFileShare())
  const [error, setError] = useState<string | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  const toggleSocialLinks = useCallback((checked: boolean) => {
    setShowSocialLinks(checked)
    try {
      window.localStorage.setItem(SOCIAL_LINKS_STORAGE_KEY, checked ? '1' : '0')
    }
    catch {}
  }, [])

  const update = useCallback(<K extends keyof SocialCardOptions>(key: K, value: SocialCardOptions[K]) => {
    setOptions(prev => ({ ...prev, [key]: value }))
  }, [])

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      setRendering(true)
      setError(null)
      void renderSocialCardToCanvas(source, { ...options, showBadge: isPro ? options.showBadge : true }, 2)
        .then((canvas) => {
          if (cancelled)
            return
          canvasRef.current = canvas
          setDimensions({ w: canvas.width, h: canvas.height })
          setPreviewUrl(canvas.toDataURL('image/png'))
          setRendering(false)
        })
        .catch((err) => {
          if (cancelled)
            return
          setError(err instanceof Error ? err.message : 'Could not render preview.')
          setRendering(false)
        })
    }, 80)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [source, options, isPro])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape')
        onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const handleNativeShare = useCallback(async () => {
    if (!canvasRef.current)
      return
    try {
      await shareSocialCardNative(canvasRef.current, options.title || source.defaultTitle, options.subtitle)
    }
    catch (err) {
      // User cancelling the native share sheet throws AbortError; ignore it.
      if (err instanceof DOMException && err.name === 'AbortError')
        return
      onNotify(err instanceof Error ? err.message : 'Native share unavailable — use Download PNG')
    }
  }, [onNotify, options.subtitle, options.title, source.defaultTitle])

  const handleCopy = useCallback(async () => {
    if (!canvasRef.current)
      return
    try {
      await copySocialCardToClipboard(canvasRef.current)
      setCopyState('copied')
      onNotify('Social card copied — paste anywhere with ⌘V')
      window.setTimeout(setCopyState, 1800, 'idle')
    }
    catch (err) {
      onNotify(err instanceof Error ? err.message : 'Copy blocked — try Download PNG')
    }
  }, [onNotify])

  const handleDownload = useCallback(() => {
    if (!canvasRef.current)
      return
    const filename = downloadSocialCardPng(canvasRef.current, options.title || source.defaultTitle)
    onNotify(`Saved ${filename}`)
  }, [onNotify, options.title, source.defaultTitle])

  const handleShareSocial = useCallback(async (platform: 'x' | 'threads' | 'linkedin') => {
    const label = platform === 'x' ? 'X' : platform === 'threads' ? 'Threads' : 'LinkedIn'
    if (canvasRef.current) {
      try {
        await copySocialCardToClipboard(canvasRef.current)
        onNotify(`Card copied — paste with ⌘V into your ${label} post`)
      }
      catch {
        downloadSocialCardPng(canvasRef.current, options.title || source.defaultTitle)
        onNotify(`Saved PNG — attach it to your ${label} post`)
      }
    }
    const url = platform === 'x'
      ? buildXShareUrl(options.title, options.subtitle)
      : platform === 'threads'
        ? buildThreadsShareUrl(options.title, options.subtitle)
        : buildLinkedInShareUrl(options.title, options.subtitle)
    window.open(url, '_blank', 'noopener,noreferrer')
  }, [onNotify, options.subtitle, options.title, source.defaultTitle])

  return (
    <div
      className="tp-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Share as Social Card"
      onClick={(e) => {
        if (e.target === e.currentTarget)
          onClose()
      }}
    >
      <div className="tp-share-modal">
        <header className="tp-modal-head">
          <div className="tp-modal-head-copy">
            <h2 className="tp-modal-title">Share Social Card</h2>
            <p className="tp-modal-sub">
              2× Retina PNG framed for X, LinkedIn, Slack &amp; Reddit
              {dimensions ? ` · ${dimensions.w} × ${dimensions.h} px` : ''}
            </p>
          </div>
          <button type="button" className="tp-mcp-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>

        <div className="tp-share-body">
          <div className="tp-share-stage">
            {error
              ? <div className="tp-share-error">{error}</div>
              : previewUrl
                ? (
                    <img
                      src={previewUrl}
                      alt={options.title || 'TinyPivot share card preview'}
                      className={`tp-share-preview-img ${rendering ? 'is-updating' : ''}`}
                    />
                  )
                : <div className="tp-share-loading">Rendering 2× card…</div>}
          </div>

          <aside className="tp-share-controls" aria-label="Card styling controls">
            <div className="tp-share-field">
              <span className="tp-share-label">Backdrop</span>
              <div className="tp-share-swatches">
                {SOCIAL_BACKDROPS.map(preset => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`tp-share-swatch ${options.backdrop === preset.id ? 'is-active' : ''}`}
                    style={{ background: preset.swatchCss }}
                    title={preset.label}
                    aria-label={preset.label}
                    aria-pressed={options.backdrop === preset.id}
                    onClick={() => update('backdrop', preset.id as SocialBackdropId)}
                  />
                ))}
              </div>
            </div>

            <div className="tp-share-row-2">
              <div className="tp-share-field">
                <span className="tp-share-label">Frame</span>
                <div className="tp-share-pills">
                  {CHROME_OPTIONS.map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`tp-share-pill ${options.chrome === opt.id ? 'is-active' : ''}`}
                      onClick={() => update('chrome', opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="tp-share-field">
                <span className="tp-share-label">Padding</span>
                <div className="tp-share-pills">
                  {PADDING_OPTIONS.map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`tp-share-pill ${options.padding === opt.id ? 'is-active' : ''}`}
                      onClick={() => update('padding', opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="tp-share-field">
              <span className="tp-share-label">Aspect</span>
              <div className="tp-share-pills">
                {ASPECT_OPTIONS.map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`tp-share-pill ${options.aspect === opt.id ? 'is-active' : ''}`}
                    onClick={() => update('aspect', opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {source.kind === 'table' && (
              <div className="tp-share-field">
                <span className="tp-share-label">Card Surface</span>
                <div className="tp-share-pills">
                  {SURFACE_OPTIONS.map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`tp-share-pill ${options.surface === opt.id ? 'is-active' : ''}`}
                      onClick={() => update('surface', opt.id)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <label className="tp-share-field">
              <span className="tp-share-label">Headline</span>
              <input
                type="text"
                className="tp-share-input"
                value={options.title}
                placeholder="Add a sharp takeaway headline…"
                onChange={e => update('title', e.target.value)}
              />
            </label>

            <label className="tp-share-field">
              <span className="tp-share-label">Subtitle</span>
              <input
                type="text"
                className="tp-share-input"
                value={options.subtitle}
                placeholder="Context, benchmark delta, or key stat…"
                onChange={e => update('subtitle', e.target.value)}
              />
            </label>

            <label className="tp-share-field">
              <span className="tp-share-label">Source line</span>
              <input
                type="text"
                className="tp-share-input"
                value={options.footer}
                placeholder="Dataset or source note…"
                onChange={e => update('footer', e.target.value)}
              />
            </label>

            <div className="tp-share-checks">
              {source.kind === 'table' && (
                <label className="tp-share-check">
                  <input
                    type="checkbox"
                    checked={options.highlightPeaks}
                    onChange={e => update('highlightPeaks', e.target.checked)}
                  />
                  <span>Highlight top values per column</span>
                </label>
              )}
              <label className="tp-share-check">
                <input
                  type="checkbox"
                  checked={isPro ? options.showBadge : true}
                  disabled={!isPro}
                  onChange={e => update('showBadge', e.target.checked)}
                />
                <span>
                  TinyPivot badge
                  {!isPro && <em className="tp-share-pro-hint"> (Pro hides)</em>}
                </span>
              </label>
              <label className="tp-share-check">
                <input
                  type="checkbox"
                  checked={showSocialLinks}
                  onChange={e => toggleSocialLinks(e.target.checked)}
                />
                <span>Social post shortcuts (X, Threads, LinkedIn)</span>
              </label>
            </div>
          </aside>
        </div>

        <footer className="tp-share-foot">
          {showSocialLinks && (
            <div className="tp-share-social-links" aria-label="Post to social media">
              <span className="tp-share-social-label">Post:</span>
              <button
                type="button"
                className="tp-share-ghost-link"
                disabled={rendering || !previewUrl}
                title="Copies card image and opens X composer"
                onClick={() => void handleShareSocial('x')}
              >
                X ↗
              </button>
              <button
                type="button"
                className="tp-share-ghost-link"
                disabled={rendering || !previewUrl}
                title="Copies card image and opens Threads composer"
                onClick={() => void handleShareSocial('threads')}
              >
                Threads ↗
              </button>
              <button
                type="button"
                className="tp-share-ghost-link"
                disabled={rendering || !previewUrl}
                title="Copies card image and opens LinkedIn composer"
                onClick={() => void handleShareSocial('linkedin')}
              >
                LinkedIn ↗
              </button>
            </div>
          )}
          <div className="tp-share-foot-actions">
            {nativeShareAvailable && (
              <button
                type="button"
                className="tp-mcp-btn tp-share-btn-primary"
                disabled={rendering || !previewUrl}
                onClick={() => void handleNativeShare()}
              >
                Share…
              </button>
            )}
            <button
              type="button"
              className={`tp-mcp-btn ${nativeShareAvailable ? '' : 'tp-share-btn-primary'}`}
              disabled={rendering || !previewUrl}
              onClick={() => void handleCopy()}
            >
              {copyState === 'copied' ? '✓ Copied PNG' : 'Copy Image'}
            </button>
            <button
              type="button"
              className="tp-mcp-btn"
              disabled={rendering || !previewUrl}
              onClick={handleDownload}
            >
              Download PNG (2×)
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
