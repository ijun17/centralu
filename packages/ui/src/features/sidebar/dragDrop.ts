import { useState } from 'react'
import { dropsBefore } from './reorder.js'

export function useDropLine(mime: string, onDrop: (draggedId: string, before: boolean) => void) {
  const [edge, setEdge] = useState<'top' | 'bottom' | null>(null)

  return {
    edge,
    handlers: {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes(mime)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        const r = e.currentTarget.getBoundingClientRect()
        setEdge(dropsBefore(r, e.clientY) ? 'top' : 'bottom')
      },
      onDragLeave: () => setEdge(null),
      onDrop: (e: React.DragEvent) => {
        const id = e.dataTransfer.getData(mime)
        setEdge(null)
        if (!id) return
        e.preventDefault()
        e.stopPropagation()
        const r = e.currentTarget.getBoundingClientRect()
        onDrop(id, dropsBefore(r, e.clientY))
      },
    },
  }
}

const DROP_LINE = 'after:pointer-events-none after:absolute after:right-0 after:z-10 after:h-0.5 after:bg-ink-muted after:content-[""]'

export function dropLine(edge: 'top' | 'bottom' | null, from = 'after:left-0'): string {
  if (!edge) return ''
  return `${DROP_LINE} ${from} ${edge === 'top' ? 'after:-top-px' : 'after:-bottom-px'}`
}
