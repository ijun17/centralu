import { useRef } from 'react'
import type { LayoutElement } from '@cc/protocol/sidebar-layout'
import { OverlayScrollbar } from '../../../components/OverlayScrollbar.jsx'
import { DrawnNodes, drawTag } from './DrawnNodes.jsx'

export function DrawnScroll({ node }: { node: LayoutElement }) {
  const lane = useRef<HTMLDivElement>(null)
  return (
    <div className="relative flex min-h-[4.5rem] flex-1 flex-col">
      <div ref={lane} className="cc-scroll-overlay min-h-0 flex-1 overflow-y-auto overflow-x-hidden" data-testid="drawn-scroll">
        {drawTag(node, {}, <DrawnNodes nodes={node.inside} />)}
      </div>
      <div className="absolute inset-y-0 right-1 w-0">
        <OverlayScrollbar scrollRef={lane} testId="sidebar-scrollbar" />
      </div>
    </div>
  )
}
