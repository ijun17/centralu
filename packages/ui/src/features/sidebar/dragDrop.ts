import { useState } from 'react'
import { dropsBefore, dropsLeft } from '../../app/reorder.js'

type Edge = 'top' | 'bottom' | 'left' | 'right'

function flowsAcross(row: Element): boolean {
  let holder = row.parentElement
  while (holder && getComputedStyle(holder).display === 'contents') holder = holder.parentElement
  if (!holder) return false
  const { display, flexDirection } = getComputedStyle(holder)
  return display.endsWith('flex') && flexDirection === 'row'
}

function edgeAt(e: React.DragEvent): Edge {
  const box = e.currentTarget.getBoundingClientRect()
  if (flowsAcross(e.currentTarget)) return dropsLeft(box, e.clientX) ? 'left' : 'right'
  return dropsBefore(box, e.clientY) ? 'top' : 'bottom'
}

export function useDropLine(mime: string | null, onDrop: (draggedId: string, before: boolean) => void) {
  const [edge, setEdge] = useState<Edge | null>(null)

  return {
    edge,
    handlers: {
      onDragOver: (e: React.DragEvent) => {
        if (!mime || !e.dataTransfer.types.includes(mime)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setEdge(edgeAt(e))
      },
      onDragLeave: () => setEdge(null),
      onDrop: (e: React.DragEvent) => {
        const id = mime && e.dataTransfer.getData(mime)
        setEdge(null)
        if (!id) return
        e.preventDefault()
        e.stopPropagation()
        const at = edgeAt(e)
        onDrop(id, at === 'top' || at === 'left')
      },
    },
  }
}

const DROP_LINE = 'after:pointer-events-none after:absolute after:z-10 after:bg-ink-muted after:content-[""]'
const DROP_EDGES: Record<Edge, string> = {
  top: 'after:-top-px after:right-0 after:h-0.5',
  bottom: 'after:-bottom-px after:right-0 after:h-0.5',
  left: 'after:-left-px after:inset-y-0 after:w-0.5',
  right: 'after:-right-px after:inset-y-0 after:w-0.5',
}

export function dropLine(edge: Edge | null, from = 'after:left-0'): string {
  if (!edge) return ''
  return `${DROP_LINE} ${DROP_EDGES[edge]} ${edge === 'top' || edge === 'bottom' ? from : ''}`
}
