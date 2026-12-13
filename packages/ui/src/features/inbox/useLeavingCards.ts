import { useEffect, useState } from 'react'
import { LEAVE_MS } from '../../components/presence.js'
import { rowKeyOf, type WaitingRow } from './inboxList.js'

export type ShownRow = { row: WaitingRow; place: number | null }

type Ghost = { row: WaitingRow; at: number }

const isCard = (r: WaitingRow) => r.kind === 'mail'

export function useLeavingCards(rows: readonly WaitingRow[]): ShownRow[] {
  const keys = JSON.stringify(rows.map(rowKeyOf))
  const [before, setBefore] = useState({ keys, rows })
  const [ghosts, setGhosts] = useState<Ghost[]>([])
  if (before.keys !== keys) {
    setBefore({ keys, rows })
    const now = new Set(rows.map(rowKeyOf))
    const gone = before.rows.flatMap((row, at) => (isCard(row) && !now.has(rowKeyOf(row)) ? [{ row, at }] : []))
    const stay = ghosts.filter((g) => !now.has(rowKeyOf(g.row)))
    if (gone.length > 0 || stay.length !== ghosts.length) setGhosts([...stay, ...gone])
  }
  useEffect(() => {
    if (ghosts.length === 0) return
    const t = setTimeout(() => setGhosts([]), LEAVE_MS)
    return () => clearTimeout(t)
  }, [ghosts])
  const shown: ShownRow[] = rows.map((row, place) => ({ row, place }))
  for (const g of [...ghosts].sort((a, b) => a.at - b.at)) shown.splice(Math.min(g.at, shown.length), 0, { row: g.row, place: null })
  return shown
}
