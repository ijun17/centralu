import { useCallback, useEffect, useRef, useState } from 'react'

export function ResizeHandle({
  side,
  onResize,
  onReset,
  testId,
  min,
  max,
  onDraggingChange,
}: {
  side: 'left' | 'right' | 'top'
  onResize: (width: number) => void
  onReset: () => void
  testId: string
  min: number
  max: number
  onDraggingChange?: (dragging: boolean) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [dragging, setDragging] = useState(false)
  const [now, setNow] = useState<number | null>(null)
  const sizeOf = useCallback(() => {
    const rect = ref.current?.parentElement?.getBoundingClientRect()
    return rect ? Math.round(side === 'top' ? rect.height : rect.width) : null
  }, [side])

  const draggingRef = useRef(false)
  draggingRef.current = dragging
  const onDraggingChangeRef = useRef(onDraggingChange)
  onDraggingChangeRef.current = onDraggingChange
  useEffect(
    () => () => {
      if (draggingRef.current) onDraggingChangeRef.current?.(false)
    },
    [],
  )

  useEffect(() => {
    if (!dragging) return
    const pane = ref.current?.parentElement
    if (!pane) return

    const onMove = (e: MouseEvent) => {
      const rect = pane.getBoundingClientRect()
      onResize(
        side === 'left' ? rect.right - e.clientX
        : side === 'right' ? e.clientX - rect.left
        : rect.bottom - e.clientY,
      )
    }
    const onUp = () => {
      setDragging(false)
      onDraggingChange?.(false)
      setNow(sizeOf())
    }

    document.body.style.cursor = side === 'top' ? 'row-resize' : 'col-resize'
    document.body.style.userSelect = 'none'
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    window.addEventListener('blur', onUp)
    return () => {
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      window.removeEventListener('blur', onUp)
    }
  }, [dragging, onResize, side, onDraggingChange, sizeOf])

  return (
    <div
      ref={ref}
      className={`absolute z-10 transition-colors ${
        side === 'top'
          ? 'left-0 top-0 h-1 w-full cursor-row-resize'
          : `top-0 h-full w-1 cursor-col-resize ${side === 'left' ? 'left-0' : 'right-0'}`
      } ${dragging ? 'bg-surface-hover' : 'hover:bg-surface-hover/60'}`}
      onMouseDown={(e) => {
        if (e.button !== 0 || e.ctrlKey) return
        e.preventDefault()
        setDragging(true)
        onDraggingChange?.(true)
      }}
      onDoubleClick={onReset}
      onFocus={() => setNow(sizeOf())}
      onKeyDown={(e) => {
        const current = sizeOf()
        if (current === null) return
        const next = keyResize(e, side, current, min, max)
        if (next === null) return
        e.preventDefault()
        onResize(next)
        requestAnimationFrame(() => setNow(sizeOf()))
      }}
      tabIndex={0}
      data-testid={testId}
      role="separator"
      aria-orientation={side === 'top' ? 'horizontal' : 'vertical'}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-valuenow={now ?? undefined}
      aria-label={side === 'top' ? 'Resize height' : 'Resize width'}
      title={side === 'top' ? 'Drag to resize height · double-click to reset' : 'Drag to resize width · double-click to reset'}
    />
  )
}

export const KEY_STEP = 16

export function keyResize(
  e: { key: string; shiftKey: boolean; altKey?: boolean; metaKey?: boolean; ctrlKey?: boolean },
  side: 'left' | 'right' | 'top',
  current: number,
  min: number,
  max: number,
): number | null {
  if (e.altKey || e.metaKey || e.ctrlKey) return null
  const clamp = (v: number) => Math.min(max, Math.max(min, v))
  if (e.key === 'Home') return clamp(min)
  if (e.key === 'End') return clamp(max)
  const grow = side === 'right' ? 'ArrowRight' : side === 'left' ? 'ArrowLeft' : 'ArrowUp'
  const shrink = side === 'right' ? 'ArrowLeft' : side === 'left' ? 'ArrowRight' : 'ArrowDown'
  const step = e.shiftKey ? KEY_STEP * 4 : KEY_STEP
  if (e.key === grow) return clamp(current + step)
  if (e.key === shrink) return clamp(current - step)
  return null
}
