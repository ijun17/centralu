import { useEffect, useRef, type KeyboardEvent, type RefObject } from 'react'
import { caretAt, selectedText, type Caret, type CopyLine } from './copy.js'
import { letterOf } from '../../app/keys.js'

export function useVirtualCopy({
  scrollRef,
  rowsRef,
  lines,
  wholeText,
  resetKey,
  contentKey,
  ready,
}: {
  scrollRef: RefObject<HTMLElement | null>
  rowsRef: RefObject<HTMLElement | null>
  lines: CopyLine[]
  wholeText: string | null
  resetKey: string | null
  contentKey?: unknown
  ready: boolean
}): { onKeyDown: (e: KeyboardEvent<HTMLElement>) => void; onScroll: () => void } {
  const whole = useRef(false)
  const anchor = useRef<{ caret: Caret; node: Node } | null>(null)
  const releasedAt = useRef<number | null>(null)
  const focusedFor = useRef<string | null>(null)
  const latest = useRef({ lines, wholeText })
  latest.current = { lines, wholeText }

  useEffect(() => {
    whole.current = false
    anchor.current = null
    releasedAt.current = null
  }, [resetKey, contentKey])

  useEffect(() => {
    if (!ready || focusedFor.current === resetKey) return
    focusedFor.current = resetKey
    whole.current = false
    scrollRef.current?.focus()
  }, [ready, resetKey, scrollRef])

  useEffect(() => {
    if (!ready) return
    const onSelectionChange = () => {
      const sel = document.getSelection()
      const root = scrollRef.current
      if (whole.current) {
        if (!claimStands(sel, rowsRef.current)) whole.current = false
        else if (sel?.isCollapsed) paintRef.current()
      }
      if (!sel || !root || !sel.anchorNode) return
      if (!root.contains(sel.anchorNode)) {
        if (sel.isCollapsed) anchor.current = null
        return
      }
      if (anchorMoved(sel, anchor.current)) return
      const caret = caretAt(sel.anchorNode, sel.anchorOffset)
      if (caret || sel.isCollapsed) anchor.current = caret && { caret, node: sel.anchorNode }
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => document.removeEventListener('selectionchange', onSelectionChange)
  }, [ready, scrollRef, rowsRef])

  useEffect(() => {
    if (!ready) return
    const onCopy = (e: ClipboardEvent) => {
      const root = scrollRef.current
      if (!root) return
      const { lines: current, wholeText: all } = latest.current
      const sel = document.getSelection()
      const payload =
        whole.current && all !== null && claimStands(sel, rowsRef.current)
          ? all
          : selectedText({ selection: sel, root, lines: current, lastAnchor: anchor.current?.caret ?? null, anchorMoved: anchorMoved(sel, anchor.current), releasedAt: releasedAt.current })
      if (payload === null) return
      e.preventDefault()
      e.clipboardData?.setData('text/plain', payload)
    }
    const onMouseDown = (e: MouseEvent) => {
      whole.current = false
      if (e.button === 0) releasedAt.current = null
      if (!e.shiftKey && e.target instanceof Node && rowsRef.current?.contains(e.target)) anchor.current = null
    }
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 0) releasedAt.current = e.clientY
    }
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (!e.shiftKey || !/^(Arrow|Home$|End$|Page)/.test(e.key)) return
      whole.current = false
      releasedAt.current = null
    }
    document.addEventListener('copy', onCopy)
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('mouseup', onMouseUp)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('copy', onCopy)
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('mouseup', onMouseUp)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [ready, scrollRef, rowsRef])

  const paintMountedRows = () => {
    const el = rowsRef.current
    const sel = document.getSelection()
    if (!el || !sel) return
    const range = document.createRange()
    range.selectNodeContents(el)
    sel.removeAllRanges()
    sel.addRange(range)
  }
  const paintRef = useRef(paintMountedRows)
  paintRef.current = paintMountedRows

  return {
    onKeyDown: (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || letterOf(e) !== 'a') return
      e.preventDefault()
      whole.current = true
      paintMountedRows()
    },
    onScroll: () => {
      if (whole.current) paintMountedRows()
    },
  }
}

function anchorMoved(sel: Selection | null, remembered: { node: Node } | null): boolean {
  return !!sel && !sel.isCollapsed && !!remembered && !remembered.node.isConnected
}

function claimStands(sel: Selection | null, rows: HTMLElement | null): boolean {
  if (!sel || !rows || !sel.anchorNode || !sel.focusNode) return false
  return rows.contains(sel.anchorNode) && rows.contains(sel.focusNode)
}
