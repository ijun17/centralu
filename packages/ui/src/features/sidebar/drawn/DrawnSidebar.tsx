import { useMemo } from 'react'
import { LAYOUT_ROOT, readSidebarLayout } from '@cc/protocol/client'
import { DrawnNodes } from './DrawnNodes.jsx'
import { AskedAboveTheLayout, HeldMenus } from './HeldMenus.jsx'

export function DrawnSidebar({ text, otherwise }: { text: string; otherwise: React.ReactNode }) {
  const reading = useMemo(() => readSidebarLayout(text), [text])
  if (!reading.ok) return otherwise
  return (
    <>
      <AskedAboveTheLayout />
      <style>{reading.layout.css}</style>
      <div className={LAYOUT_ROOT} data-testid="drawn-sidebar">
        <DrawnNodes nodes={reading.layout.nodes} />
      </div>
      <HeldMenus />
    </>
  )
}
