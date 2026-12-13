import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { LEAVE_MS, usePresence } from './presence.js'

const FOLD_IN_MS = 200

export function Fold({ open, children, className, testId, instant }: { open: boolean; children: ReactNode; className?: string; testId?: string; instant?: boolean }) {
  const { shown } = usePresence(open, instant ? 0 : LEAVE_MS)
  const ref = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(open)
  const [settled, setSettled] = useState(open)
  if (!shown && expanded) setExpanded(false)
  if (!open && settled) setSettled(false)

  useLayoutEffect(() => {
    if (!open || expanded) return
    void ref.current?.offsetHeight
    setExpanded(true)
  }, [open, expanded])
  useLayoutEffect(() => {
    if (!open || !expanded || settled) return
    const t = setTimeout(() => setSettled(true), FOLD_IN_MS)
    return () => clearTimeout(t)
  }, [open, expanded, settled])

  if (!shown) return null
  const drawn = open && expanded
  return (
    <div ref={ref} className={instant ? 'cc-fold cc-fold-instant' : 'cc-fold'} inert={!open} data-drawn={drawn || undefined} data-fold={!open ? 'closing' : settled ? 'open' : 'opening'} data-testid={testId}>
      <div className={`min-h-0 min-w-0 ${open && settled ? '' : 'overflow-hidden supports-[overflow:clip]:overflow-clip'}`}>
        <div className={className}>{children}</div>
      </div>
    </div>
  )
}
