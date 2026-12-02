import React, { useCallback, useEffect, useState } from 'react'

/**
 * The bar between the Studio's questions and the grid: drag it (or focus it and use the arrow
 * keys) to give either side more room; double-click puts it back. The width is remembered on this
 * machine, so the Studio opens the way the user left it.
 */

const STORAGE_KEY = 'tinypivot-studio-width'
export const MIN_STUDIO_WIDTH = 260
/** The grid always keeps at least this much room. */
const MIN_GRID_WIDTH = 360
const KEY_STEP = 24

/** A width that leaves both sides usable in a window this wide. */
export function clampStudioWidth(width: number, windowWidth: number): number {
  return Math.round(Math.max(MIN_STUDIO_WIDTH, Math.min(width, windowWidth - MIN_GRID_WIDTH)))
}

function savedWidth(): number | null {
  try {
    const value = Number(window.localStorage.getItem(STORAGE_KEY))
    return Number.isFinite(value) && value > 0 ? value : null
  }
  catch {
    return null
  }
}

/** The Studio's width in pixels, or null for the default that follows the window. */
export function useStudioWidth(): [number | null, (width: number | null) => void] {
  const [width, setWidth] = useState<number | null>(() => savedWidth())
  const update = useCallback((next: number | null) => {
    setWidth(next)
    try {
      if (next === null)
        window.localStorage.removeItem(STORAGE_KEY)
      else
        window.localStorage.setItem(STORAGE_KEY, String(next))
    }
    catch {}
  }, [])
  return [width, update]
}

interface StudioResizerProps {
  /** Which edge of the window the Studio panel is docked on. */
  side?: 'left' | 'right' | 'top' | 'bottom'
  /** The Studio's current width (for left/right) or height (for top/bottom) in pixels, as laid out. */
  current: () => number
  /** Container rect helper for top/bottom resizing (optional, falls back to window height). */
  containerRect?: () => DOMRect | null
  onResize: (size: number | null) => void
}

const MIN_STUDIO_HEIGHT = 140
const MIN_GRID_HEIGHT = 220

export function clampStudioHeight(height: number, containerHeight: number): number {
  return Math.round(Math.max(MIN_STUDIO_HEIGHT, Math.min(height, Math.max(MIN_STUDIO_HEIGHT, containerHeight - MIN_GRID_HEIGHT))))
}

export function StudioResizer({ side = 'left', current, containerRect, onResize }: StudioResizerProps) {
  const [dragging, setDragging] = useState(false)
  const isHorizontal = side === 'top' || side === 'bottom'

  useEffect(() => {
    if (!dragging)
      return
    const move = (event: PointerEvent) => {
      if (isHorizontal) {
        const rect = containerRect?.()
        const top = rect?.top ?? 0
        const bottom = rect?.bottom ?? window.innerHeight
        const total = rect?.height ?? window.innerHeight
        const rawHeight = side === 'bottom' ? bottom - event.clientY : event.clientY - top
        onResize(clampStudioHeight(rawHeight, total))
      }
      else {
        const rawWidth = side === 'right' ? window.innerWidth - event.clientX : event.clientX
        onResize(clampStudioWidth(rawWidth, window.innerWidth))
      }
    }
    const stop = () => setDragging(false)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    document.body.classList.add(isHorizontal ? 'tp-resizing-row' : 'tp-resizing')
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      document.body.classList.remove(isHorizontal ? 'tp-resizing-row' : 'tp-resizing')
    }
  }, [containerRect, dragging, isHorizontal, onResize, side])

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (isHorizontal) {
      const dir = side === 'bottom' ? -1 : 1
      const step = event.key === 'ArrowUp' ? -KEY_STEP * dir : event.key === 'ArrowDown' ? KEY_STEP * dir : 0
      if (!step)
        return
      event.preventDefault()
      const total = containerRect?.()?.height ?? window.innerHeight
      onResize(clampStudioHeight(current() + step, total))
      return
    }
    const dir = side === 'right' ? -1 : 1
    const step = event.key === 'ArrowLeft' ? -KEY_STEP * dir : event.key === 'ArrowRight' ? KEY_STEP * dir : 0
    if (!step)
      return
    event.preventDefault()
    onResize(clampStudioWidth(current() + step, window.innerWidth))
  }

  return (
    <div
      className={`tp-studio-resizer ${isHorizontal ? 'is-horizontal' : ''} ${dragging ? 'is-dragging' : ''}`}
      role="separator"
      aria-orientation={isHorizontal ? 'horizontal' : 'vertical'}
      aria-label="Resize the Agent pane"
      aria-valuenow={Math.round(current())}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      onPointerDown={(event) => {
        event.preventDefault()
        setDragging(true)
      }}
      onDoubleClick={() => onResize(null)}
      onKeyDown={onKeyDown}
    />
  )
}
