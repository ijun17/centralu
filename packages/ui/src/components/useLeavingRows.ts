import { useEffect, useState } from 'react'
import { LEAVE_MS } from './presence.js'

type ShownRow<R> = { row: R; place: number | null }

type Ghost<R> = { row: R; at: number }

export function useLeavingRows<R>(rows: readonly R[], idOf: (row: R) => string): ShownRow<R>[] {
  const keys = JSON.stringify(rows.map(idOf))
  const [before, setBefore] = useState({ keys, rows })
  const [ghosts, setGhosts] = useState<Ghost<R>[]>([])
  if (before.keys !== keys) {
    setBefore({ keys, rows })
    const now = new Set(rows.map(idOf))
    const gone = before.rows.flatMap((row, at) => (now.has(idOf(row)) ? [] : [{ row, at }]))
    const stay = ghosts.filter((g) => !now.has(idOf(g.row)))
    if (gone.length > 0 || stay.length !== ghosts.length) setGhosts([...stay, ...gone])
  }
  useEffect(() => {
    if (ghosts.length === 0) return
    const t = setTimeout(() => setGhosts([]), LEAVE_MS)
    return () => clearTimeout(t)
  }, [ghosts])
  const shown: ShownRow<R>[] = rows.map((row, place) => ({ row, place }))
  for (const g of [...ghosts].sort((a, b) => a.at - b.at)) shown.splice(Math.min(g.at, shown.length), 0, { row: g.row, place: null })
  return shown
}
